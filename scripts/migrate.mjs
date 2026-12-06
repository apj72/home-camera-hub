import path from 'node:path';
import os from 'node:os';
import { access, readFile, writeFile, mkdir, mkdtemp, cp, rename, readdir, rm, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { applicationEntries, systemOperations, planUpdate, updateLock } from './update.mjs';
import { buildKeychainHelper } from './keychain-helper.mjs';
import { CredentialStore, atomicJson } from '../src/credentials.js';

const exists = async file => { try { await access(file); return true; } catch { return false; } };
const json = async file => { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw new Error(`Cannot read ${path.basename(file)}. Existing data was retained.`); } };
const inside = (parent, child) => child === parent || child.startsWith(parent + path.sep);
const defaults = home => path.join(home, 'Library', 'Application Support', 'Home Camera Hub');
async function copyIf(source, target) { if (source !== target && await exists(source)) await cp(source, target, { recursive: true, preserveTimestamps: true }); }
async function writeRecovery(backup, source) {
  for (const file of ['scripts/migrate.mjs', 'scripts/update.mjs', 'scripts/keychain-helper.mjs', 'src/credentials.js', 'src/bundle.js']) {
    const destination = path.join(backup, 'recovery', file); await mkdir(path.dirname(destination), { recursive: true }); await cp(path.join(source, file), destination);
  }
  await atomicJson(path.join(backup, 'recovery', 'package.json'), { name: 'home-camera-hub-recovery', private: true, type: 'module' });
  await copyIf(path.join(source, 'runtime', 'bin', 'node'), path.join(backup, 'recovery-node'));
  await writeFile(path.join(backup, 'Restore Migration.command'), '#!/bin/bash\nset -u\ncd "$(dirname "$0")"\nfor task_node in "$PWD/recovery-node" /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node; do\n  if [ -x "$task_node" ]; then "$task_node" recovery/scripts/migrate.mjs --restore "$PWD"; task_result=$?; if [ -t 0 ]; then read -r -p "Press Return to close."; fi; exit "$task_result"; fi\ndone\necho "Recovery runtime is missing. Keep the complete backup folder together."\nexit 1\n', { mode: 0o700 });
}

