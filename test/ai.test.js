import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { CameraAi, validateAnalysis, AI_SCHEMA } from '../src/hub/ai.js';
import { AiRuntime, AI_RUNTIME, aiPort } from '../src/hub/ai-runtime.js';
import { queryHistory } from '../src/hub/history.js';
import { HubController } from '../src/hub/controller.js';
import { startHub } from '../src/hub/server.js';
import { validateConfig } from '../src/config.js';
import { run } from '../src/process.js';

const answer = { summary: 'A person is carrying a parcel near a closed door.', objects: ['person', 'parcel', 'door'], conditions: ['The door appears closed.'], uncertainty: 'Only selected frames are visible.', uncertainObjects: [] };
const rawAnswer = { scene: 'camera', summary: answer.summary, conditions: answer.conditions, uncertainty: answer.uncertainty, uncertainObjects: [],
  detections: [{ label: 'person', evidence: 'A clearly visible person stands at the centre.' }, { label: 'parcel', evidence: 'A cardboard box is visible in their hands.' }, { label: 'door', evidence: 'A hinged door with a handle is behind them.' }] };
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hub-ai-test-')); t.after(() => rm(directory, { recursive: true, force: true }));
  let clock = Date.now(), calls = 0, busy = false;
  const camera = { id: 'ring-1', provider: 'ring', providerId: '1' };
  let sources = [{ kind: 'still', sourceId: 'revision-1', cameraId: camera.id, binding: 'ring:1', at: new Date(clock - 10000).toISOString() }];
  const runtime = { ready: true, async prepare() { this.ready = true; }, async stop() { this.ready = false; }, async generate() { calls++; return structuredClone(rawAnswer); } };
  const options = { sources: async () => structuredClone(sources), resolve: async job => sources.some(source => source.sourceId === job.sourceId) ? { kind: job.kind, camera, file: 'private-file', duration: 2 } : null,
    busy: () => busy, now: () => clock, runtime, interval: 60000, extract: async () => ({ images: [Buffer.from('synthetic image')], offsets: [0] }) };
  const ai = new CameraAi(directory, options); await ai.start(); t.after(() => ai.close());
  return { ai, directory, camera, runtime, options, calls: () => calls, busy: value => { busy = value; }, time: value => { clock += value; }, sources: value => { sources = value; }, addClip(id = 'new-clip') { sources.push({ kind: 'recording', sourceId: id, cameraId: camera.id, binding: 'ring:1', at: new Date(clock + 1).toISOString() }); } };
}
test('automatic queue analyses stills and new recordings once, persists results and exposes no image bytes or paths', async t => {
  const f = await fixture(t); await f.ai.enable(); await f.ai.worker;
  assert.equal(f.calls(), 1); assert.equal(f.ai.status().completed, 1);
  await f.ai.tick(); assert.equal(f.calls(), 1);
  f.addClip(); await f.ai.tick(); assert.equal(f.calls(), 2);
  assert.equal(f.ai.forRecording('new-clip').result.summary, answer.summary);
  const publicData = JSON.stringify(f.ai.status()); assert.equal(publicData.includes('private-file'), false); assert.equal(publicData.includes('synthetic image'), false); assert.equal(publicData.includes('binding'), false);
  assert.equal(f.ai.forCamera(f.camera).kind, 'recording');
  await f.ai.close(); f.runtime.ready = true;
  const reloaded = new CameraAi(f.directory, f.options); await reloaded.start(); await reloaded.worker;
  assert.equal(f.calls(), 2); assert.equal(reloaded.status().completed, 2); await reloaded.close();
});
test('old recordings are not backfilled, deleted sources lose their observations, and queues stay bounded', async t => {
  const f = await fixture(t);
  f.sources(Array.from({ length: 220 }, (_, i) => ({ kind: 'recording', sourceId: `clip-${i}`, cameraId: 'ring-1', binding: 'ring:1', at: new Date(Date.now() + 10000).toISOString() })));
  f.busy(true); await f.ai.enable(); await f.ai.worker; assert.equal(f.ai.status().queued, 100); assert.equal(f.calls(), 0);
  f.sources([{ kind: 'recording', sourceId: 'old', cameraId: 'ring-1', binding: 'ring:1', at: '2020-01-01T00:00:00Z' }]); await f.ai.tick(); assert.equal(f.ai.status().queued, 0);
});
test('analysis failures retry with backoff and stop after three attempts; retry is explicit', async t => {
  const f = await fixture(t); let attempts = 0;
  f.runtime.generate = async () => { attempts++; throw new Error('private provider response'); };
  await f.ai.enable(); await f.ai.worker; await f.ai.tick(); assert.equal(attempts, 1);
  f.time(30001); await f.ai.tick(); f.time(60001); await f.ai.tick();
  assert.equal(attempts, 3); assert.equal(f.ai.status().failed, 1); assert.equal(JSON.stringify(f.ai.status()).includes('private provider response'), false);
  f.runtime.generate = async () => rawAnswer; await f.ai.retry(); await f.ai.worker; assert.equal(f.ai.status().completed, 1);
});
test('recordings preempt inference without consuming retries and pausing keeps observations and downloads', async t => {
  const f = await fixture(t); let entered;
  const started = new Promise(resolve => { entered = resolve; });
  f.runtime.generate = async (_images, _schema, signal) => { entered(); return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })); };
  await f.ai.enable(); await started; f.busy(true); await f.ai.worker;
  assert.equal(f.ai.status().queued, 1); assert.equal(f.ai.data.jobs[0].attempts, 0);
  await mkdir(path.join(f.directory, 'models')); await writeFile(path.join(f.directory, 'models/keep'), 'model');
  await f.ai.disable(); await access(path.join(f.directory, 'models/keep')); assert.equal(f.ai.status().enabled, false);
});
test('removing AI downloads preserves saved results and never touches unrelated files', async t => {
  const f = await fixture(t); await f.ai.enable(); await f.ai.worker;
  await mkdir(path.join(f.directory, 'models')); await writeFile(path.join(f.directory, 'models/file'), 'model');
  await writeFile(path.join(f.directory, 'keep.txt'), 'unrelated'); await f.ai.removeDownloads();
  await assert.rejects(access(path.join(f.directory, 'models'))); await access(path.join(f.directory, 'keep.txt'));
  assert.equal(f.ai.status().completed, 1); assert.equal(JSON.parse(await readFile(f.ai.file, 'utf8')).enabled, false);
});
test('malformed recognition output is rejected and history search includes descriptions and object labels', () => {
  assert.deepEqual(validateAnalysis(rawAnswer), answer);
  assert.deepEqual(validateAnalysis({ ...rawAnswer, scene: 'synthetic' }).objects, []);
  assert.deepEqual(validateAnalysis({ ...rawAnswer, detections: [{ label: 'person', evidence: 'Possibly a shadow near the left edge' }] }).objects, []);
  assert.throws(() => validateAnalysis({ ...rawAnswer, summary: 'x'.repeat(2000) }), /invalid/);
  const item = { id: 'clip-1', at: new Date().toISOString(), cameraName: 'Synthetic', cameraId: '1', type: 'motion', kind: 'recording', notifications: [], recording: { duration: 2 }, ai: { result: answer } };
  assert.equal(queryHistory([item], { q: 'parcel' }).total, 1); assert.equal(queryHistory([item], { q: 'closed door' }).total, 1); assert.equal(queryHistory([item], { q: 'animal' }).total, 0);
});
test('vision requests are loopback only and include a bounded structured schema without cloud fallback', async () => {
  let received;
  const runtime = new AiRuntime('/unused', { fetcher: async (url, options) => { received = { url, data: JSON.parse(options.body) }; return new Response(JSON.stringify({ done: true, response: JSON.stringify(answer) })); } });
  runtime.base = 'https://external.example'; await assert.rejects(runtime.generate([Buffer.from('image')], AI_SCHEMA), /not running/);
  runtime.base = 'http://127.0.0.1:50000'; await runtime.generate([Buffer.from('image')], AI_SCHEMA);
  assert.equal(received.url, runtime.base + '/api/generate'); assert.equal(received.data.stream, false); assert.equal(received.data.options.num_ctx, 8192); assert.equal(received.data.model, AI_RUNTIME.model); assert.deepEqual(received.data.format, AI_SCHEMA);
});
test('AI port selection accepts only an explicitly available registry response', async () => {
  let calls = 0;
  const port = await aiPort(async url => { assert.match(url, /127\.0\.0\.1:8765\/api\/ports\/\d+$/); calls++; return new Response(JSON.stringify({ available: calls > 1 })); });
  assert.equal(calls, 2); assert.ok(port > 0);
});
test('AI setup requires an authenticated session and CSRF token; metadata remains concise', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hub-ai-api-')); t.after(() => rm(root, { recursive: true, force: true }));
  const recordings = path.join(root, 'recordings'); await mkdir(recordings);
  const config = validateConfig({ outputDirectory: recordings, minimumFreeGB: 0, cameras: [] });
  const runtime = { ready: false, async prepare() {}, async stop() {} };
  const app = await startHub(config, null, { port: 0, directory: root, privateDirectory: root, aiOptions: { runtime } }); t.after(() => app.close());
  const base = `http://localhost:${app.server.address().port}`;
  assert.equal((await fetch(base + '/api/ai')).status, 401);
  const rootResponse = await fetch(base), cookie = rootResponse.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(base + '/api/ai/enable', { method: 'POST', headers: { cookie } })).status, 403);
  const { csrf } = await (await fetch(base + '/api/bootstrap', { headers: { cookie } })).json();
  const enabled = await fetch(base + '/api/ai/enable', { method: 'POST', headers: { cookie, 'X-Hub-CSRF': csrf } }); assert.equal(enabled.status, 202);
  const metadata = await (await fetch(base + '/api/state?fields=version', { headers: { cookie } })).json(); assert.deepEqual(Object.keys(metadata), ['version']);
  await app.hub.ai.disable();
});

