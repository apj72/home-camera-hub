import path from 'node:path';
import { readFile, mkdir, writeFile, rename, chmod } from 'node:fs/promises';
import { spawn } from 'node:child_process';

async function json(file) { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw new Error('The saved credential file is invalid or unreadable.'); } }
export async function atomicJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await chmod(temporary, 0o600); await rename(temporary, file);
}
export function helperTransport(helper, action, value) {
  return new Promise((resolve, reject) => {
    const child = spawn(helper, [action], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', settled = false;
    const fail = message => { if (!settled) { settled = true; reject(new Error(message)); } };
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail('Keychain access timed out. Unlock the login Keychain and try again.'); }, 60000);
    child.stdout.on('data', data => { output += data; if (output.length > 1048576) { child.kill(); fail('Invalid Keychain response.'); } });
    child.stderr.on('data', () => {}); // Credentials and native diagnostics never enter logs.
    child.stdin.on('error', () => {});
    child.once('error', () => { clearTimeout(timer); fail('The Keychain helper could not start. Run the installer to repair it.'); });
    child.once('close', code => {
      clearTimeout(timer); if (settled) return;
      if (code === 44 && action === 'read') { settled = true; resolve(null); return; }
      if (code !== 0) { fail('Keychain access failed. Unlock the login Keychain and approve Home Camera Hub access if requested.'); return; }
      try { const result = action === 'read' ? JSON.parse(output) : null; settled = true; resolve(result); }
      catch { fail('The saved Keychain entry is invalid.'); }
    });
    // Secrets travel through a pipe, never command-line arguments or shell text.
    child.stdin.end(action === 'write' ? JSON.stringify(value) : undefined);
  });
}
export class CredentialStore {
  constructor(directory, { transport = helperTransport } = {}) {
    this.directory = directory; this.transport = transport; this.pending = Promise.resolve();
    this.markerPath = path.join(directory, 'credentials-store.json');
    this.helper = path.join(directory, 'tools', 'HomeCameraHubCredentials');
    this.mode = null;
  }
  async keychain() {
    if (this.mode !== null) return this.mode;
    const marker = await json(this.markerPath);
    if (marker && marker.storage !== 'macos-keychain') throw new Error('Unknown credential storage. Run the installer to repair it.');
    return this.mode = Boolean(marker);
  }
  async read(name) {
    if (!['ring', 'hub'].includes(name)) throw new Error('Unknown credential section.');
    await this.pending;
    if (!await this.keychain()) return json(path.join(this.directory, name === 'ring' ? 'auth.json' : 'hub-secrets.json'));
    const value = await this.transport(this.helper, 'read');
    if (!value || value.schema !== 1) throw new Error('The Home Camera Hub Keychain entry is missing or invalid. Run the installer to restore it.');
    return value[name] || null;
  }
  write(name, value) {
    if (!['ring', 'hub'].includes(name)) return Promise.reject(new Error('Unknown credential section.'));
    const snapshot = structuredClone(value);
    const operation = this.pending.then(async () => {
      if (!await this.keychain()) return atomicJson(path.join(this.directory, name === 'ring' ? 'auth.json' : 'hub-secrets.json'), snapshot);
      const existing = await this.transport(this.helper, 'read');
      if (!existing || existing.schema !== 1) throw new Error('The Home Camera Hub Keychain entry is missing or invalid.');
      await this.transport(this.helper, 'write', { ...existing, [name]: snapshot });
    });
    this.pending = operation.catch(() => {}); return operation;
  }
  async activate(value) {
    await this.transport(this.helper, 'write', { ...value, schema: 1 });
    const saved = await this.transport(this.helper, 'read');
    if (JSON.stringify(saved) !== JSON.stringify({ ...value, schema: 1 })) throw new Error('The Keychain entry did not verify. Existing connection files were retained.');
    await atomicJson(this.markerPath, { storage: 'macos-keychain', schema: 1, service: 'local.home-camera-hub', account: 'connections-v1' });
    this.mode = true;
  }
  async nativeSnapshot() {
    const value = await this.transport(this.helper, 'read');
    if (value && value.schema !== 1) throw new Error('The existing Keychain entry is invalid. It was not overwritten.');
    return value;
  }
  async restoreOrCreate() {
    const existing = await this.nativeSnapshot();
    await this.activate(existing || { ring: await this.read('ring'), hub: await this.read('hub') || { nest: {}, tapo: {} } });
  }
}
const stores = new Map();
export function credentials(directory) {
  const key = path.resolve(directory);
  if (!stores.has(key)) stores.set(key, new CredentialStore(key));
  return stores.get(key);
}
