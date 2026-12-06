import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, copyFile, readFile, stat, readdir, rm } from 'node:fs/promises';
import { CameraStills } from '../src/hub/stills.js';
import { HubController } from '../src/hub/controller.js';
import { Recorder } from '../src/recorder.js';
import { validateConfig } from '../src/config.js';
import { run } from '../src/process.js';

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'camera-hub-stills-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = validateConfig({ outputDirectory: path.join(directory, 'recordings'), minimumFreeGB: 0, cameras: [{ id: '1', name: 'Fixture' }] });
  const sample = path.join(directory, 'synthetic.mp4');
  await run(config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x38564a:s=320x180:r=10', '-t', '0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', sample]);
  return { directory, config, sample };
}

test('saved stills deduplicate requests, persist privately and retain the previous image after a failed refresh', async t => {
  const { directory, config, sample } = await fixture(t);
  const store = new CameraStills(path.join(directory, 'stills'), config); await store.load();
  const camera = { id: 'ring-1', provider: 'ring', providerId: '1' };
  let captures = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const capture = async file => { captures++; await gate; await copyFile(sample, file); };
  const first = store.refresh(camera, capture), duplicate = store.refresh(camera, capture);
  assert.equal(first, duplicate); assert.equal(store.status(camera).refreshing, true);
  release(); await first; assert.equal(captures, 1);
  const status = store.status(camera), file = store.file(camera);
  assert.equal(status.refreshing, false); assert.ok(status.available); assert.match(status.url, /version=[a-f0-9]{24}/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await readFile(file))[0], 255); assert.ok(!JSON.stringify(status).includes(directory));
  await assert.rejects(store.refresh(camera, async () => { throw new Error('secret RTSP credentials must not reach the client'); }), /Could not capture/);
  assert.equal(store.status(camera).url, status.url); assert.ok(!store.status(camera).error.includes('credentials'));
  assert.equal((await readdir(store.directory)).filter(name => name.startsWith('.capture-')).length, 0);
  const reloaded = new CameraStills(store.directory, config); await reloaded.load();
  assert.equal(reloaded.status(camera).url, status.url);
  assert.equal(reloaded.status({ ...camera, providerId: 'different-camera' }).available, false);
  assert.throws(() => reloaded.file(camera, 'stale-version'), error => error.status === 404);
  await assert.rejects(store.refresh({ ...camera, id: '../escape' }, capture), /Invalid camera/);
  await store.close(); await reloaded.close();
});

test('preview reservations block concurrent recording, release on failure and do not alter recording cooldowns', async () => {
  const recorder = new Recorder({ cooldownSeconds: 30 }, {}, { log: () => {} });
  let release;
  const operation = recorder.withCamera('1', () => new Promise(resolve => { release = resolve; }));
  await Promise.resolve();
  assert.equal((await recorder.trigger({ id: '1', enabled: true }, 'manual')).status, 'busy');
  await assert.rejects(recorder.withCamera('1', async () => {}), error => error.status === 409);
  release(); await operation;
  assert.equal(recorder.active.size, 0); assert.equal(recorder.lastFinished.size, 0);
  await assert.rejects(recorder.withCamera('1', async () => { throw new Error('fixture'); }), /fixture/);
  assert.equal(recorder.active.size, 0);
  await recorder.stop(); await assert.rejects(recorder.withCamera('1', async () => {}), /stopping/);
});

test('Ring, Nest and Tapo stills select the corresponding backend without adding clips or history events', async t => {
  const { directory, config, sample } = await fixture(t);
  const calls = [];
  const backend = { async record(camera, file, settings) { calls.push({ id: camera.id, seconds: settings.durationSeconds }); await copyFile(sample, file); } };
  const runtime = { cameras: [{ id: '1', isOffline: false }], recorder: new Recorder(config, backend) };
  const hub = new HubController(config, runtime, { directory, privateDirectory: path.join(directory, 'private'), autoStills: false });
  await hub.start(); t.after(() => hub.close());
  Object.assign(hub.store.camera('nest-1'), { providerId: 'fixture-nest', enabled: true });
  hub.store.secrets.nest.refreshToken = 'fixture'; hub.nest.devices = [{ name: 'fixture-nest' }];
  Object.assign(hub.store.camera('tapo-outdoor'), { providerId: '192.168.50.20', enabled: true });
  hub.store.secrets.tapo['tapo-outdoor'] = { host: '192.168.50.20' };
  hub.nestRecorder.backend = backend; hub.tapoRecorder.backend = backend;
  await Promise.all(['ring-1', 'nest-1', 'tapo-outdoor'].map(id => hub.refreshStill(id)));
  assert.deepEqual(calls.map(call => call.id).sort(), ['1', 'nest-1', 'tapo-outdoor']);
  assert.ok(calls.every(call => call.seconds === 2));
  assert.equal((await hub.historyItems()).length, 0); assert.equal((await hub.library.scan(true)).length, 0);
  for (const id of ['ring-1', 'nest-1', 'tapo-outdoor']) assert.equal(hub.stills.status(hub.store.camera(id)).available, true);
  hub.live.set('fixture', { cameraId: 'ring-1', close: async () => {} });
  await assert.rejects(hub.refreshStill('ring-1'), /Close this camera/);
});

test('initial stills are captured once and persisted images are reused after a server restart', async t => {
  const { directory, config, sample } = await fixture(t);
  let captures = 0;
  const backend = { async record(camera, file) { captures++; await copyFile(sample, file); } };
  const runtime = { cameras: [{ id: '1' }], recorder: new Recorder(config, backend) };
  const options = { directory, privateDirectory: path.join(directory, 'private') };
  const first = new HubController(config, runtime, options);
  await first.start(); await first.stillWorker;
  assert.equal(captures, 1); first.seedStills(); assert.equal(first.stillWorker, null);
  await first.close();
  const second = new HubController(config, runtime, options);
  await second.start(); assert.equal(second.stillWorker, null); assert.equal(captures, 1);
  await second.close();
});
