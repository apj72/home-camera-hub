import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validateBundle, fileHashes } from '../src/bundle.js';
import { buildKeychainHelper } from '../scripts/keychain-helper.mjs';
import { systemOperations } from '../scripts/update.mjs';
import { migrateInstallation, restoreMigration } from '../scripts/migrate.mjs';
import { CredentialStore } from '../src/credentials.js';

const exec = promisify(execFile);
async function temporary(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hub-bundle-'));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
async function syntheticBundle(t) {
  const root = await temporary(t);
  for (const file of ['runtime/bin/node', 'runtime/bin/ffmpeg', 'runtime/bin/ffprobe', 'runtime/bin/HomeCameraHubCredentials', 'node_modules/ring-client-api/package.json', 'node_modules/hls.js/dist/hls.min.js', 'package-lock.json']) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true }); await writeFile(path.join(root, file), file);
  }
  const files = await fileHashes(root, ['runtime/bin', 'node_modules', 'package-lock.json']);
  await writeFile(path.join(root, 'runtime/manifest.json'), JSON.stringify({ schema: 1, platform: 'darwin', arch: 'arm64', files }));
  return root;
}
test('bundle validation rejects damaged, incomplete and incompatible packages', async t => {
  const root = await syntheticBundle(t), options = { platform: 'darwin', arch: 'arm64' };
  assert.equal(await validateBundle(root, options), true);
  await assert.rejects(validateBundle(root, { ...options, arch: 'x64' }), /not compatible/);
  await writeFile(path.join(root, 'runtime/bin/node'), 'damaged');
  await assert.rejects(validateBundle(root, options), /damaged/);
  await rm(path.join(root, 'runtime/bin/ffmpeg'));
  await assert.rejects(validateBundle(root, options), /missing/);
});
test('source-only checkouts do not claim a bundled runtime and linked files are refused', async t => {
  const root = await temporary(t); assert.equal(await validateBundle(root), false);
  await writeFile(path.join(root, 'real'), 'fixture'); await symlink('real', path.join(root, 'link'));
  await assert.rejects(fileHashes(root, ['link']), /symbolic/);
});
test('packaged helper is copied and verified without invoking a compiler', { skip: process.platform !== 'darwin' }, async t => {
  const root = await temporary(t), source = path.join(root, 'source'), data = path.join(root, 'data');
  await mkdir(path.join(source, 'scripts/native'), { recursive: true }); await mkdir(path.join(source, 'runtime/bin'), { recursive: true });
  await writeFile(path.join(source, 'scripts/native/credentials.swift'), 'synthetic source');
  await writeFile(path.join(source, 'runtime/bin/HomeCameraHubCredentials'), 'synthetic binary');
  await writeFile(path.join(source, 'runtime/manifest.json'), '{}');
  await writeFile(path.join(source, 'runtime/helper-source.sha256'), createHash('sha256').update('synthetic source').digest('hex'));
  const commands = [], command = async (executable, args) => { commands.push([path.basename(executable), args]); };
  const helper = await buildKeychainHelper(source, data, { command });
  assert.equal(await readFile(helper, 'utf8'), 'synthetic binary');
  assert.deepEqual(commands.map(([name]) => name), ['codesign', 'HomeCameraHubCredentials']);
  assert.deepEqual(commands[1][1], ['--self-test']);
  await writeFile(path.join(source, 'scripts/native/credentials.swift'), 'changed');
  await assert.rejects(buildKeychainHelper(source, data, { command }), /does not match/);
  assert.equal(commands.some(([name]) => name === 'xcrun'), false);
});