export async function restoreMigration(backup, { operations = systemOperations(), vaultFactory = directory => new CredentialStore(directory), log = console.log } = {}) {
  backup = path.resolve(backup);
  const record = await json(path.join(backup, 'migration-info.json'));
  if (!record || record.application !== 'home-camera-hub-migration' || !['installed', 'destination', 'dataDirectory', 'oldState'].every(key => path.isAbsolute(record[key] || '')) || record.installed === record.dataDirectory)
    throw new Error('Invalid migration backup.');
  if (record.status === 'restored') { log('This migration backup has already been restored. No changes were made.'); return { status: 'restored', target: record.installed }; }
  if (record.started) { await operations.stop(record.destination).catch(() => {}); await operations.waitStopped(record.dataDirectory); }
  // Read current tokens before restoring any legacy service. Credentials may
  // have rotated during a startup that later failed its health check.
  let latest;
  if (record.started && record.keychainActivated) {
    const vault = vaultFactory(record.dataDirectory);
    latest = { ring: await vault.read('ring'), hub: await vault.read('hub') };
  }
  if (record.newInstalled && await exists(record.destination)) {
    const failed = path.join(backup, `new-application-${Date.now()}`);
    await rename(record.destination, failed); record.newInstalled = false;
  }
  if (record.oldArchived && await exists(path.join(backup, 'original-installation'))) {
    if (await exists(record.installed)) throw new Error('The original installation path is occupied. No files were overwritten.');
    await rename(path.join(backup, 'original-installation'), record.installed); record.oldArchived = false;
  }
  if (record.releaseArchived && await exists(path.join(backup, 'extracted-release')) && !await exists(record.destination))
    await rename(path.join(backup, 'extracted-release'), record.destination);
  if (record.mediaMoved && await exists(record.mediaDestination)) {
    if (await exists(record.mediaSource)) throw new Error('The old recording folder is occupied. Recordings were retained in Application Support.');
    await mkdir(path.dirname(record.mediaSource), { recursive: true });
    await rename(record.mediaDestination, record.mediaSource); record.mediaMoved = false;
  }
  if (record.oldStateArchived && await exists(path.join(backup, 'legacy-private-state'))) {
    if (await exists(record.oldState)) throw new Error('The original private state folder is occupied.');
    await rename(path.join(backup, 'legacy-private-state'), record.oldState); record.oldStateArchived = false;
  }
  if (latest) {
    if (record.oldKeychain) {
      const oldVault = vaultFactory(record.oldState);
      if (latest.ring) await oldVault.write('ring', latest.ring);
      if (latest.hub) await oldVault.write('hub', latest.hub);
    } else {
      if (latest.ring) await atomicJson(path.join(record.oldState, 'auth.json'), latest.ring);
      if (latest.hub) await atomicJson(path.join(record.oldState, 'hub-secrets.json'), latest.hub);
    }
    const currentConfig = await json(path.join(record.dataDirectory, 'config.json'));
    if (currentConfig) {
      if (record.mediaSource) currentConfig.outputDirectory = record.mediaSource;
      if (record.oldExecutables) Object.assign(currentConfig, record.oldExecutables);
      await atomicJson(record.rootConfig ? path.join(record.installed, 'config.json') : path.join(record.dataDirectory, 'config.json'), currentConfig);
    }
    await copyIf(path.join(record.dataDirectory, 'hub.config.json'), path.join(record.installed, 'hub.config.json'));
    await copyIf(path.join(record.dataDirectory, '.cache'), path.join(record.installed, '.cache'));
    await copyIf(path.join(record.dataDirectory, 'network'), path.join(record.oldState, 'network'));
  }
  if (record.newInstalled === false || record.status === 'complete') {
    const marker = path.join(record.dataDirectory, 'installation.json');
    if (record.previousInstallation) await atomicJson(marker, record.previousInstallation);
    else await rm(marker, { force: true });
  }
  if (record.stopped) await operations.restoreService(record.previousService);
  record.status = 'restored'; await atomicJson(path.join(backup, 'migration-info.json'), record);
  log('Original installation and service restored. Current connection tokens and recordings were retained.');
  return { status: 'restored', target: record.installed };
}

