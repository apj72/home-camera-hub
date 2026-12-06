import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, cp, access, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { releaseEntries } from '../scripts/update.mjs';
import { migrateInstallation, restoreMigration } from '../scripts/migrate.mjs';
import { planInstall, install, runningDashboard, freshInstall } from '../scripts/install.mjs';
import { CredentialStore } from '../src/credentials.js';
import { projectDirectory } from '../src/config.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hub-migration-')); t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), source = path.join(root, 'release'), installed = path.join(home, 'git-repos', 'ring-local-recorder'), destination = path.join(home, 'git-repos', 'home-camera-hub');
  const oldState = path.join(home, 'Library', 'Application Support', 'Ring Local Recorder'), dataDirectory = path.join(home, 'Library', 'Application Support', 'Home Camera Hub');
  await mkdir(source, { recursive: true }); await mkdir(path.join(installed, 'recordings'), { recursive: true }); await mkdir(path.join(oldState, 'network'), { recursive: true });
  for (const file of releaseEntries) await cp(path.join(projectDirectory, file), path.join(source, file), { recursive: true });
  await writeFile(path.join(source, 'package.json'), JSON.stringify({ name: 'home-camera-hub', version: '9.0.0' }));
  await writeFile(path.join(installed, 'package.json'), JSON.stringify({ name: 'ring-local-recorder', version: '0.3.0' }));
  await writeFile(path.join(installed, 'config.json'), JSON.stringify({ outputDirectory: './recordings', cameras: [{ id: '7', name: 'Fixture', enabled: true }], durationSeconds: 30 }));
  await writeFile(path.join(installed, 'hub.config.json'), JSON.stringify({ cameras: [{ id: 'nest-1', provider: 'nest', providerId: 'fixture-device', ipAddress: '192.168.50.20' }] }));
  await mkdir(path.join(installed, '.cache', 'stills'), { recursive: true });
  await writeFile(path.join(installed, '.cache', 'stills', 'fixture.jpg'), 'private-still');
  await writeFile(path.join(installed, '.cache', 'hub-events.json'), '[{"id":"fixture-event"}]');
  await writeFile(path.join(installed, 'recordings', 'keep.mp4'), 'private-footage');
  await writeFile(path.join(oldState, 'auth.json'), JSON.stringify({ refreshToken: 'fixture-ring-token', systemId: 'fixture-system' }));
  await writeFile(path.join(oldState, 'hub-secrets.json'), JSON.stringify({ nest: { refreshToken: 'fixture-google-token', clientSecret: 'fixture-secret' }, tapo: { password: 'fixture-camera-password' }, network: { accessCode: 'fixture-lan-code' } }));
  await writeFile(path.join(oldState, 'network', 'certificate.pem'), 'existing-certificate');
  await writeFile(path.join(oldState, 'network', 'private-key.pem'), 'existing-key');
  let entry = null; const calls = [];
  const vaultFactory = directory => new CredentialStore(directory, { transport: async (_helper, action, value) => { if (action === 'write') entry = structuredClone(value); else return structuredClone(entry); } });
  const previous = { label: 'local.fixture-old', plistPath: path.join(home, 'legacy.plist'), plist: 'fixture-plist', wasLoaded: true, environment: { CUSTOM_SETTING: 'kept', RING_RECORDER_STATE_DIR: oldState } };
  const operations = {
    async inspect() { return previous; },
    async prepare(stage) { calls.push('prepare'); await mkdir(path.join(stage, 'node_modules')); await writeFile(path.join(stage, 'node_modules', 'fixture'), 'dependencies'); },
    async stop(target) { calls.push(`stop:${target}`); }, async waitStopped() {},
    async start(target, service) { calls.push('start'); assert.equal(target, destination); assert.equal(service.environment.CUSTOM_SETTING, 'kept'); assert.equal(service.environment.RING_RECORDER_STATE_DIR, dataDirectory); },
    async healthy(version) { calls.push('healthy'); assert.equal(version, '9.0.0'); },
    async restoreService() { calls.push('restore'); },
  };
  const buildHelper = async () => { calls.push('helper'); };
  const options = { source, installed, destination, home, operations, vaultFactory, buildHelper, log() {} };
  return { root, home, source, installed, destination, oldState, dataDirectory, previous, calls, vaultFactory, operations, options };
}

