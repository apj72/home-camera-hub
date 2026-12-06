import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, stat, readFile } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import { HubStore } from '../src/hub/store.js';
import { NetworkAccess, isLoopback, isPrivateAddress, networkAddresses } from '../src/hub/network.js';
import { startHub } from '../src/hub/server.js';
import { validateConfig } from '../src/config.js';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'camera-hub-network-'));
  const recordings = path.join(root, 'recordings');
  await mkdir(path.join(recordings, 'front-1'), { recursive: true });
  await writeFile(path.join(recordings, 'front-1', 'clip.mp4'), '0123456789');
  await writeFile(path.join(recordings, 'front-1', 'clip.json'), JSON.stringify({ application: 'ring-local-recorder', status: 'complete', createdAt: new Date().toISOString(), cameraId: '1', cameraName: 'Front', trigger: 'motion', durationSeconds: 30 }));
  const config = validateConfig({ outputDirectory: recordings, cameras: [{ id: '1', name: 'Front' }, { id: '2', name: 'Back' }], minimumFreeGB: 0 });
  const options = { directory: root, privateDirectory: path.join(root, 'private') };
  return { config, options, store: await new HubStore(config, options).load() };
}

function request(base, route, { method = 'GET', headers = {}, data, ca } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, base);
    // Only the test-generated local certificate bypasses CA validation here.
    const req = https.request(url, { method, headers, ca, rejectUnauthorized: Boolean(ca) }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (data !== undefined) req.write(JSON.stringify(data));
    req.end();
  });
}

test('network scope accepts private/loopback peers and rejects internet peers', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopback(ip), true);
  for (const ip of ['192.168.50.50', '192.168.1.20', '172.16.0.4', '::ffff:192.168.50.50', 'fd00::1']) assert.equal(isPrivateAddress(ip), true);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.1.2', '172.32.1.2', '2001:4860:4860::8888', '', 'not-an-ip']) assert.equal(isPrivateAddress(ip), false);
});

test('network access code is rate limited, rotatable and kept out of public status', async () => {
  const { store } = await fixture();
  const access = new NetworkAccess(store);
  await access.ensureCode();
  const first = access.localStatus().accessCode;
  assert.match(first, /^[a-f0-9]{8}-[a-f0-9]{8}-[a-f0-9]{8}$/);
  assert.ok(!JSON.stringify(access.publicStatus()).includes(first));
  assert.equal(await access.verify(first, '192.168.1.20'), true);
  for (let i = 0; i < 5; i++) assert.equal(await access.verify('wrong', '192.168.1.21'), false);
  await assert.rejects(access.verify(first, '192.168.1.21'), error => error.status === 429);
  await access.rotate();
  assert.equal(await access.verify(first, '192.168.1.20'), false);
  assert.equal(await access.verify(access.localStatus().accessCode, '192.168.1.21'), true);
});

