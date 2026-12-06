import path from 'node:path';
import os from 'node:os';
import { access, readFile, mkdir, mkdtemp, cp, rename, rm, lstat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applicationEntries, systemOperations } from './update.mjs';
import { migrateInstallation } from './migrate.mjs';
import { buildKeychainHelper } from './keychain-helper.mjs';
import { CredentialStore, atomicJson } from '../src/credentials.js';

const script = fileURLToPath(import.meta.url);
const exists = async file => { try { await access(file); return true; } catch { return false; } };
const manifest = async directory => JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
export async function planInstall({ source = path.resolve(path.dirname(script), '..'), target, from, home = os.homedir() } = {}) {
  source = path.resolve(source);
  const incoming = await manifest(source);
  if (incoming.name !== 'home-camera-hub') throw new Error('This is not a Home Camera Hub release.');
  const destination = path.resolve(target || path.join(home, 'git-repos', 'home-camera-hub'));
  const dataDirectory = path.join(home, 'Library', 'Application Support', 'Home Camera Hub');
  const legacy = path.join(home, 'git-repos', 'ring-local-recorder');
  let installed = from ? path.resolve(from) : null;
  if (!installed && await exists(path.join(legacy, 'config.json'))) installed = legacy;
  if (!installed && await exists(path.join(destination, 'package.json')) && (await exists(path.join(destination, 'config.json')) || await exists(path.join(dataDirectory, 'config.json')))) installed = destination;
  if (installed) {
    const current = await manifest(installed);
    if (!['ring-local-recorder', 'home-camera-hub'].includes(current.name)) throw new Error('The existing folder is not a recognized camera hub.');
    return { mode: source === installed ? 'installed' : 'migrate', source, installed, target: destination, dataDirectory, home, fromVersion: current.version, toVersion: incoming.version };
  }
  if (await exists(destination) && destination !== source) throw new Error('The destination folder already exists without a recognized configuration. No files were changed.');
  return { mode: 'fresh', source, target: destination, dataDirectory, home, fromVersion: null, toVersion: incoming.version };
}
export async function runningDashboard(fetcher = fetch) {
  try {
    const base = 'http://127.0.0.1:8770';
    const root = await fetcher(base, { signal: AbortSignal.timeout(2000) });
    const cookie = root.headers.get('set-cookie')?.split(';')[0];
    if (!root.ok || !cookie) return null;
    for (const route of ['/api/version', '/api/state']) {
      const response = await fetcher(base + route, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(2000) });
      if (!response.ok) continue;
      const value = await response.json();
      if (typeof value.version === 'string' && /^[a-zA-Z0-9.+_-]{1,64}$/.test(value.version)) return value.version;
    }
  } catch {}
  return null;
}
async function setupCommand(directory, dataDirectory) {
  const bin = path.join(directory, 'runtime', 'bin');
  const executable = await exists(path.join(bin, 'node')) ? path.join(bin, 'node') : process.execPath;
  await new Promise((resolve, reject) => {
    const child = spawn(executable, ['src/cli.js', 'setup'], { cwd: directory, env: { ...process.env, PATH: `${bin}:${process.env.PATH || ''}`, RING_RECORDER_STATE_DIR: dataDirectory }, stdio: 'inherit' });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error('New server setup failed. Saved data was retained.')));
  });
}
export async function freshInstall(plan, { operations = systemOperations(), buildHelper = buildKeychainHelper, vaultFactory = directory => new CredentialStore(directory), setup = setupCommand, log = console.log } = {}) {
  await mkdir(path.dirname(plan.target), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(plan.target), '.camera-hub-install-'));
  let releaseBackup;
  try {
    for (const entry of await applicationEntries(plan.source)) {
      if ((await lstat(path.join(plan.source, entry))).isSymbolicLink()) throw new Error('The release must not contain symbolic links.');
      await cp(path.join(plan.source, entry), path.join(staging, entry), { recursive: true });
    }
    await operations.prepare(staging, { environment: { RING_RECORDER_STATE_DIR: plan.dataDirectory } });
    await buildHelper(staging, plan.dataDirectory);
    const vault = vaultFactory(plan.dataDirectory);
    if (!await vault.keychain()) await vault.restoreOrCreate();
    if (await exists(plan.target)) {
      const backups = path.join(plan.dataDirectory, 'Backups'); await mkdir(backups, { recursive: true, mode: 0o700 });
      releaseBackup = await mkdtemp(path.join(backups, 'extracted-source-'));
      await rename(plan.target, path.join(releaseBackup, 'release'));
    }
    await rename(staging, plan.target);
    await setup(plan.target, plan.dataDirectory);
    await atomicJson(path.join(plan.dataDirectory, 'installation.json'), { application: 'home-camera-hub', directory: plan.target, layout: 2 });
    const configuration = JSON.parse(await readFile(path.join(plan.dataDirectory, 'config.json'), 'utf8'));
    const ring = await vault.read('ring');
    if (ring?.refreshToken && configuration.cameras?.some(camera => camera.enabled !== false)) {
      const previous = await operations.inspect(plan.target);
      await operations.start(plan.target, { ...previous, environment: { ...previous.environment, RING_RECORDER_STATE_DIR: plan.dataDirectory } });
      await operations.healthy(plan.toVersion);
      log(`Existing settings and Keychain connections restored. Running ${plan.toVersion} from ${plan.target}.`);
      return { target: plan.target, version: plan.toVersion, status: 'restored' };
    }
    log(`Server files installed at ${plan.target}\nSettings and data: ${plan.dataDirectory}\nCredentials: macOS login Keychain\nFor first setup, double-click Login.command in the installed folder. It will sign in, discover Ring cameras and start the server for you.`);
    return { target: plan.target, version: plan.toVersion, status: 'installed' };
  } catch (error) {
    if (releaseBackup && !await exists(plan.target)) await rename(path.join(releaseBackup, 'release'), plan.target);
    throw error;
  } finally { await rm(staging, { recursive: true, force: true }).catch(() => {}); }
}
export async function install({ source, target, from, home = os.homedir(), check = false, migrate = migrateInstallation, fresh = freshInstall, status = runningDashboard, log = console.log } = {}) {
  const plan = await planInstall({ source, target, from, home });
  log(`Home Camera Hub — install/update\nRelease source: ${plan.source}\nRelease version: ${plan.toVersion}\nExisting installation: ${plan.installed || 'not found'}\nApplication destination: ${plan.target}\nPersistent data: ${plan.dataDirectory}\nInstalled files version: ${plan.fromVersion || 'new installation'}`);
  const running = await status(); log(`Running dashboard at localhost:8770: ${running || 'not detected'}`);
  if (check) { log('Read-only check complete. No files, services or camera connections were changed.'); return plan; }
  if (plan.mode === 'installed') throw new Error('This is the installed copy. Extract the latest ZIP separately (for example in Downloads) and run its Install.command. The installer does not download new source code.');
  if (plan.mode === 'migrate') return migrate({ source: plan.source, installed: plan.installed, destination: plan.target, home, log });
  if (running) throw new Error('A dashboard is running but its folder was not found. Use Install.command --from PATH to select that existing installation. No second server was created.');
  return fresh(plan, { log });
}
export async function main(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (['--target', '--from'].includes(args[i])) { const key = args[i].slice(2); if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Missing value for --${key}.`); options[key] = args[++i]; }
    else if (args[i] === '--check') options.check = true;
    else throw new Error(`Unknown argument: ${args[i]}`);
  }
  return install(options);
}
if (process.argv[1] && path.resolve(process.argv[1]) === script) main().catch(error => { console.error(`Installation stopped: ${error.message}`); process.exitCode = 1; });
