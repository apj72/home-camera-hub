import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, access, symlink, stat, cp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { makePlist } from '../src/service.js';
import { planUpdate, runUpdate, restoreBackup, releaseEntries, serviceEnvironment, isAdditionalHubService } from '../scripts/update.mjs';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hub-update-test-'));
  const source = path.join(root, 'release'), target = path.join(root, 'installation'), home = path.join(root, 'home');
  await mkdir(source); await mkdir(target); await mkdir(home);
  const stateDirectory = path.join(home, 'Library', 'Application Support', 'Ring Local Recorder');
  await mkdir(path.join(stateDirectory, 'network'), { recursive: true });
  for (const entry of releaseEntries) {
    if (['src','public','scripts','test'].includes(entry)) { await mkdir(path.join(source, entry)); await writeFile(path.join(source, entry, 'fixture.txt'), `new-${entry}`); }
    else await writeFile(path.join(source, entry), `new-${entry}`);
  }
  await writeFile(path.join(source, 'package.json'), JSON.stringify({ name: 'home-camera-hub', version: '9.0.0' }));
  await writeFile(path.join(target, 'package.json'), JSON.stringify({ name: 'ring-local-recorder', version: '1.0.0' }));
  await mkdir(path.join(target, 'src')); await writeFile(path.join(target, 'src', 'fixture.txt'), 'old-code');
  await mkdir(path.join(target, 'node_modules')); await writeFile(path.join(target, 'node_modules', 'fixture.txt'), 'old-dependencies');
  const preserved = new Map([
    [path.join(target, 'config.json'), '{"outputDirectory":"./recordings","cameras":[{"id":"7","name":"Synthetic","enabled":true}]}\n'],
    [path.join(target, 'hub.config.json'), '{"cameras":[{"id":"fixture","provider":"nest","providerId":"saved-device"}]}\n'],
    [path.join(target, '.cache', 'hub-events.json'), '[{"id":"saved-alert"}]\n'],
    [path.join(target, '.cache', 'stills', 'ring-7-fixture.jpg'), 'private-saved-still'],
    [path.join(target, '.cache', 'stills', 'ring-7.json'), '{"id":"ring-7","source":"ring:7"}\n'],
    [path.join(target, 'recordings', 'keep.mp4'), 'precious-video'],
    [path.join(target, 'logs', 'keep.log'), 'old-log'],
    [path.join(target, '.git', 'keep'), 'repository-metadata'],
    [path.join(stateDirectory, 'auth.json'), '{"refreshToken":"synthetic-old-refresh"}\n'],
    [path.join(stateDirectory, 'hub-secrets.json'), '{"nest":{"refreshToken":"synthetic-google"},"tapo":{"password":"synthetic-tapo"},"network":{"accessCode":"synthetic-code"}}\n'],
    [path.join(stateDirectory, 'network', 'private-key.pem'), 'synthetic-private-key'],
    [path.join(stateDirectory, 'network', 'certificate.pem'), 'synthetic-certificate'],
  ]);
  for (const [file, text] of preserved) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); }
  // An accidental private file in a supplied source tree must not overwrite the installation.
  await writeFile(path.join(source, 'config.json'), '{"wrong":"must never copy"}');
  await writeFile(path.join(source, 'hub.config.json'), '{"wrong":"must never copy"}');
  const calls = [];
  const service = { label: 'local.synthetic-camera', plistPath: path.join(home, 'service.plist'), plist: 'synthetic-service', wasLoaded: true, environment: { RING_RECORDER_STATE_DIR: stateDirectory, CUSTOM_SETTING: 'kept' } };
  const operations = {
    async inspect() { return service; },
    async prepare(staging) { calls.push('prepare'); assert.equal(await readFile(path.join(target, 'src', 'fixture.txt'), 'utf8'), 'old-code'); await mkdir(path.join(staging, 'node_modules')); await writeFile(path.join(staging, 'node_modules', 'fixture.txt'), 'new-dependencies'); },
    async stop() { calls.push('stop'); },
    async waitStopped() { calls.push('wait'); },
    async start(_target, previous) { calls.push('start'); assert.equal(previous.environment.CUSTOM_SETTING, 'kept'); },
    async healthy(version) { calls.push('healthy'); assert.equal(version, '9.0.0'); },
    async restoreService(previous) { calls.push('restore'); assert.equal(previous.plist, service.plist); },
  };
  return { root, source, target, home, stateDirectory, preserved, calls, operations, options: { source, target, home, operations, log() {} } };
}
async function assertPreserved(files) { for (const [file, text] of files) assert.equal(await readFile(file, 'utf8'), text, `Changed preserved file: ${path.basename(file)}`); }

