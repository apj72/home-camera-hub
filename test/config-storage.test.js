import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, symlink, access, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateConfig, writePrivateJson } from '../src/config.js';
import { pruneRecordings, cameraFolder, acquireLock } from '../src/storage.js';
import { makePlist } from '../src/service.js';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'ring-recorder-test-'));

test('configuration rejects unsafe limits, invalid triggers and duplicate camera IDs', () => {
  const base = { outputDirectory: './clips', cameras: [{ id: '1', name: 'Front Door' }] };
  assert.equal(validateConfig(base, '/tmp/example').outputDirectory, '/tmp/example/clips');
  assert.throws(() => validateConfig({ ...base, durationSeconds: 0 }), /durationSeconds/);
  assert.throws(() => validateConfig({ ...base, minimumFreeGB: -1 }), /minimumFreeGB/);
  assert.throws(() => validateConfig({ ...base, cameras: [...base.cameras, ...base.cameras] }), /Duplicate/);
  assert.throws(() => validateConfig({ ...base, cameras: [{ id: '1', name: 'Front', triggers: ['continuous'] }] }), /triggers/);
});

test('camera folder names cannot escape storage and distinct IDs stay separate', () => {
  assert.equal(cameraFolder({ id: '12', name: '../../Back Door' }), 'back-door-12');
  assert.notEqual(cameraFolder({ id: '1', name: 'Door' }), cameraFolder({ id: '2', name: 'Door' }));
});

test('private JSON writes replace atomically and use owner-only permissions', async () => {
  const file = path.join(await temp(), 'state.json');
  await writePrivateJson(file, { version: 1 });
  await writePrivateJson(file, { version: 2 });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 2 });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test('retention deletes only expired paired application clips, preserving recent and unrelated files and symlinks', async () => {
  const root = await temp();
  const directory = path.join(root, 'front-1');
  await mkdir(directory);
  const metadata = { application: 'ring-local-recorder', status: 'complete', createdAt: '2020-01-01T00:00:00.000Z' };
  for (const name of ['old', 'recent', 'unrelated']) {
    await writeFile(path.join(directory, `${name}.mp4`), 'video');
    await writeFile(path.join(directory, `${name}.json`), JSON.stringify({ ...metadata, ...(name === 'recent' ? { createdAt: new Date().toISOString() } : {}), ...(name === 'unrelated' ? { application: 'something-else' } : {}) }));
  }
  const outside = path.join(root, 'precious.mp4');
  await writeFile(outside, 'keep me');
  await symlink(outside, path.join(directory, 'linked.mp4'));
  await writeFile(path.join(directory, 'linked.json'), JSON.stringify(metadata));
  await symlink(directory, path.join(root, 'linked-directory'));
  assert.equal(await pruneRecordings(root, 14), 1);
  await assert.rejects(access(path.join(directory, 'old.mp4')));
  await access(path.join(directory, 'recent.mp4'));
  await access(path.join(directory, 'unrelated.mp4'));
  assert.equal(await readFile(outside, 'utf8'), 'keep me');
});

test('single-instance lock refuses a live owner and recovers a dead owner', async () => {
  const file = path.join(await temp(), 'lock');
  const release = await acquireLock(file);
  await assert.rejects(acquireLock(file), /already running/);
  await release();
  await writeFile(file, '2147483647');
  const releaseRecovered = await acquireLock(file);
  assert.equal(await readFile(file, 'utf8'), String(process.pid));
  await releaseRecovered();
});

test('launch agent escapes paths and uses the portable launcher and caffeinate', () => {
  const plist = makePlist('/tmp/Example & Friends/Recorder');
  assert.match(plist, /Example &amp; Friends/);
  assert.match(plist, /\/usr\/bin\/caffeinate/);
  assert.match(plist, /scripts\/run.sh/);
  assert.doesNotMatch(plist, /Cellar/);
});
