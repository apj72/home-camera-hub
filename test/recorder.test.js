import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Recorder } from '../src/recorder.js';
import { validateConfig } from '../src/config.js';
import { DemoBackend } from '../src/demo.js';
import { inspectVideo } from '../src/process.js';

const camera = { id: '1', name: 'Front Door', enabled: true, triggers: ['motion', 'ding'] };
const videoInfo = { streams: [{ codec_type: 'video' }], format: { duration: '30' } };
async function fixture(backend, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ring-recorder-clips-'));
  const config = validateConfig({ outputDirectory: directory, minimumFreeGB: 0 });
  return new Recorder(config, backend, { log: () => {}, inspect: async () => videoInfo, ...options });
}

test('duplicate events and concurrent alerts never start overlapping streams for one camera', async () => {
  let finish, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  let calls = 0;
  const recorder = await fixture({ source: 'test', record: async (_camera, file) => {
    calls++;
    await writeFile(file, 'fake video');
    entered();
    await new Promise(resolve => { finish = resolve; });
  } });
  const first = recorder.trigger(camera, 'motion', 'event-1');
  await ready;
  assert.equal((await recorder.trigger(camera, 'motion', 'event-1')).status, 'duplicate');
  assert.equal((await recorder.trigger(camera, 'ding', 'event-2')).status, 'busy');
  finish();
  const result = await first;
  assert.equal(result.status, 'complete');
  assert.equal(calls, 1);
  assert.equal((await recorder.trigger(camera, 'motion', 'event-3')).status, 'cooldown');
  const metadata = JSON.parse(await readFile(result.file.slice(0, -4) + '.json', 'utf8'));
  assert.equal(metadata.trigger, 'motion');
  assert.equal(metadata.sourceEventId, 'event-1');
  assert.equal(metadata.status, 'complete');
});

test('two different cameras can record at the same time', async () => {
  let running = 0, maximum = 0;
  const recorder = await fixture({ source: 'test', record: async (_camera, file) => {
    maximum = Math.max(maximum, ++running);
    await new Promise(resolve => setTimeout(resolve, 20));
    await writeFile(file, 'fake video');
    running--;
  } });
  const results = await Promise.all([recorder.trigger(camera, 'motion'), recorder.trigger({ ...camera, id: '2' }, 'ding')]);
  assert.equal(maximum, 2);
  assert.ok(results.every(result => result.status === 'complete'));
});

test('failed streams leave no successful clip or metadata and receive a cooldown', async () => {
  const recorder = await fixture({ record: async (_camera, file) => { await writeFile(file, 'incomplete'); throw new Error('offline'); } });
  assert.equal((await recorder.trigger(camera, 'motion')).status, 'failed');
  assert.equal((await recorder.trigger(camera, 'ding')).status, 'cooldown');
  const subdirectory = (await readdir(recorder.config.outputDirectory))[0];
  assert.deepEqual(await readdir(path.join(recorder.config.outputDirectory, subdirectory)), []);
});

test('disabled cameras and excluded triggers never wake a doorbell', async () => {
  let calls = 0;
  const recorder = await fixture({ record: async () => { calls++; } });
  assert.equal((await recorder.trigger({ ...camera, enabled: false }, 'manual')).status, 'ignored');
  assert.equal((await recorder.trigger({ ...camera, triggers: ['ding'] }, 'motion')).status, 'ignored');
  assert.equal(calls, 0);
});

test('shutdown aborts active recordings and refuses subsequent events', async () => {
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const recorder = await fixture({ record: async (_camera, _file, _config, signal) => {
    entered();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  } });
  const capture = recorder.trigger(camera, 'motion');
  await ready;
  await recorder.stop();
  assert.equal((await capture).status, 'failed');
  assert.equal((await recorder.trigger(camera, 'ding')).status, 'ignored');
  assert.equal(recorder.active.size, 0);
});

test('real FFmpeg recording produces a playable MP4 with audio and correct metadata', async () => {
  const recorder = await fixture(new DemoBackend(), { inspect: inspectVideo });
  recorder.config.durationSeconds = 1;
  const result = await recorder.trigger(camera, 'manual');
  assert.equal(result.status, 'complete');
  const media = await inspectVideo(result.file);
  assert.ok(media.streams.some(stream => stream.codec_type === 'video' && stream.codec_name === 'h264'));
  assert.ok(media.streams.some(stream => stream.codec_type === 'audio' && stream.codec_name === 'aac'));
  assert.ok(Number(media.format.duration) >= 1);
});