test('LAN HTTPS requires login for all camera data, preserves CSRF checks, and revokes sessions on code rotation', { skip: networkAddresses().length === 0 }, async t => {
  const { config, options } = await fixture();
  const app = await startHub(config, null, { ...options, port: 0, lan: { enabled: true, port: 0 } });
  t.after(() => app.close());
  const local = `http://127.0.0.1:${app.server.address().port}`;
  const base = `https://${networkAddresses()[0]}:${app.network.port}`;
  const localRoot = await fetch(local);
  const localCookie = localRoot.headers.get('set-cookie').split(';')[0];
  const localHeaders = { Cookie: localCookie };
  const localCsrf = (await (await fetch(`${local}/api/bootstrap`, { headers: localHeaders })).json()).csrf;
  const localSettings = await (await fetch(`${local}/api/network`, { headers: localHeaders })).json();
  assert.ok(localSettings.accessCode);
  assert.ok(localSettings.certificateFingerprint);
  assert.equal((await stat(app.network.keyPath)).mode & 0o777, 0o600);
  const certificate = new X509Certificate(await readFile(app.network.certificatePath));
  assert.ok(certificate.checkIP(networkAddresses()[0]));
  assert.equal(certificate.subject, 'CN=Home Camera Hub');
  const root = await request(base, '/');
  assert.match(root.body, /Welcome home/);
  assert.doesNotMatch(root.body, /camera-grid/);
  assert.equal((await request(base, '/api/state')).status, 401);
  for (const asset of ['/manifest.webmanifest', '/icons/apple-touch-icon.png', '/icons/icon-192.png', '/icons/icon-512.png']) assert.equal((await request(base, asset)).status, 200);
  const manifest = JSON.parse((await request(base, '/manifest.webmanifest')).body);
  assert.equal(manifest.display, 'standalone'); assert.equal(manifest.scope, '/');
  assert.match(root.body, /apple-mobile-web-app-capable/);
  assert.equal((await request(base, '/api/network/trust-profile')).status, 401);
  assert.equal((await request(base, '/api/network/mac-installer')).status, 401);
  assert.equal((await request(base, '/api/login', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, data: { code: localSettings.accessCode } })).status, 403);
  const login = await request(base, '/api/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, data: { code: localSettings.accessCode } });
  assert.equal(login.status, 200);
  assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Strict;.*Secure/);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const headers = { Cookie: cookie };
  const stateResponse = await request(base, '/api/state', { headers });
  assert.equal(stateResponse.status, 200);
  assert.ok(!stateResponse.body.includes(localSettings.accessCode));
  const state = JSON.parse(stateResponse.body);
  assert.equal(state.network.remote, true);
  assert.equal(state.network.canManage, false);
  const clip = state.recordings[0];
  assert.equal((await request(base, clip.videoUrl)).status, 401);
  assert.equal((await request(base, clip.thumbnailUrl)).status, 401);
  const video = await request(base, clip.videoUrl, { headers: { ...headers, Range: 'bytes=0-3' } });
  assert.equal(video.status, 206);
  assert.equal(video.body, '0123');
  assert.equal((await request(base, '/api/network', { headers: { ...headers, 'X-Forwarded-For': '127.0.0.1' } })).status, 403);
  const csrf = JSON.parse((await request(base, '/api/bootstrap', { headers })).body).csrf;
  assert.equal((await request(base, '/api/cameras/ring-1/settings', { method: 'POST', headers: { ...headers, Origin: base, 'Content-Type': 'application/json' }, data: { enabled: false } })).status, 403);
  assert.equal((await request(base, '/api/network/rotate', { method: 'POST', headers: { ...headers, Origin: base, 'X-Hub-CSRF': csrf }, data: {} })).status, 403);
  assert.equal((await request(base, '/api/nest/authorize', { method: 'POST', headers: { ...headers, Origin: base, 'X-Hub-CSRF': csrf }, data: {} })).status, 400);
  assert.equal((await request(base, '/api/state', { headers: { ...headers, Host: 'evil.example' } })).status, 403);
  assert.equal((await request(base, '/api/network/prepare-trust', { method: 'POST', headers: { ...headers, Origin: base, 'X-Hub-CSRF': csrf }, data: {} })).status, 403);
  assert.equal((await fetch(`${local}/api/network/prepare-trust`, { method: 'POST', headers: localHeaders })).status, 403);
  const prepared = await fetch(`${local}/api/network/prepare-trust`, { method: 'POST', headers: { ...localHeaders, 'Content-Type': 'application/json', 'X-Hub-CSRF': localCsrf }, body: '{}' });
  assert.equal(prepared.status, 200);
  const trustedSettings = await prepared.json();
  assert.equal(trustedSettings.trustReady, true);
  assert.equal(trustedSettings.accessCode, localSettings.accessCode);
  assert.notEqual(trustedSettings.certificateFingerprint, localSettings.certificateFingerprint);
  const ca = await readFile(app.network.trust.certificatePath);
  assert.equal((await request(base, '/api/state', { headers, ca })).status, 200, 'iPhone trust must enable TLS verification without a bypass');
  const profile = await request(base, '/api/network/trust-profile', { headers, ca });
  assert.equal(profile.status, 200); assert.match(profile.headers['content-type'], /application\/x-apple-aspen-config/);
  assert.match(profile.body, /com.apple.security.root/);
  assert.deepEqual(Buffer.from(/<data>([^<]+)<\/data>/.exec(profile.body)[1], 'base64'), new X509Certificate(ca).raw);
  assert.ok(!profile.body.includes('PRIVATE KEY'));
  assert.equal((await request(base, '/api/network/trust-profile', { ca })).status, 401);
  const installer = await request(base, '/api/network/mac-installer', { headers, ca });
  assert.equal(installer.status, 200);
  assert.equal(installer.headers['content-type'], 'application/zip');
  assert.match(installer.headers['content-disposition'], /Camera-Hub-Mac-Setup.zip/);
  const reloaded = new NetworkAccess(app.hub.store);
  const persisted = await reloaded.certificate();
  assert.equal(new X509Certificate(persisted.cert).fingerprint256, trustedSettings.certificateFingerprint);
  assert.equal(reloaded.trust.root.fingerprint256, trustedSettings.rootFingerprint);
  const rotation = await fetch(`${local}/api/network/rotate`, { method: 'POST', headers: { ...localHeaders, 'Content-Type': 'application/json', 'X-Hub-CSRF': localCsrf }, body: '{}' });
  assert.equal(rotation.status, 200);
  assert.equal((await request(base, '/api/state', { headers })).status, 401);
  assert.equal((await request(base, '/api/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, data: { code: localSettings.accessCode } })).status, 401);
  const newCode = (await rotation.json()).accessCode;
  const second = await request(base, '/api/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, data: { code: newCode } });
  assert.equal(second.status, 200);
  const secondHeaders = { Cookie: second.headers['set-cookie'][0].split(';')[0] };
  const secondCsrf = JSON.parse((await request(base, '/api/bootstrap', { headers: secondHeaders })).body).csrf;
  assert.equal((await request(base, '/api/logout', { method: 'POST', headers: { ...secondHeaders, Origin: base, 'X-Hub-CSRF': secondCsrf }, data: {} })).status, 200);
  assert.equal((await request(base, '/api/state', { headers: secondHeaders })).status, 401);
});

test('iPhone certificate renewals retain the trusted root and reject a mismatched authority key', async () => {
  const { store } = await fixture();
  const addresses = ['192.168.50.10'];
  const network = new NetworkAccess(store, { addresses: () => addresses, names: () => ['hub.local'] });
  const original = await network.certificate();
  assert.equal(network.trust.root, null, 'Existing certificates must remain opt-in');
  assert.deepEqual((await network.certificate()).cert, original.cert);
  await network.trust.create();
  const root = await readFile(network.trust.certificatePath);
  const first = await network.certificate();
  addresses.push('192.168.50.11');
  const renewed = await network.certificate();
  assert.notDeepEqual(renewed.cert, first.cert);
  assert.ok(new X509Certificate(renewed.cert).checkIP('192.168.50.11'));
  assert.ok(new X509Certificate(renewed.cert).verify(new X509Certificate(root).publicKey));
  assert.deepEqual(await readFile(network.trust.certificatePath), root);
  assert.equal((await stat(network.trust.keyPath)).mode & 0o777, 0o600);
  await writeFile(network.trust.keyPath, renewed.key);
  const reloaded = new NetworkAccess(store);
  await assert.rejects(reloaded.certificate(), /trust certificate needs attention/);
  assert.deepEqual(await readFile(network.trust.certificatePath), root, 'Corrupt state must never silently replace the trusted root');
});
