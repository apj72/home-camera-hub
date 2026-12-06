import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { CredentialStore, helperTransport } from '../src/credentials.js';

test('Keychain credentials serialize Ring and Google/Tapo token changes without writing plaintext connection files', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hub-keychain-test-')); t.after(() => rm(directory, { recursive: true, force: true }));
  let entry = null; const calls = [];
  const transport = async (helper, action, value) => { calls.push({ helper, action }); await Promise.resolve(); if (action === 'write') entry = structuredClone(value); else return structuredClone(entry); };
  const store = new CredentialStore(directory, { transport });
  await store.activate({ ring: { refreshToken: 'fixture-ring', systemId: 'fixture' }, hub: { nest: { refreshToken: 'fixture-google' }, tapo: { password: 'fixture' } } });
  await Promise.all([store.write('ring', { refreshToken: 'rotated-ring', systemId: 'fixture' }), store.write('hub', { nest: { refreshToken: 'rotated-google' }, tapo: { password: 'kept' } })]);
  assert.equal((await store.read('ring')).refreshToken, 'rotated-ring');
  assert.equal((await store.read('hub')).nest.refreshToken, 'rotated-google');
  assert.equal((await store.read('hub')).tapo.password, 'kept');
  for (const file of ['auth.json', 'hub-secrets.json']) await assert.rejects(access(path.join(directory, file)));
  const marker = await readFile(store.markerPath, 'utf8');
  assert.ok(!marker.includes('rotated')); assert.ok(calls.every(call => call.helper.endsWith('HomeCameraHubCredentials')));
});

test('missing or locked Keychain entries fail without silently replacing saved connections', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hub-keychain-failure-')); t.after(() => rm(directory, { recursive: true, force: true }));
  let entry;
  const store = new CredentialStore(directory, { transport: async (_helper, action, value) => { if (action === 'write') entry = value; else return entry; } });
  await store.activate({ ring: { refreshToken: 'fixture' }, hub: {} }); entry = null;
  await assert.rejects(store.read('ring'), /missing or invalid/);
  await assert.rejects(store.write('ring', { refreshToken: 'must-not-overwrite' }), /missing or invalid/);
  store.transport = async () => { throw new Error('Keychain locked'); };
  await assert.rejects(store.read('hub'), /locked/);
  await assert.rejects(access(path.join(directory, 'auth.json')));
});

test('the helper transport sends credentials only through stdin and fresh setup can recover an existing Keychain entry', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hub-keychain-pipe-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const helper = path.join(directory, 'helper');
  await writeFile(helper, '#!/bin/bash\n[ "$#" -eq 1 ] || exit 3\n[ "$1" = write ] || exit 3\n/bin/cat >/dev/null\n', { mode: 0o700 });
  await helperTransport(helper, 'write', { schema: 1, ring: { refreshToken: 'fixture-piped-value' } });
  let entry = { schema: 1, ring: { refreshToken: 'existing-keychain' }, hub: { nest: { refreshToken: 'existing-google' } } };
  const store = new CredentialStore(directory, { transport: async (_helper, action, value) => { if (action === 'write') entry = structuredClone(value); else return structuredClone(entry); } });
  await store.restoreOrCreate();
  assert.equal((await store.read('ring')).refreshToken, 'existing-keychain');
  assert.equal((await store.read('hub')).nest.refreshToken, 'existing-google');
});
