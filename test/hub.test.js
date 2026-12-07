import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, access, unlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { validateConfig } from '../src/config.js';
import { HubController } from '../src/hub/controller.js';
import { startHub } from '../src/hub/server.js';
import { HubStore, defaultInventory } from '../src/hub/store.js';
import { NestProvider } from '../src/hub/nest.js';
import { MediaLibrary } from '../src/hub/media.js';
import { validateTapo, rtspUrl } from '../src/hub/rtsp.js';
import { eventType } from '../src/hub/onvif.js';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'camera-hub-test-'));
  const recordings = path.join(root, 'recordings');
  await mkdir(path.join(recordings, 'front-1'), { recursive: true });
  await writeFile(path.join(recordings, 'front-1', 'clip.mp4'), '0123456789');
  await writeFile(path.join(recordings, 'front-1', 'clip.json'), JSON.stringify({ application: 'ring-local-recorder', status: 'complete',
    createdAt: new Date().toISOString(), cameraId: '1', cameraName: 'Front Door', trigger: 'motion', durationSeconds: 30,
    streams: [{ codec_type: 'video', width: 1920, height: 1080 }, { codec_type: 'audio' }] }));
  const config = validateConfig({ outputDirectory: recordings, minimumFreeGB: 0, cameras: [{ id: '1', name: 'Front Door' }, { id: '2', name: 'Back Door' }] });
  return { root, recordings, config, options: { directory: root, privateDirectory: path.join(root, 'private') } };
}

test('default inventory accounts for all seven cameras without inventing connections', async () => {
  const { config } = await fixture();
  const inventory = defaultInventory(config);
  assert.equal(inventory.length, 7);
  assert.equal(inventory.filter(camera => camera.provider === 'nest').length, 3);
  assert.equal(inventory.filter(camera => camera.enabled).length, 2);
  const withIndoor = defaultInventory({ ...config, cameras: [...config.cameras, { id: '3', name: 'Study', enabled: false }] });
  assert.equal(withIndoor.length, 7);
  assert.equal(withIndoor.filter(camera => camera.provider === 'ring').length, 3);
});

test('a paused Ring camera discovered in CLI config can be enabled through the hub without duplicate subscriptions', async () => {
  const { config, options } = await fixture();
  config.cameras[1].enabled = false;
  let subscribed = 0;
  const device = { id: '2', onNewNotification: { subscribe: () => { subscribed++; return { unsubscribe() {} }; } } };
  const hub = new HubController(config, { cameras: [device], recorder: { active: new Map() } }, options);
  await hub.store.load();
  const camera = hub.store.camera('ring-2');
  camera.enabled = true;
  hub.attachRing(camera); hub.attachRing(camera);
  assert.equal(subscribed, 1);
  await hub.close();
});

test('recording index rejects symlink escapes and never exposes filesystem paths in public items', async () => {
  const { root, recordings } = await fixture();
  const outside = path.join(root, 'outside.mp4');
  await writeFile(outside, 'not part of the recording library');
  await symlink(outside, path.join(recordings, 'front-1', 'escape.mp4'));
  await writeFile(path.join(recordings, 'front-1', 'escape.json'), JSON.stringify({ application: 'ring-local-recorder', status: 'complete', createdAt: new Date().toISOString(), cameraId: '1' }));
  const library = new MediaLibrary(recordings, path.join(root, 'thumbs'));
  const items = await library.scan();
  assert.equal(items.length, 1);
  assert.equal(library.publicItem(items[0]).file, undefined);
  assert.equal(library.publicItem(items[0]).audio, true);
  await assert.rejects(library.get('../outside'), /not found/);
});

test('thumbnail copies are removed when their source recordings expire', async () => {
  const { root, recordings } = await fixture();
  const thumbnails = path.join(root, 'thumbs');
  await mkdir(thumbnails);
  const library = new MediaLibrary(recordings, thumbnails);
  const [clip] = await library.scan();
  const thumbnail = path.join(thumbnails, `${clip.id}.jpg`);
  await writeFile(thumbnail, 'thumbnail');
  await library.scan(true);
  await access(thumbnail);
  await unlink(path.join(recordings, 'front-1', 'clip.json'));
  await library.scan(true);
  await assert.rejects(access(thumbnail));
});

