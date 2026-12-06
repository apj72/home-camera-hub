import { access, chmod, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const scriptPath = fileURLToPath(import.meta.url);
export const releaseEntries = ['package.json', 'package-lock.json', 'README.md', 'SECURITY.md', 'config.example.json', '.gitignore', 'src', 'public', 'scripts', 'test', 'Install.command', 'Login.command', 'Start.command', 'Update.command', 'Restart.command', 'Stop.command', 'Check Installation.command'];
const managedEntries = [...releaseEntries, 'node_modules', 'runtime'];
export async function applicationEntries(source) { return [...releaseEntries, ...(await exists(path.join(source, 'runtime', 'manifest.json')) ? ['runtime', 'node_modules'] : [])]; }
const defaultState = home => path.join(home, 'Library', 'Application Support', 'Ring Local Recorder');
const defaultBackups = home => path.join(home, 'Library', 'Application Support', 'Home Camera Hub', 'Backups');
const exists = async file => { try { await access(file); return true; } catch { return false; } };
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
async function privateJson(file, value) { await mkdir(path.dirname(file), { recursive: true, mode: 0o700 }); await writeFile(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); }
const escapeXml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');

async function rejectLinks(root) {
  const info = await lstat(root);
  if (info.isSymbolicLink()) throw new Error('Application source and managed code must not contain symbolic links.');
  if (info.isDirectory()) for (const entry of await readdir(root)) await rejectLinks(path.join(root, entry));
}
async function digest(file) { try { return createHash('sha256').update(await readFile(file)).digest('hex'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
async function preserveSnapshot(target, stateDirectory) {
  const files = [path.join(target, 'config.json'), path.join(target, 'hub.config.json'), path.join(target, '.cache', 'hub-events.json'),
    path.join(stateDirectory, 'auth.json'), path.join(stateDirectory, 'hub-secrets.json')];
  const network = path.join(stateDirectory, 'network');
  if (await exists(network)) for (const item of await readdir(network)) files.push(path.join(network, item));
  const result = [];
  for (const file of files) { const info = await lstat(file).catch(() => null); if (!info || info.isFile() || info.isSymbolicLink()) result.push([file, await digest(file)]); }
  return result;
}
async function verifyPreserved(snapshot) { for (const [file, hash] of snapshot) if (await digest(file) !== hash) throw new Error('A preserved settings file changed during the update. Source rollback is required.'); }
export async function updateLock(target) {
  const lock = path.join(target, '.cache', 'updater.lock');
  await mkdir(path.dirname(lock), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); return () => unlink(lock).catch(() => {}); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(await readFile(lock, 'utf8'));
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('An invalid updater lock needs checking before retrying.');
      try { process.kill(pid, 0); } catch (failure) { if (failure.code === 'ESRCH') { await unlink(lock); continue; } throw failure; }
      throw new Error('Another update is already running.');
    }
  }
  throw new Error('Could not acquire updater lock.');
}

export async function planUpdate({ source = path.resolve(path.dirname(scriptPath), '..'), target, home = os.homedir() } = {}) {
  target ||= await exists(path.join(home, 'git-repos', 'home-camera-hub', 'package.json')) ? path.join(home, 'git-repos', 'home-camera-hub') : path.join(home, 'git-repos', 'ring-local-recorder');
  source = path.resolve(source); target = path.resolve(target);
  if (source === target || source.startsWith(target + path.sep) || target.startsWith(source + path.sep)) throw new Error('Extract the update separately from the installed application before running Update.command.');
  if (!await exists(path.join(target, 'package.json'))) throw new Error('Existing installation not found. Use --target PATH to select it; this updater does not create a fresh installation.');
  const current = await readJson(path.join(target, 'package.json')), incoming = await readJson(path.join(source, 'package.json'));
  if (!['ring-local-recorder', 'home-camera-hub'].includes(current.name) || incoming.name !== 'home-camera-hub') throw new Error('Source or destination is not a recognized camera hub installation.');
  const configuration = await exists(path.join(target, 'config.json')) ? path.join(target, 'config.json') : path.join(home, 'Library', 'Application Support', 'Home Camera Hub', 'config.json');
  if (!await exists(configuration)) throw new Error('The installed config.json is missing. Restore it before updating to preserve your camera connections.');
  await readJson(configuration);
  if (await exists(path.join(target, 'hub.config.json'))) await readJson(path.join(target, 'hub.config.json'));
  for (const entry of await applicationEntries(source)) {
    if (!await exists(path.join(source, entry))) throw new Error(`Incomplete update package: ${entry} is missing.`);
    await rejectLinks(path.join(source, entry));
  }
  for (const entry of managedEntries) if ((await lstat(path.join(target, entry)).catch(() => null))?.isSymbolicLink()) throw new Error(`Managed application entry ${entry} is a symbolic link. Update stopped before changing files.`);
  if ((await lstat(target)).isSymbolicLink()) throw new Error('The installation directory must not be a symbolic link.');
  return { source, target, home, fromVersion: current.version || 'unknown', toVersion: incoming.version || 'unknown', backupRoot: defaultBackups(home) };
}

function command(executable, args, { cwd, environment = process.env, timeout = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-200000); });
    // Never print subprocess stderr: dependency/provider messages can contain
    // private URLs or configuration. The command and exit code identify failure.
    child.stderr.on('data', () => {});
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${path.basename(executable)} timed out.`)); }, timeout);
    child.on('error', () => { clearTimeout(timer); reject(new Error(`Could not start ${path.basename(executable)}.`)); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(stdout) : reject(new Error(`${path.basename(executable)} failed (exit ${code}).`)); });
  });
}
export function serviceEnvironment(plist, variables) {
  const xml = Object.entries(variables).map(([key, value]) => `<key>${escapeXml(key)}</key><string>${escapeXml(value)}</string>`).join('');
  return plist.replace(/(<key>EnvironmentVariables<\/key><dict>)[\s\S]*?(<\/dict>)/, (_match, open, close) => open + xml + close);
}
export function isAdditionalHubService(value) {
  const directory = value?.WorkingDirectory, args = value?.ProgramArguments;
  return value?.Label === 'local.home-camera-hub' && typeof directory === 'string' && path.isAbsolute(directory) && Array.isArray(args) &&
    args[0] === '/usr/bin/caffeinate' && args.includes('/bin/bash') && args.includes(path.join(directory, 'scripts', 'run.sh')) && args.at(-1) === 'start';
}
async function bootstrap(file) {
  for (let attempt = 0; ; attempt++) {
    try { await command('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, file], { timeout: 15000 }); return; }
    catch (error) { if (attempt === 3) throw error; await delay(500 * (attempt + 1)); }
  }
}
async function serviceInfo(target) {
  const serviceModule = await import(`${pathToFileURL(path.join(target, 'src', 'service.js')).href}?update=${randomUUID()}`);
  const plistPath = serviceModule.servicePath;
  if (!plistPath || !plistPath.endsWith('.plist')) throw new Error('Cannot identify the installed login service. No update was performed.');
  const plist = await readFile(plistPath, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!plist) return { plistPath, label: path.basename(plistPath, '.plist'), plist: null, wasLoaded: false, environment: {} };
  const parsed = JSON.parse(await command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath]));
  if (path.resolve(parsed.WorkingDirectory || '') !== target) throw new Error('The registered login service belongs to a different installation. Select that installation before updating.');
  if (!/^[a-zA-Z0-9._-]+$/.test(parsed.Label || '')) throw new Error('The installed service label is invalid.');
  const wasLoaded = await command('/bin/launchctl', ['print', `gui/${process.getuid()}/${parsed.Label}`]).then(() => true, () => false);
  return { plistPath, label: parsed.Label, plist, wasLoaded, environment: parsed.EnvironmentVariables || {} };
}
export function systemOperations() {
  const node = process.execPath;
  const environment = extra => ({ ...process.env, ...extra, PATH: `${path.dirname(node)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${extra?.PATH || process.env.PATH || ''}` });
  return {
    async inspect(target, { allowOtherHub = false } = {}) {
      if (process.platform !== 'darwin') throw new Error('This updater supports macOS only.');
      const current = await serviceInfo(target);
      const genericPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'local.home-camera-hub.plist');
      if (genericPath !== current.plistPath && await exists(genericPath)) {
        const other = JSON.parse(await command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', genericPath]));
        if (path.resolve(other.WorkingDirectory || '') !== target) {
          if (!allowOtherHub) throw new Error('Another Home Camera Hub installation is registered. Stop that service before updating this installation.');
          if (!isAdditionalHubService(other)) throw new Error('The additional registered service is not a recognized camera hub.');
          current.additionalService = { plistPath: genericPath, label: other.Label, plist: await readFile(genericPath, 'utf8'), environment: other.EnvironmentVariables || {}, wasLoaded: await command('/bin/launchctl', ['print', `gui/${process.getuid()}/${other.Label}`]).then(() => true, () => false) };
        }
      }
      return current;
    },
    async prepare(staging, current) {
      if (await exists(path.join(staging, 'runtime', 'manifest.json'))) {
        const { validateBundle } = await import(pathToFileURL(path.join(staging, 'src', 'bundle.js')).href);
        await validateBundle(staging);
        const bundledNode = path.join(staging, 'runtime', 'bin', 'node');
        await command(bundledNode, ['--input-type=module', '-e', "await import('./src/hub/controller.js'); await import('./src/hub/server.js'); await import('ring-client-api');"], { cwd: staging });
        for (const tool of ['ffmpeg', 'ffprobe']) await command(path.join(staging, 'runtime', 'bin', tool), ['-version']);
        return;
      }
      const npm = path.join(path.dirname(node), 'npm');
      await access(npm, constants.X_OK);
      await command(npm, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: staging, environment: environment(current.environment), timeout: 600000 });
      await command(node, ['--input-type=module', '-e', "await import('./src/hub/controller.js'); await import('./src/hub/server.js'); await import('ring-client-api');"], { cwd: staging, environment: environment(current.environment) });
    },
    async stop(target) { await command(node, ['src/cli.js', 'service', 'uninstall'], { cwd: target, environment: environment() }); },
    async stopAdditional(service) {
      await command('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${service.label}`]).catch(() => {});
      await unlink(service.plistPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
    },
    async waitStopped(stateDirectory) {
      const lock = path.join(stateDirectory, 'recorder.lock');
      for (let attempt = 0; attempt < 80; attempt++) {
        if (!await exists(lock)) return;
        const pid = Number(await readFile(lock, 'utf8').catch(() => ''));
        if (!Number.isInteger(pid) || pid <= 0) throw new Error('The recorder lock is invalid. Check it before retrying.');
        try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') return; throw error; }
        await delay(250);
      }
      throw new Error('The recorder is still running. Stop any foreground recorder and retry.');
    },
    async start(target, previous) {
      const bundledBin = path.join(target, 'runtime', 'bin');
      const runtimeNode = await exists(path.join(bundledBin, 'node')) ? path.join(bundledBin, 'node') : node;
      const env = environment(previous.environment); env.PATH = `${bundledBin}:${env.PATH}`;
      await command(runtimeNode, ['src/cli.js', 'doctor'], { cwd: target, environment: env });
      let plist = await command(runtimeNode, ['src/cli.js', 'service', 'print'], { cwd: target, environment: env });
      const label = /<key>Label<\/key><string>([a-zA-Z0-9._-]+)<\/string>/.exec(plist)?.[1];
      if (!label) throw new Error('Could not generate the updated login service.');
      const variables = { ...previous.environment, PATH: env.PATH };
      plist = serviceEnvironment(plist, variables);
      const destination = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
      await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
      await mkdir(path.join(previous.environment?.RING_RECORDER_STATE_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Home Camera Hub'), 'logs'), { recursive: true, mode: 0o700 });
      await writeFile(destination, plist, { mode: 0o600 });
      await command('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${label}`]).catch(() => {});
      await bootstrap(destination);
    },
    async restoreService(previous) {
      for (const service of [previous, previous.additionalService].filter(Boolean)) {
        if (!service.plist) continue;
        await mkdir(path.dirname(service.plistPath), { recursive: true, mode: 0o700 });
        await writeFile(service.plistPath, service.plist, { mode: 0o600 });
        if (service.wasLoaded) {
          await command('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${service.label}`]).catch(() => {});
          await bootstrap(service.plistPath);
        }
      }
    },
    async healthy(version) {
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        try {
          const root = await fetch('http://127.0.0.1:8770', { signal: AbortSignal.timeout(3000) });
          const cookie = root.headers.get('set-cookie')?.split(';')[0];
          if (root.ok && cookie) {
            const response = await fetch('http://127.0.0.1:8770/api/state', { headers: { Cookie: cookie }, signal: AbortSignal.timeout(3000) });
            const state = await response.json();
            if (response.ok && state.name === 'Home Camera Hub' && state.version === version && state.recorderAttached) return;
          }
        } catch {}
        await delay(500);
      }
      throw new Error('The updated recorder did not become healthy. The previous application will be restored.');
    },
  };
}

async function backupPrivateFiles(backup, target, stateDirectory) {
  for (const [source, name] of [[path.join(target, 'config.json'), 'config.json'], [path.join(target, 'hub.config.json'), 'hub.config.json'], [path.join(target, '.cache', 'hub-events.json'), 'hub-events.json']]) {
    if (await exists(source)) { await mkdir(path.join(backup, 'settings'), { mode: 0o700, recursive: true }); await copyFile(source, path.join(backup, 'settings', name)); await chmod(path.join(backup, 'settings', name), 0o600); }
  }
  for (const name of ['auth.json', 'hub-secrets.json', 'network']) if (await exists(path.join(stateDirectory, name))) await cp(path.join(stateDirectory, name), path.join(backup, 'private-state', name), { recursive: true, preserveTimestamps: true });
}
function recoveryLauncher() {
  return '#!/bin/bash\nset -u\ncd "$(dirname "$0")"\nnode_bin=""\nfor candidate in "$PWD/recovery-node" /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node; do\n  if [ -x "$candidate" ]; then node_bin="$candidate"; break; fi\ndone\nif [ -z "$node_bin" ]; then echo "Recovery runtime is missing. Keep the complete backup folder together."; exit 1; fi\n"$node_bin" update.mjs --restore "$PWD"\nresult=$?\nif [ -t 0 ]; then read -r -p "Press Return to close."; fi\nexit "$result"\n';
}
async function restoreApplication(backup, manifest) {
  for (const entry of managedEntries) {
    const destination = path.join(manifest.target, entry);
    await rm(destination, { recursive: true, force: true });
    if (manifest.previousEntries.includes(entry)) await cp(path.join(backup, 'application', entry), destination, { recursive: true, preserveTimestamps: true });
  }
}
export async function restoreBackup(backup, { operations = systemOperations(), log = console.log } = {}) {
  backup = path.resolve(backup);
  const manifest = await readJson(path.join(backup, 'update-info.json'));
  if (manifest.application !== 'home-camera-hub-updater' || !path.isAbsolute(manifest.target) || !Array.isArray(manifest.previousEntries) || manifest.previousEntries.some(entry => !managedEntries.includes(entry))) throw new Error('Not a valid camera hub update backup.');
  for (const entry of manifest.previousEntries) if (!await exists(path.join(backup, 'application', entry))) throw new Error('Backup is incomplete. The installed application was not changed.');
  const release = await updateLock(manifest.target);
  try {
    await operations.stop(manifest.target).catch(() => {});
    await restoreApplication(backup, manifest);
    await operations.restoreService(manifest.previousService);
    manifest.status = 'restored'; await privateJson(path.join(backup, 'update-info.json'), manifest);
    log('Previous application restored. Current settings, credentials, history and recordings were kept.');
    return { target: manifest.target, backup, status: 'restored' };
  } finally { await release(); }
}
export async function runUpdate({ source, target, home = os.homedir(), backupRoot, operations = systemOperations(), log = console.log } = {}) {
  const plan = await planUpdate({ source, target, home });
  const previousService = await operations.inspect(plan.target);
  const stateDirectory = previousService.environment?.RING_RECORDER_STATE_DIR || process.env.RING_RECORDER_STATE_DIR || defaultState(previousService.environment?.HOME || home);
  const release = await updateLock(plan.target);
  let staging, backup, manifest, stopped = false, replacing = false, starting = false;
  try {
    log(`Updating ${plan.fromVersion} to ${plan.toVersion}\nRelease source: ${plan.source}\nInstallation destination: ${plan.target}`);
    staging = await mkdtemp(path.join(path.dirname(plan.target), '.camera-hub-update-'));
    for (const entry of await applicationEntries(plan.source)) await cp(path.join(plan.source, entry), path.join(staging, entry), { recursive: true });
    log('Preparing dependencies before stopping the current recorder…');
    await operations.prepare(staging, previousService);
    backupRoot ||= plan.backupRoot;
    await mkdir(backupRoot, { recursive: true, mode: 0o700 });
    backup = await mkdtemp(path.join(backupRoot, `${new Date().toISOString().replace(/[:.]/g, '-')}-`));
    const previousEntries = [];
    for (const entry of managedEntries) if (await exists(path.join(plan.target, entry))) { await cp(path.join(plan.target, entry), path.join(backup, 'application', entry), { recursive: true, preserveTimestamps: true }); previousEntries.push(entry); }
    manifest = { application: 'home-camera-hub-updater', target: plan.target, previousEntries, previousService, fromVersion: plan.fromVersion, toVersion: plan.toVersion, status: 'prepared', createdAt: new Date().toISOString() };
    await privateJson(path.join(backup, 'update-info.json'), manifest);
    await copyFile(scriptPath, path.join(backup, 'update.mjs'));
    if (await exists(path.join(staging, 'runtime', 'bin', 'node'))) await copyFile(path.join(staging, 'runtime', 'bin', 'node'), path.join(backup, 'recovery-node'));
    await writeFile(path.join(backup, 'Restore.command'), recoveryLauncher(), { mode: 0o700 });
    log('Stopping the previous login service…');
    stopped = true;
    await operations.stop(plan.target);
    await operations.waitStopped(stateDirectory);
    const snapshot = await preserveSnapshot(plan.target, stateDirectory);
    await backupPrivateFiles(backup, plan.target, stateDirectory);
    manifest.status = 'installing'; await privateJson(path.join(backup, 'update-info.json'), manifest);
    replacing = true;
    for (const entry of managedEntries) {
      await rm(path.join(plan.target, entry), { recursive: true, force: true });
      if (await exists(path.join(staging, entry))) await rename(path.join(staging, entry), path.join(plan.target, entry));
    }
    await verifyPreserved(snapshot);
    log('Starting the updated recorder using your existing connections…');
    starting = true;
    await operations.start(plan.target, previousService);
    await operations.healthy(plan.toVersion);
    manifest.status = 'updated'; await privateJson(path.join(backup, 'update-info.json'), manifest);
    log(`Update complete. Open http://localhost:8770/#timeline\nPrivate backup: ${backup}\nSettings, provider sign-ins, LAN code/certificate, events and recordings were preserved.`);
    return { target: plan.target, backup, status: 'updated', version: plan.toVersion };
  } catch (error) {
    if (stopped && manifest) {
      try {
        if (starting) await operations.stop(plan.target);
        if (replacing) await restoreApplication(backup, manifest);
        await operations.restoreService(previousService);
        manifest.status = 'rolled-back'; await privateJson(path.join(backup, 'update-info.json'), manifest);
        log(`Update failed; the previous application was restored. Private backup: ${backup}`);
      } catch { log(`Automatic recovery needs attention. Use Restore.command in the private backup: ${backup}`); }
    }
    throw error;
  } finally { if (staging) await rm(staging, { recursive: true, force: true }); await release(); }
}

export async function main(args = process.argv.slice(2)) {
  const values = {};
  for (let index = 0; index < args.length; index++) {
    if (['--target', '--restore'].includes(args[index])) { if (!args[index + 1]) throw new Error(`Missing value for ${args[index]}`); values[args[index].slice(2)] = args[++index]; }
    else if (args[index] === '--check') values.check = true;
    else throw new Error(`Unknown argument: ${args[index]}`);
  }
  if (values.restore) return restoreBackup(values.restore);
  if (values.check) { const plan = await planUpdate({ target: values.target }); console.log(`Ready to update ${plan.target}\nVersion: ${plan.fromVersion} → ${plan.toVersion}\nBackups: ${plan.backupRoot}\nNo files or services were changed.`); return plan; }
  const major = Number(process.versions.node.split('.')[0]), minor = Number(process.versions.node.split('.')[1]);
  if (major !== 24 && !(major === 22 && minor >= 19)) throw new Error('Use Homebrew Node 24 or Node 22.19+ to run this updater.');
  return runUpdate({ target: values.target });
}
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) main().catch(error => { console.error(`Update stopped: ${error.message}`); process.exitCode = 1; });