test('migration relocates the application, data, all connection credentials and existing TLS identity without reconnecting', async t => {
  const f = await fixture(t); const result = await migrateInstallation(f.options);
  assert.equal(result.status, 'migrated');
  assert.equal(JSON.parse(await readFile(path.join(f.destination, 'package.json'), 'utf8')).version, '9.0.0');
  for (const file of ['config.json', 'hub.config.json', 'auth.json', 'hub-secrets.json']) await assert.rejects(access(path.join(f.destination, file)));
  const config = JSON.parse(await readFile(path.join(f.dataDirectory, 'config.json'), 'utf8'));
  assert.equal(config.cameras[0].id, '7'); assert.equal(config.outputDirectory, path.join(f.dataDirectory, 'recordings'));
  assert.equal(await readFile(path.join(config.outputDirectory, 'keep.mp4'), 'utf8'), 'private-footage');
  assert.equal(await readFile(path.join(f.dataDirectory, '.cache', 'stills', 'fixture.jpg'), 'utf8'), 'private-still');
  assert.equal(await readFile(path.join(f.dataDirectory, 'network', 'certificate.pem'), 'utf8'), 'existing-certificate');
  const vault = f.vaultFactory(f.dataDirectory);
  assert.equal((await vault.read('ring')).refreshToken, 'fixture-ring-token');
  const secrets = await vault.read('hub'); assert.equal(secrets.nest.refreshToken, 'fixture-google-token'); assert.equal(secrets.tapo.password, 'fixture-camera-password'); assert.equal(secrets.network.accessCode, 'fixture-lan-code');
  await assert.rejects(access(f.installed)); await assert.rejects(access(path.join(f.dataDirectory, 'auth.json')));
  await access(path.join(result.backup, 'original-installation', 'config.json')); await access(path.join(result.backup, 'Restore Migration.command'));
  await restoreMigration(result.backup, { operations: f.operations, vaultFactory: f.vaultFactory, log() {} });
  await access(path.join(f.installed, 'recordings', 'keep.mp4'));
  await writeFile(path.join(f.oldState, 'auth.json'), '{"refreshToken":"rotated-after-recovery"}');
  await restoreMigration(result.backup, { operations: f.operations, vaultFactory: f.vaultFactory, log() {} });
  assert.equal(JSON.parse(await readFile(path.join(f.oldState, 'auth.json'), 'utf8')).refreshToken, 'rotated-after-recovery');
});

test('bundled migration keeps a recovery runtime, publishes its install marker before startup and restores legacy executable paths', async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.source, 'runtime/bin'), { recursive: true });
  await writeFile(path.join(f.source, 'runtime/manifest.json'), '{}');
  await writeFile(path.join(f.source, 'runtime/bin/node'), 'synthetic recovery node');
  await mkdir(path.join(f.source, 'node_modules'));
  f.operations.prepare = async stage => { await access(path.join(stage, 'runtime/bin/node')); };
  const start = f.operations.start;
  f.operations.start = async (...args) => {
    assert.equal(JSON.parse(await readFile(path.join(f.dataDirectory, 'installation.json'), 'utf8')).directory, f.destination);
    return start(...args);
  };
  const result = await migrateInstallation(f.options);
  assert.equal(await readFile(path.join(result.backup, 'recovery-node'), 'utf8'), 'synthetic recovery node');
  assert.equal(JSON.parse(await readFile(path.join(f.dataDirectory, 'config.json'), 'utf8')).ffmpegPath, path.join(f.destination, 'runtime/bin/ffmpeg'));
  await restoreMigration(result.backup, { operations: f.operations, vaultFactory: f.vaultFactory, log() {} });
  const old = JSON.parse(await readFile(path.join(f.installed, 'config.json'), 'utf8'));
  assert.equal(old.ffmpegPath, 'ffmpeg'); assert.equal(old.ffprobePath, 'ffprobe');
  await assert.rejects(access(path.join(f.dataDirectory, 'installation.json')));
});

test('failed new startup restores the original folder/service and retains credentials rotated during startup', async t => {
  const f = await fixture(t);
  f.operations.healthy = async () => {
    const vault = f.vaultFactory(f.dataDirectory);
    await vault.write('ring', { refreshToken: 'rotated-ring', systemId: 'fixture-system' });
    await vault.write('hub', { nest: { refreshToken: 'rotated-google' }, tapo: { password: 'kept' } });
    throw new Error('fixture unhealthy');
  };
  await assert.rejects(migrateInstallation(f.options), /fixture unhealthy/);
  assert.equal(JSON.parse(await readFile(path.join(f.installed, 'package.json'), 'utf8')).version, '0.3.0');
  assert.equal(await readFile(path.join(f.installed, 'recordings', 'keep.mp4'), 'utf8'), 'private-footage');
  assert.equal(JSON.parse(await readFile(path.join(f.oldState, 'auth.json'), 'utf8')).refreshToken, 'rotated-ring');
  assert.equal(JSON.parse(await readFile(path.join(f.oldState, 'hub-secrets.json'), 'utf8')).nest.refreshToken, 'rotated-google');
  await assert.rejects(access(f.destination)); assert.ok(f.calls.includes('restore'));
});