test('a stale hub LaunchAgent is recognized from its exact label and launcher without reading a deleted Downloads folder', () => {
  const value = { Label: 'local.home-camera-hub', WorkingDirectory: '/tmp/deleted-hub-release', ProgramArguments: ['/usr/bin/caffeinate', '-i', '/bin/bash', '/tmp/deleted-hub-release/scripts/run.sh', 'start'] };
  assert.equal(isAdditionalHubService(value), true);
  assert.equal(isAdditionalHubService({ ...value, Label: 'local.unrelated-service' }), false);
  assert.equal(isAdditionalHubService({ ...value, ProgramArguments: ['/bin/bash', '/tmp/unrelated.sh'] }), false);
});

test('updater replaces only application files and dependencies, preserving every connection and data file byte-for-byte', async () => {
  const f = await fixture(); const result = await runUpdate(f.options);
  assert.equal(result.status, 'updated');
  assert.equal((await readFile(path.join(f.target, 'src', 'fixture.txt'), 'utf8')), 'new-src');
  assert.equal((await readFile(path.join(f.target, 'node_modules', 'fixture.txt'), 'utf8')), 'new-dependencies');
  await assertPreserved(f.preserved);
  assert.deepEqual(f.calls, ['prepare','stop','wait','start','healthy']);
  assert.equal((await stat(result.backup)).mode & 0o777, 0o700);
  assert.equal((await stat(path.join(result.backup, 'update-info.json'))).mode & 0o777, 0o600);
  await access(path.join(result.backup, 'Restore.command'));
  assert.equal(await readFile(path.join(result.backup, 'application', 'src', 'fixture.txt'), 'utf8'), 'old-code');
  assert.equal(await readFile(path.join(result.backup, 'private-state', 'auth.json'), 'utf8'), f.preserved.get(path.join(f.stateDirectory, 'auth.json')));
  await assert.rejects(access(path.join(f.target, '.cache', 'updater.lock')));
});

test('dependency preparation failure leaves the existing service, application and connections untouched', async () => {
  const f = await fixture(); f.operations.prepare = async () => { throw new Error('simulated registry outage'); };
  await assert.rejects(runUpdate(f.options), /simulated registry outage/);
  assert.deepEqual(f.calls, []); await assertPreserved(f.preserved);
  assert.equal(await readFile(path.join(f.target, 'src', 'fixture.txt'), 'utf8'), 'old-code');
  assert.equal(await readFile(path.join(f.target, 'node_modules', 'fixture.txt'), 'utf8'), 'old-dependencies');
});

test('startup health failure automatically restores the previous code, dependencies and service', async () => {
  const f = await fixture(); f.operations.healthy = async () => { throw new Error('simulated startup failure'); };
  await assert.rejects(runUpdate(f.options), /simulated startup failure/);
  assert.equal(await readFile(path.join(f.target, 'src', 'fixture.txt'), 'utf8'), 'old-code');
  assert.equal(await readFile(path.join(f.target, 'node_modules', 'fixture.txt'), 'utf8'), 'old-dependencies');
  assert.equal((JSON.parse(await readFile(path.join(f.target, 'package.json')))).version, '1.0.0');
  await assertPreserved(f.preserved);
  assert.equal(f.calls.at(-1), 'restore');
  await assert.rejects(access(path.join(f.target, 'Update.command')));
});