test('local API protects recordings with sessions, CSRF and Host/Origin checks; supports byte ranges', async t => {
  const { config, options } = await fixture();
  const app = await startHub(config, null, { ...options, port: 0 });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal((await fetch(`${base}/api/state`)).status, 401);
  const response = await fetch(base);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const headers = { Cookie: cookie };
  const bootstrap = await (await fetch(`${base}/api/bootstrap`, { headers })).json();
  const state = await (await fetch(`${base}/api/state`, { headers })).json();
  assert.equal(state.cameras.length, 7);
  assert.equal(state.recordings.length, 1);
  assert.equal(state.recorderAttached, false);
  assert.equal((await fetch(`${base}/api/history`)).status, 401);
  const history = await (await fetch(`${base}/api/history`, { headers })).json();
  assert.equal(history.entries.length, 1);
  assert.ok(!JSON.stringify(history).includes('clip.mp4'));
  const detail = await (await fetch(`${base}/api/history/${history.entries[0].id}`, { headers })).json();
  assert.equal(detail.recording.videoUrl, state.recordings[0].videoUrl);
  assert.equal((await fetch(`${base}/api/history?limit=999`, { headers })).status, 400);
  assert.equal((await fetch(`${base}/api/history/clip-missing`, { headers })).status, 404);
  const video = state.recordings[0].videoUrl;
  const partial = await fetch(`${base}${video}`, { headers: { ...headers, Range: 'bytes=2-5' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(await partial.text(), '2345');
  assert.equal((await fetch(`${base}${video}`, { headers: { ...headers, Range: 'bytes=99-100' } })).status, 416);
  const settings = `${base}/api/cameras/nest-2/settings`;
  assert.equal((await fetch(settings, { method: 'POST', headers, body: '{}' })).status, 403);
  assert.equal((await fetch(settings, { method: 'POST', headers: { ...headers, 'X-Hub-CSRF': bootstrap.csrf, Origin: 'http://evil.example' }, body: '{}' })).status, 403);
  const invalidHostStatus = await new Promise((resolve, reject) => {
    const request = http.get(`${base}/api/state`, { headers: { ...headers, Host: 'evil.example' } }, response => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
  });
  assert.equal(invalidHostStatus, 403);
  const saved = await fetch(settings, { method: 'POST', headers: { ...headers, 'X-Hub-CSRF': bootstrap.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Camera renamed' }) });
  assert.equal(saved.status, 200);
  assert.equal(app.hub.store.camera('nest-2').name, 'Camera renamed');
});

test('state fields return only requested public sections and version checks avoid building dashboard state', async t => {
  const { config, options } = await fixture();
  const app = await startHub(config, null, { ...options, port: 0, lan: { enabled: false } });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal((await fetch(`${base}/api/version`)).status, 401);
  const root = await fetch(base);
  const headers = { Cookie: root.headers.get('set-cookie').split(';')[0] };
  const original = app.hub.state.bind(app.hub);
  app.hub.state = async () => { throw new Error('Version checks must not scan footage or contact cameras'); };
  const expected = { version: app.hub.info().version };
  assert.deepEqual(await (await fetch(`${base}/api/version`, { headers })).json(), expected);
  assert.deepEqual(await (await fetch(`${base}/api/state?fields=version`, { headers })).json(), expected);
  assert.deepEqual(await (await fetch(`${base}/api/state?fields=version,recorderAttached,version`, { headers })).json(), { ...expected, recorderAttached: false });
  for (const query of ['fields=', 'fields=secrets', 'fields=__proto__', 'fields=constructor', 'fields=version&fields=cameras', 'fields=version,'])
    assert.equal((await fetch(`${base}/api/state?${query}`, { headers })).status, 400);
  app.hub.state = original;
  const selected = await (await fetch(`${base}/api/state?fields=summary,cameras`, { headers })).json();
  assert.deepEqual(Object.keys(selected), ['summary', 'cameras']); assert.equal(selected.cameras.length, 7);
  assert.equal((await fetch(`${base}/api/state?fields=version`, { headers: { ...headers, Origin: 'https://evil.example' } })).status, 403);
});

test('provider secrets never appear in dashboard state', async () => {
  const { config, options } = await fixture();
  const hub = new HubController(config, null, options);
  await hub.start();
  hub.store.secrets.nest = { projectId: 'project', clientId: 'client', clientSecret: 'secret-nest-client', accessToken: 'secret-google-access', refreshToken: 'secret-google-refresh' };
  hub.store.secrets.tapo = { 'tapo-outdoor': { host: '192.168.1.10', username: 'secret-camera-user', password: 'secret-camera-password' } };
  const serialized = JSON.stringify(await hub.state());
  for (const value of ['secret-nest-client', 'secret-google-access', 'secret-google-refresh', 'secret-camera-user', 'secret-camera-password']) assert.ok(!serialized.includes(value));
  await hub.close();
});

test('manual camera network details are validated, persisted and included in overview state', async () => {
  const { config, options } = await fixture();
  const hub = new HubController(config, null, options);
  await hub.start();
  await hub.updateCamera('nest-2', { ipAddress: '192.168.50.44', macAddress: 'aa-bb-cc-dd-ee-02' });
  const network = (await hub.state()).cameras.find(camera => camera.id === 'nest-2').network;
  assert.equal(network.ipAddress, '192.168.50.44');
  assert.equal(network.macAddress, 'AA:BB:CC:DD:EE:02');
  const reloaded = await new HubStore(config, options).load();
  assert.equal(reloaded.camera('nest-2').macAddress, network.macAddress);
  await assert.rejects(hub.updateCamera('nest-2', { name: 'Rejected edit', ipAddress: '8.8.8.8' }), /private local IPv4/);
  assert.equal(hub.store.camera('nest-2').name, 'Nest camera 2');
  await assert.rejects(hub.updateCamera('nest-2', { macAddress: 'not-a-mac' }), /valid MAC/);
  await hub.updateCamera('nest-2', { ipAddress: '', macAddress: '' });
  assert.equal((await hub.state()).cameras.find(camera => camera.id === 'nest-2').network.ipAddress, '');
  await hub.close();
});

test('Tapo setup restricts connections to private IPs and encodes credentials in RTSP URLs', () => {
  for (const host of ['8.8.8.8', '127.0.0.1', '169.254.169.254', 'example.com', '10..1.1', '192.168.1.999']) assert.throws(() => validateTapo({ host, username: 'camera', password: 'password' }), /private local IPv4/);
  const credentials = validateTapo({ host: '192.168.1.10', username: 'camera@home', password: 'p:a/ss' });
  assert.equal(rtspUrl(credentials), 'rtsp://camera%40home:p%3Aa%2Fss@192.168.1.10:554/stream1'); // notsecret: dummy test credentials
});

test('ONVIF event handling ignores inactive notifications and recognizes motion/person', () => {
  const payload = value => ({ topic: { _: 'RuleEngine/CellMotionDetector/Motion' }, message: { message: { data: { simpleItem: [{ $: { Name: 'IsMotion', Value: value } }] } } } });
  assert.equal(eventType(payload('false')), null);
  assert.equal(eventType(payload('true')), 'motion');
  assert.equal(eventType({ topic: 'HumanDetection', State: true }), 'person');
});

test('Nest OAuth omits account hints, uses state and PKCE, and rejects invalid callback state', async () => {
  const { config, options } = await fixture();
  const store = await new HubStore(config, options).load();
  let calls = 0;
  const provider = new NestProvider(store, { fetcher: async () => { calls++; throw new Error('must not fetch'); } });
  await provider.configure({ projectId: 'device-access-project', clientId: 'google-client', clientSecret: 'google-secret', email: 'example@gmail.com' });
  const url = new URL(provider.authorize());
  assert.equal(url.hostname, 'nestservices.google.com');
  assert.equal(url.searchParams.has('login_hint'), false);
  assert.ok(!url.toString().includes('example%40gmail.com'));
  assert.equal(provider.publicStatus().email, 'example@gmail.com');
  assert.equal(new Set(url.searchParams.keys()).size, [...url.searchParams.keys()].length);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:8770/api/nest/callback');
  assert.equal(provider.publicStatus().redirectUri, url.searchParams.get('redirect_uri'));
  assert.ok(url.searchParams.get('state').length >= 32);
  assert.ok(!url.toString().includes('google-secret'));
  await assert.rejects(provider.callback('not-a-code', 'wrong-state'), /did not match/);
  assert.equal(calls, 0);
  assert.ok(!JSON.stringify(provider.publicStatus()).includes('google-secret'));
});

test('concurrent Nest requests share a single token refresh and persist rotated tokens privately', async () => {
  const { config, options } = await fixture();
  const store = await new HubStore(config, options).load();
  store.secrets.nest = { clientId: 'client', clientSecret: 'secret', refreshToken: 'old-refresh' };
  let refreshes = 0;
  const provider = new NestProvider(store, { fetcher: async () => { refreshes++; await new Promise(resolve => setTimeout(resolve, 5)); return new Response(JSON.stringify({ access_token: 'access', refresh_token: 'rotated', expires_in: 3600 })); } });
  assert.deepEqual(await Promise.all([provider.accessToken(), provider.accessToken()]), ['access', 'access']);
  assert.equal(refreshes, 1);
  assert.equal(store.secrets.nest.refreshToken, 'rotated');
});

test('Nest events are deduplicated, stale events ignored, and person events start a motion clip', async () => {
  const { config, options } = await fixture();
  const hub = new HubController(config, null, options);
  await hub.start();
  const camera = hub.store.camera('nest-1');
  camera.providerId = 'enterprises/project/devices/garage'; camera.enabled = true;
  const triggers = [];
  hub.nestRecorder.trigger = async (...args) => { triggers.push(args); return { status: 'complete' }; };
  const event = { timestamp: new Date().toISOString(), resourceUpdate: { name: camera.providerId, events: { 'sdm.devices.events.CameraPerson.Person': {} } } };
  await hub.nestEvent(event, 'message-1');
  await hub.nestEvent(event, 'message-1');
  await hub.nestEvent({ ...event, timestamp: '2020-01-01T00:00:00Z' }, 'message-2');
  assert.equal(triggers.length, 1);
  assert.equal(hub.store.events[0].type, 'person');
  assert.equal(triggers[0][1], 'motion');
  await hub.close();
});