export async function migrateInstallation({ source, installed, destination, home = os.homedir(), operations = systemOperations(), buildHelper = buildKeychainHelper, vaultFactory = directory => new CredentialStore(directory), log = console.log } = {}) {
  source = path.resolve(source); installed = path.resolve(installed); destination = path.resolve(destination);
  const plan = await planUpdate({ source, target: installed, home });
  if (destination !== installed && await exists(destination)) {
    const current = await json(path.join(destination, 'package.json'));
    if (!current || !['home-camera-hub', 'ring-local-recorder'].includes(current.name)) throw new Error('The destination contains unrelated files. No folders were merged or overwritten.');
  }
  if ((await lstat(installed)).isSymbolicLink() || inside(installed, destination) && installed !== destination || inside(installed, source)) throw new Error('Extract the release separately and use separate installation/data folders.');
  const previous = await operations.inspect(installed, { allowOtherHub: true });
  const dataDirectory = defaults(home);
  const rootConfig = await exists(path.join(installed, 'config.json'));
  const oldState = previous.environment?.RING_RECORDER_STATE_DIR || (rootConfig ? path.join(previous.environment?.HOME || home, 'Library', 'Application Support', 'Ring Local Recorder') : dataDirectory);
  if (!path.isAbsolute(oldState) || [home, path.parse(home).root, installed].includes(oldState) || oldState !== dataDirectory && (inside(oldState, dataDirectory) || inside(dataDirectory, oldState))) throw new Error('The original private-state path needs manual review. No files were changed.');
  await mkdir(path.dirname(destination), { recursive: true });
  const unlock = await updateLock(installed);
  const staging = await mkdtemp(path.join(path.dirname(destination), '.camera-hub-migrate-'));
  let backup, record;
  try {
    log(`Migrating ${plan.fromVersion} → ${plan.toVersion}\nExisting installation: ${installed}\nNew application folder: ${destination}\nPersistent data: ${dataDirectory}\nCredentials: macOS login Keychain`);
    for (const entry of await applicationEntries(source)) await cp(path.join(source, entry), path.join(staging, entry), { recursive: true });
    await operations.prepare(staging, previous);
    log('Preparing the private Keychain helper before stopping the recorder…');
    await buildHelper(staging, dataDirectory);
    const backupRoot = path.join(dataDirectory, 'Backups'); await mkdir(backupRoot, { recursive: true, mode: 0o700 });
    backup = await mkdtemp(path.join(backupRoot, 'migration-'));
    await writeRecovery(backup, staging);
    record = { application: 'home-camera-hub-migration', installed, destination, dataDirectory, oldState, rootConfig, previousService: previous, previousInstallation: await json(path.join(dataDirectory, 'installation.json')), status: 'prepared', stopped: false, started: false, newInstalled: false };
    await atomicJson(path.join(backup, 'migration-info.json'), record);
    record.stopped = true;
    await atomicJson(path.join(backup, 'migration-info.json'), record);
    if (previous.additionalService) {
      if (!operations.stopAdditional) throw new Error('An additional camera service needs checking before migration.');
      await operations.stopAdditional(previous.additionalService);
    }
    await operations.stop(installed); await operations.waitStopped(oldState);
    const additionalState = previous.additionalService?.environment?.RING_RECORDER_STATE_DIR;
    if (additionalState && additionalState !== oldState) await operations.waitStopped(additionalState);
    const raw = await json(path.join(installed, 'config.json')) || await json(path.join(dataDirectory, 'config.json'));
    if (!raw?.outputDirectory || !Array.isArray(raw.cameras)) throw new Error('The existing configuration is incomplete.');
    await atomicJson(path.join(backup, 'original-config.json'), raw);
    record.oldExecutables = { ffmpegPath: raw.ffmpegPath || 'ffmpeg', ffprobePath: raw.ffprobePath || 'ffprobe' };
    if (await exists(path.join(staging, 'runtime', 'manifest.json'))) {
      raw.ffmpegPath = path.join(destination, 'runtime', 'bin', 'ffmpeg');
      raw.ffprobePath = path.join(destination, 'runtime', 'bin', 'ffprobe');
    }
    const hubConfig = await json(path.join(installed, 'hub.config.json')) || await json(path.join(dataDirectory, 'hub.config.json'));
    const oldVault = vaultFactory(oldState), vault = vaultFactory(dataDirectory);
    record.oldKeychain = await oldVault.keychain();
    const saved = await vault.nativeSnapshot();
    const connections = { ring: await oldVault.read('ring') || saved?.ring || null, hub: await oldVault.read('hub') || saved?.hub || { nest: {}, tapo: {} } };
    log('Saving and verifying the existing connections in Keychain. Approve macOS access if asked.');
    await vault.activate(connections); record.keychainActivated = true;
    await atomicJson(path.join(backup, 'migration-info.json'), record);
    const media = path.resolve(rootConfig ? installed : dataDirectory, raw.outputDirectory);
    if (inside(installed, media)) {
      if (media === installed) throw new Error('Recordings cannot use the application folder itself.');
      record.mediaSource = media; record.mediaDestination = path.join(dataDirectory, 'recordings');
      if (await exists(record.mediaDestination)) throw new Error('The new recording folder already exists. Existing recordings were not merged or overwritten.');
      if (await exists(media)) { record.mediaMoved = true; await atomicJson(path.join(backup, 'migration-info.json'), record); await rename(media, record.mediaDestination); }
      raw.outputDirectory = record.mediaDestination;
    } else raw.outputDirectory = media;
    await atomicJson(path.join(dataDirectory, 'config.json'), raw);
    if (hubConfig) await atomicJson(path.join(dataDirectory, 'hub.config.json'), hubConfig);
    await copyIf(path.join(installed, '.cache'), path.join(dataDirectory, '.cache'));
    await rm(path.join(dataDirectory, '.cache', 'updater.lock'), { force: true });
    await copyIf(path.join(installed, 'logs'), path.join(dataDirectory, 'logs'));
    await copyIf(path.join(oldState, 'network'), path.join(dataDirectory, 'network'));
    if (destination === installed) { record.oldArchived = true; await atomicJson(path.join(backup, 'migration-info.json'), record); await rename(installed, path.join(backup, 'original-installation')); }
    else if (await exists(destination)) { record.releaseArchived = true; await atomicJson(path.join(backup, 'migration-info.json'), record); await rename(destination, path.join(backup, 'extracted-release')); }
    await rename(staging, destination); record.newInstalled = true;
    await atomicJson(path.join(backup, 'migration-info.json'), record);
    await atomicJson(path.join(dataDirectory, 'installation.json'), { application: 'home-camera-hub', directory: destination, layout: 2 });
    const current = { ...previous, environment: { ...previous.environment, RING_RECORDER_STATE_DIR: dataDirectory } };
    record.started = true;
    await atomicJson(path.join(backup, 'migration-info.json'), record);
    await operations.start(destination, current); await operations.healthy(plan.toVersion);
    if (!record.oldArchived) { record.oldArchived = true; await atomicJson(path.join(backup, 'migration-info.json'), record); await rename(installed, path.join(backup, 'original-installation')); }
    if (oldState !== dataDirectory && !inside(installed, oldState) && await exists(oldState)) {
      const files = await readdir(oldState);
      if (!inside(oldState, raw.outputDirectory) && files.every(name => ['auth.json', 'hub-secrets.json', 'network'].includes(name))) {
        record.oldStateArchived = true; await atomicJson(path.join(backup, 'migration-info.json'), record);
        await rename(oldState, path.join(backup, 'legacy-private-state'));
      } else {
        for (const name of ['auth.json', 'hub-secrets.json', 'network']) await copyIf(path.join(oldState, name), path.join(backup, 'legacy-private-state', name));
        for (const name of ['auth.json', 'hub-secrets.json']) await rm(path.join(oldState, name), { force: true });
      }
    }
    // Active connections now live in Keychain. Preserve any legacy file copies
    // inside the private migration backup, rather than leaving active duplicates.
    for (const name of ['auth.json', 'hub-secrets.json']) if (await exists(path.join(dataDirectory, name))) await rename(path.join(dataDirectory, name), path.join(backup, `legacy-${name}`));
    await atomicJson(path.join(dataDirectory, 'installation.json'), { application: 'home-camera-hub', directory: destination, layout: 2 });
    record.status = 'complete'; await atomicJson(path.join(backup, 'migration-info.json'), record);
    log(`Migration complete — verified running ${plan.toVersion}\nApplication: ${destination}\nData: ${dataDirectory}\nConnections: login Keychain → Home Camera Hub connections\nPrivate recovery backup: ${backup}\nOpen http://localhost:8770. Camera reconnection is not required.`);
    return { status: 'migrated', target: destination, version: plan.toVersion, backup };
  } catch (error) {
    if (record?.stopped) {
      try { await atomicJson(path.join(backup, 'migration-info.json'), record); await restoreMigration(backup, { operations, vaultFactory, log }); }
      catch { throw new Error(`Migration stopped and automatic recovery needs attention. Unlock the login Keychain and run Restore Migration.command in ${backup}.`); }
    }
    throw error;
  } finally { await rm(staging, { recursive: true, force: true }).catch(() => {}); await unlock(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--restore' && process.argv[3]) restoreMigration(process.argv[3]).catch(error => { console.error(error.message); process.exitCode = 1; });
  else { console.error('Use Install.command to migrate, or --restore BACKUP to recover.'); process.exitCode = 1; }
}