const realDirectory = process.env.HUB_TEST_AI_DIRECTORY;
test('real verified local vision model analyses sampled synthetic video through the automatic queue', { skip: !realDirectory, timeout: 240000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hub-ai-real-')); t.after(() => rm(root, { recursive: true, force: true }));
  const video = path.join(root, 'pattern.mp4');
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=10', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video]);
  const camera = { id: 'test-1', provider: 'ring', providerId: 'synthetic' };
  const ai = new CameraAi(root, { runtime: new AiRuntime(realDirectory), interval: 1000, sources: async () => [{ kind: 'recording', sourceId: 'synthetic-smoke', cameraId: camera.id, binding: 'ring:synthetic', at: new Date().toISOString() }], resolve: async () => ({ kind: 'recording', camera, file: video, duration: 2 }) });
  t.after(() => ai.close()); await ai.start(); await ai.enable();
  const end = Date.now() + 200000;
  while (Date.now() < end && !ai.status().completed) { if (ai.status().error) throw new Error(ai.status().error); await delay(1000); }
  assert.equal(ai.status().completed, 1); const observation = ai.status().recent[0];
  assert.deepEqual(observation.result.objects, []); assert.equal(observation.frameOffsets.length, 3);
  console.log('Real local model observation:', observation.result.summary); await ai.disable();
});