const packaged = process.env.HUB_TEST_BUNDLE_DIRECTORY;
test('extracted complete package works with no development tools on PATH', { skip: !packaged, timeout: 120000 }, async t => {
  const data = await temporary(t), bin = path.join(packaged, 'runtime/bin');
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, RING_RECORDER_STATE_DIR: data };
  assert.equal(await validateBundle(packaged), true);
  await exec(path.join(bin, 'node'), ['--input-type=module', '-e', "import {systemOperations} from './scripts/update.mjs'; await systemOperations().prepare(process.cwd(), {environment:{}});"], { cwd: packaged, env });
  // Copy/signature/self-test only: never read or write the real login Keychain.
  await buildKeychainHelper(packaged, path.join(data, 'private'));
  const clip = path.join(data, 'synthetic.mp4'), still = path.join(data, 'synthetic.jpg');
  await exec(path.join(bin, 'ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip], { env });
  await exec(path.join(bin, 'ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-i', clip, '-frames:v', '1', still], { env });
  const probe = JSON.parse((await exec(path.join(bin, 'ffprobe'), ['-v', 'quiet', '-show_streams', '-of', 'json', clip], { env })).stdout);
  assert.deepEqual(probe.streams.map(stream => stream.codec_name), ['h264', 'aac']);
  assert.ok((await readFile(still)).length > 1000);
  await writeFile(path.join(data, 'installation.json'), JSON.stringify({ directory: packaged }));
  const bootstrap = (await exec('/bin/bash', ['-c', 'source scripts/bootstrap.sh; hub_use_installed_release; hub_select_node "$PWD"; "$hub_node_bin" -p process.versions.node'], { cwd: packaged, env })).stdout;
  assert.match(bootstrap, /24\./);
  // A downloaded copy must dispatch commands to the installed directory.
  const download = path.join(data, 'download'); await mkdir(path.join(download, 'runtime'), { recursive: true });
  await writeFile(path.join(download, 'runtime/manifest.json'), '{}');
  const redirected = (await exec('/bin/bash', ['-c', 'source "$1/scripts/bootstrap.sh"; hub_use_installed_release; pwd', 'hub-check', packaged], { cwd: download, env })).stdout;
  assert.equal(redirected.trim().split('\n').at(-1), packaged);
});

test('complete-package migration and recovery retain connections without compiler, npm or real service/Keychain changes', { skip: !packaged, timeout: 120000 }, async t => {
  const root = await temporary(t), home = path.join(root, 'home');
  const installed = path.join(home, 'git-repos/ring-local-recorder'), destination = path.join(home, 'git-repos/home-camera-hub');
  const oldState = path.join(home, 'Library/Application Support/Ring Local Recorder');
  const data = path.join(home, 'Library/Application Support/Home Camera Hub');
  await mkdir(path.join(installed, 'recordings'), { recursive: true }); await mkdir(oldState, { recursive: true });
  await writeFile(path.join(installed, 'package.json'), JSON.stringify({ name: 'ring-local-recorder', version: '0.3.0' }));
  await writeFile(path.join(installed, 'config.json'), JSON.stringify({ outputDirectory: './recordings', cameras: [{ id: '7', name: 'Synthetic', enabled: true }] }));
  await writeFile(path.join(installed, 'recordings/keep.mp4'), 'synthetic footage');
  await writeFile(path.join(oldState, 'auth.json'), JSON.stringify({ refreshToken: 'synthetic-retained-token' }));
  let item = null;
  const vaultFactory = directory => new CredentialStore(directory, { transport: async (_helper, action, value) => { if (action === 'write') item = structuredClone(value); else return structuredClone(item); } });
  const previous = { environment: { RING_RECORDER_STATE_DIR: oldState } };
  const operations = {
    async inspect() { return previous; }, prepare: systemOperations().prepare,
    async stop() {}, async waitStopped() {}, async restoreService() {},
    async start(target) {
      const bin = path.join(target, 'runtime/bin');
      const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, RING_RECORDER_STATE_DIR: data };
      const output = (await exec('/bin/bash', ['scripts/run.sh', 'help'], { cwd: target, env })).stdout;
      assert.match(output, /Camera Hub|Ring/);
    },
    async healthy(version) { assert.equal(version, JSON.parse(await readFile(path.join(packaged, 'package.json'), 'utf8')).version); },
  };
  const result = await migrateInstallation({ source: packaged, installed, destination, home, operations, vaultFactory, log() {} });
  assert.equal((await vaultFactory(data).read('ring')).refreshToken, 'synthetic-retained-token');
  assert.equal(await readFile(path.join(data, 'recordings/keep.mp4'), 'utf8'), 'synthetic footage');
  assert.match((await exec(path.join(result.backup, 'recovery-node'), ['--version'])).stdout, /v24\./);
  await restoreMigration(result.backup, { operations, vaultFactory, log() {} });
  assert.equal(JSON.parse(await readFile(path.join(installed, 'config.json'), 'utf8')).ffmpegPath, 'ffmpeg');
  assert.equal(JSON.parse(await readFile(path.join(oldState, 'auth.json'), 'utf8')).refreshToken, 'synthetic-retained-token');
});