test('manual recovery restores application files while retaining credentials rotated after an update', async () => {
  const f = await fixture(); const result = await runUpdate(f.options);
  const tokenFile = path.join(f.stateDirectory, 'auth.json'); const refreshed = '{"refreshToken":"synthetic-new-refresh"}';
  await writeFile(tokenFile, refreshed);
  await restoreBackup(result.backup, { operations: f.operations, log() {} });
  assert.equal(await readFile(tokenFile, 'utf8'), refreshed);
  assert.equal(await readFile(path.join(f.target, 'src', 'fixture.txt'), 'utf8'), 'old-code');
  assert.equal(await readFile(path.join(f.target, 'hub.config.json'), 'utf8'), f.preserved.get(path.join(f.target, 'hub.config.json')));
});

test('read-only preflight derives the legacy install path from the user home without changing files', async () => {
  const f = await fixture(); const plan = await planUpdate(f.options);
  assert.equal(plan.target, f.target); assert.equal(plan.toVersion, '9.0.0');
  await assert.rejects(access(path.join(f.target, '.cache', 'updater.lock')));
  await assertPreserved(f.preserved);
  await assert.rejects(planUpdate({ source: f.source, home: f.home }), /Existing installation not found/);
});

test('updater refuses self-updates, unrecognized destinations and source symlinks before touching the installation', async () => {
  const f = await fixture();
  await assert.rejects(planUpdate({ ...f.options, source: f.target }), /Extract the update separately/);
  await writeFile(path.join(f.target, 'package.json'), '{"name":"unrelated-app"}');
  await assert.rejects(runUpdate(f.options), /recognized camera hub/);
  await writeFile(path.join(f.target, 'package.json'), '{"name":"ring-local-recorder"}');
  await symlink(path.join(f.root, 'not-source'), path.join(f.source, 'src', 'danger'));
  await assert.rejects(runUpdate(f.options), /symbolic links/);
  assert.deepEqual(f.calls, []); await assertPreserved(f.preserved);
});


test('service environment values with XML and replacement characters survive service migration', () => {
  const value = '$&<quoted>"literal';
  const plist = serviceEnvironment(makePlist('/tmp/Example Recorder'), { CUSTOM_SETTING: value, PATH: '/usr/bin' });
  assert.ok(plist.includes('<key>CUSTOM_SETTING</key><string>$&amp;&lt;quoted&gt;&quot;literal</string>'));
  assert.equal((plist.match(/<key>EnvironmentVariables<\/key>/g) || []).length, 1);
});

test('private state under a service-specific HOME is preserved and included in the private backup', async () => {
  const f = await fixture();
  const serviceHome = path.join(f.root, 'service-home');
  const serviceState = path.join(serviceHome, 'Library', 'Application Support', 'Ring Local Recorder');
  await cp(f.stateDirectory, serviceState, { recursive: true });
  const text = '{"refreshToken":"synthetic-custom-home"}';
  await writeFile(path.join(serviceState, 'auth.json'), text);
  delete f.operations.inspect;
  const service = { label: 'local.synthetic-camera', plistPath: path.join(f.home, 'service.plist'), plist: 'synthetic-service', wasLoaded: true, environment: { HOME: serviceHome, CUSTOM_SETTING: 'kept' } };
  f.operations.inspect = async () => service;
  const result = await runUpdate(f.options);
  assert.equal(await readFile(path.join(result.backup, 'private-state', 'auth.json'), 'utf8'), text);
  assert.equal(await readFile(path.join(serviceState, 'auth.json'), 'utf8'), text);
});

test('automatic rollback keeps a provider refresh token rotated during a failed new startup', async () => {
  const f = await fixture();
  const tokenFile = path.join(f.stateDirectory, 'auth.json');
  const rotated = '{"refreshToken":"synthetic-rotated"}';
  f.operations.start = async () => { await writeFile(tokenFile, rotated); };
  f.operations.healthy = async () => { throw new Error('simulated startup failure'); };
  await assert.rejects(runUpdate(f.options), /simulated startup failure/);
  assert.equal(await readFile(tokenFile, 'utf8'), rotated);
  assert.equal(await readFile(path.join(f.target, 'src', 'fixture.txt'), 'utf8'), 'old-code');
});