test('preparation failure leaves the old service untouched and a cancelled Keychain migration restores it', async t => {
  const f = await fixture(t); f.operations.prepare = async () => { throw new Error('fixture dependency failure'); };
  await assert.rejects(migrateInstallation(f.options), /dependency failure/);
  assert.ok(!f.calls.some(call => call.startsWith('stop:'))); await access(path.join(f.installed, 'recordings', 'keep.mp4'));
  f.operations.prepare = async stage => { await mkdir(path.join(stage, 'node_modules')); };
  await assert.rejects(migrateInstallation({ ...f.options, vaultFactory: directory => {
    const vault = f.vaultFactory(directory); vault.activate = async () => { throw new Error('Keychain authorization cancelled'); }; return vault;
  } }), /authorization cancelled/);
  assert.ok(f.calls.includes('restore')); await access(path.join(f.installed, 'recordings', 'keep.mp4'));
});

test('installer defaults to the new folder, detects version 0.3 and its check mode makes no changes', async t => {
  const f = await fixture(t);
  const plan = await planInstall({ source: f.source, home: f.home });
  assert.equal(plan.mode, 'migrate'); assert.equal(plan.installed, f.installed); assert.equal(plan.target, f.destination);
  const logs = [];
  await install({ source: f.source, home: f.home, check: true, status: async () => '0.3.0', migrate: async () => { assert.fail('check must not migrate'); }, log: line => logs.push(line) });
  assert.ok(logs.join('\n').includes(f.destination)); assert.ok(logs.join('\n').includes('0.3.0'));
  await assert.rejects(access(f.dataDirectory));
  const value = await runningDashboard(async url => url.endsWith('/api/version') ? new Response('{}', { status: 404 }) : url.endsWith('/api/state') ? Response.json({ version: '0.3.0', cameras: [{ private: 'not logged' }] }) : new Response('', { headers: { 'set-cookie': 'fixture=session' } }));
  assert.equal(value, '0.3.0');
});

test('subsequent updates use the canonical folder and retain the same private data and Keychain entry', async t => {
  const f = await fixture(t); await migrateInstallation(f.options);
  const before = await f.vaultFactory(f.dataDirectory).read('hub');
  f.previous.environment.RING_RECORDER_STATE_DIR = f.dataDirectory;
  const plan = await planInstall({ source: f.source, home: f.home });
  assert.equal(plan.installed, f.destination); assert.equal(plan.target, f.destination);
  await migrateInstallation({ ...f.options, installed: f.destination });
  assert.deepEqual(await f.vaultFactory(f.dataDirectory).read('hub'), before);
  await access(path.join(f.dataDirectory, 'recordings', 'keep.mp4'));
  await assert.rejects(access(path.join(f.dataDirectory, 'auth.json')));
});

test('reinstalling missing app files restores saved settings and Keychain connections without a new sign-in', async t => {
  const f = await fixture(t); await migrateInstallation(f.options);
  await rm(f.destination, { recursive: true });
  const plan = await planInstall({ source: f.source, home: f.home }); assert.equal(plan.mode, 'fresh');
  const result = await freshInstall(plan, { operations: f.operations, buildHelper: f.options.buildHelper, vaultFactory: f.vaultFactory, setup: async () => {}, log() {} });
  assert.equal(result.status, 'restored'); assert.equal((await f.vaultFactory(f.dataDirectory).read('ring')).refreshToken, 'fixture-ring-token');
  await access(path.join(f.dataDirectory, 'recordings', 'keep.mp4'));
});

test('an earlier extracted hub folder is archived intact and its additional service is stopped before consolidation', async t => {
  const f = await fixture(t);
  await mkdir(f.destination);
  await writeFile(path.join(f.destination, 'package.json'), '{"name":"home-camera-hub","version":"0.4.0"}');
  await writeFile(path.join(f.destination, 'misplaced-settings.json'), 'preserve-this-too');
  f.previous.additionalService = { label: 'local.fixture-extra' };
  f.operations.stopAdditional = async () => { f.calls.push('stop-additional'); };
  const result = await migrateInstallation(f.options);
  assert.ok(f.calls.indexOf('stop-additional') < f.calls.findIndex(call => call.startsWith('stop:')));
  assert.equal(await readFile(path.join(result.backup, 'extracted-release', 'misplaced-settings.json'), 'utf8'), 'preserve-this-too');
  assert.equal((await f.vaultFactory(f.dataDirectory).read('ring')).refreshToken, 'fixture-ring-token');
});
