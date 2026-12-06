import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, stat, access, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { installerAddress, macTrustInstaller } from '../src/hub/mac-installer.js';
import { networkAddresses } from '../src/hub/network.js';
import { startHub } from '../src/hub/server.js';
import { validateConfig } from '../src/config.js';

const exec = promisify(execFile);
test('Mac trust installer accepts only private HTTPS addresses without credentials, redirects or injected shell text', () => {
  assert.equal(installerAddress('https://192.168.50.12:8769'), 'https://192.168.50.12:8769');
  assert.equal(installerAddress('https://camera-hub.local:8769'), 'https://camera-hub.local:8769');
  for (const value of ['http://192.168.50.12:8769', 'https://example.com:8769', 'https://127.0.0.1:8769', 'https://localhost:8769', 'https://192.168.50.12', 'https://user:password@192.168.50.12:8769', 'https://192.168.50.12:8769/?redirect=x', 'https://192.168.50.12:8769/#x', 'https://192.168.50.12:8769/$(touch /tmp/unwanted)']) assert.throws(() => installerAddress(value));
});

test('server-generated Mac installer contains only public data and validates real TLS before host-scoped user trust', { skip: networkAddresses().length === 0 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'camera-hub-trust-test-'));
  const config = validateConfig({ outputDirectory: path.join(directory, 'recordings'), cameras: [{ id: '1', name: 'Fixture' }], minimumFreeGB: 0 });
  await mkdir(config.outputDirectory);
  const app = await startHub(config, null, { directory, privateDirectory: path.join(directory, 'private'), port: 0, lan: { enabled: true, port: 0 } });
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  await assert.rejects(macTrustInstaller(app.network), /Prepare trusted/);
  await app.network.prepareTrust();
  const archive = path.join(directory, 'setup.zip');
  await writeFile(archive, await macTrustInstaller(app.network));
  const extracted = path.join(directory, 'extracted');
  await exec('/usr/bin/ditto', ['-x', '-k', archive, extracted]);
  const folder = path.join(extracted, 'Camera Hub Mac Setup');
  assert.deepEqual((await readdir(folder)).sort(), ['Read me.txt', 'Trust Camera Hub.command', 'hub-root.pem', 'hub-server.pem', 'hub-url.txt', 'root-fingerprint.txt'].sort());
  for (const file of await readdir(folder)) assert.doesNotMatch(await readFile(path.join(folder, file), 'utf8'), /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/);
  const installer = path.join(folder, 'Trust Camera Hub.command');
  assert.ok((await stat(installer)).mode & 0o100);
  const check = await exec('/bin/bash', [installer, '--check']);
  assert.match(check.stdout, /No Keychain or trust settings were changed/);

  // Exercise installation and cancellation with a fake security executable.
  // The actual installer is also run above in its read-only mode. No test adds
  // or changes certificates in the user's real Keychain or trust settings.
  const mock = path.join(directory, 'fake-security'), log = path.join(directory, 'calls'), installed = path.join(directory, 'installed');
  await writeFile(mock, `#!/bin/bash\nprintf '%s\\n' "$@" >> "$TRUST_TEST_LOG"\ncase "$1" in\nverify-cert) [ -f "$TRUST_TEST_STATE" ];;\nadd-trusted-cert) [ "\${TRUST_TEST_DENY:-}" != yes ] || exit 1; /usr/bin/touch "$TRUST_TEST_STATE";;\nremove-trusted-cert) /bin/rm -f "$TRUST_TEST_STATE";;\n*) exit 2;;\nesac\n`, { mode: 0o755 });
  const template = await readFile(installer, 'utf8');
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  await writeFile(installer, template.replaceAll('/usr/bin/security', quote(mock)));
  const environment = { ...process.env, TRUST_TEST_LOG: log, TRUST_TEST_STATE: installed };
  const result = await exec('/bin/bash', [installer, 'install'], { env: environment });
  assert.match(result.stdout, /Setup complete/);
  const calls = await readFile(log, 'utf8');
  const host = new URL(app.network.publicStatus().urls[0]).hostname;
  assert.ok(calls.includes(`add-trusted-cert\n-r\ntrustRoot\n-p\nssl\n-s\n${host}\n-k\n${path.join(os.homedir(), 'Library/Keychains/login.keychain-db')}`));
  assert.ok(!calls.includes('\n-d\n'), 'Must not modify admin/system trust');
  await writeFile(log, '');
  assert.match((await exec('/bin/bash', [installer, 'install'], { env: environment })).stdout, /already trusted/);
  assert.ok(!(await readFile(log, 'utf8')).includes('add-trusted-cert'));
  await exec('/bin/bash', [installer, '--remove'], { env: environment });
  await assert.rejects(access(installed));
  await assert.rejects(exec('/bin/bash', [installer, 'install'], { env: { ...environment, TRUST_TEST_DENY: 'yes' } }));
  await assert.rejects(access(installed));
  await writeFile(log, '');
  await writeFile(path.join(folder, 'root-fingerprint.txt'), '0'.repeat(64));
  await assert.rejects(exec('/bin/bash', [installer, 'install'], { env: environment }), error => /fingerprint does not match/.test(error.stderr));
  assert.equal(await readFile(log, 'utf8'), '');
  await writeFile(path.join(folder, 'hub-url.txt'), `https://192.168.50.12:8769/$(touch '${path.join(directory, 'injected')}')`);
  await assert.rejects(exec('/bin/bash', [installer, 'install'], { env: environment }), error => /valid HTTPS hub address/.test(error.stderr));
  await assert.rejects(access(path.join(directory, 'injected')));
});
