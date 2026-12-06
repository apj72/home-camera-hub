#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { initializeConfig, loadConfig, configPath, stateDirectory, projectDirectory, credentialStore, writePrivateJson, validateConfig } from './config.js';
import { acquireLock, ensureStorage } from './storage.js';
import { run } from './process.js';
import { Recorder } from './recorder.js';
import { DemoBackend } from './demo.js';
import { service } from './service.js';

process.umask(0o077);
const help = `Ring Local Recorder

npm run setup                       Create config.json and check this Mac
npm run login                       Private Ring sign-in in your own Terminal
npm run cameras                     List cameras and battery levels
npm run cameras -- --save            Add discovered doorbells to config.json
npm run record -- --camera ID        Save one test clip (configured cameras only)
npm start                           Listen for motion and doorbell events
npm run demo                        Save synthetic clips, without Ring login
npm run dashboard                   Preview the camera dashboard and recording library
npm run doctor                      Check dependencies, config, login, disk space
npm run service -- print             Preview automatic-start configuration
npm run service -- install           Install and start the login service
npm run service -- status            Inspect the background service
npm run service -- uninstall         Stop and remove the login service
npm run package                     Create a clean transfer ZIP without login/video

Always-on recording needs a logged-in, awake Mac and internet access.
Battery cameras record only after the alert reaches this Mac; no pre-event video.
`;

function log(message) { console.log(`${new Date().toISOString()} ${message}`); }

async function doctor({ requireLogin = false } = {}) {
  const config = await loadConfig();
  for (const executable of [config.ffmpegPath, config.ffprobePath]) {
    const firstLine = (await run(executable, ['-version'])).split('\n')[0];
    console.log(`OK ${firstLine}`);
  }
  console.log(`OK Node ${process.versions.node} (${process.arch})`);
  const free = await ensureStorage(config.outputDirectory, config.minimumFreeGB);
  console.log(`OK ${(free / 1024 ** 3).toFixed(1)} GB free; clips go to ${config.outputDirectory}`);
  let authenticated = false;
  const auth = await credentialStore.read('ring'); authenticated = Boolean(auth?.refreshToken && auth?.systemId);
  console.log(`${authenticated ? 'OK Saved login exists (not yet verified with Ring)' : 'NEEDS SIGN-IN: double-click Login.command'}`);
  if (requireLogin && !authenticated) throw new Error('Sign in before starting the recorder.');
  const enabled = config.cameras.filter(camera => camera.enabled);
  console.log(`${enabled.length ? 'OK' : 'NEEDS CAMERA SETUP:'} ${enabled.length} camera(s) enabled${enabled.length ? '' : '; Login.command will discover your cameras'}`);
  if (requireLogin && !enabled.length) throw new Error('No cameras enabled in config.json.');
  return config;
}

async function withRing(config, callback) {
  const { connect } = await import('./ring.js');
  const connection = await connect(config);
  try { return await callback(connection); }
  finally { await connection.close(); }
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    camera: { type: 'string' }, save: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' },
  } });
  const command = positionals[0] ?? 'help';
  if (command === 'help' || values.help) { console.log(help); return; }
  if (command === 'setup') {
    if (process.platform === 'darwin' && !await credentialStore.keychain()) {
      const { buildKeychainHelper } = await import('../scripts/keychain-helper.mjs');
      await buildKeychainHelper(projectDirectory, stateDirectory);
      await credentialStore.restoreOrCreate();
    }
    const created = await initializeConfig();
    console.log(`${created ? 'Created' : 'Keeping existing'} ${configPath}`);
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    // Use explicit executable paths so login services do not depend on shell setup.
    for (const key of ['ffmpegPath', 'ffprobePath']) {
      if (!config[key] || config[key] === key.slice(0, -4)) {
        try { config[key] = (await run('/usr/bin/which', [key.slice(0, -4)])).trim(); } catch {}
      }
    }
    await writePrivateJson(configPath, config);
    await doctor();
    console.log((await credentialStore.read('ring'))?.refreshToken ? 'Existing Ring connection retained. Camera settings are kept in the private Application Support folder.' : 'Next: double-click Login.command to sign in, discover cameras and start the server.');
    return;
  }
  if (command === 'doctor') { await doctor(); return; }
  if (command === 'dashboard') {
    const { startHub } = await import('./hub/server.js');
    const dashboard = await startHub(await loadConfig(), null);
    const stop = new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
    try { await stop; } finally { await dashboard.close(); }
    return;
  }
  if (command === 'demo') {
    const config = validateConfig({ outputDirectory: './recordings/demo', durationSeconds: 5, cooldownSeconds: 0, minimumFreeGB: 0 });
    const recorder = new Recorder(config, new DemoBackend(), { log });
    const results = await Promise.all([
      recorder.trigger({ id: '1', name: 'Demo Front Door', enabled: true, triggers: ['motion'] }, 'motion', 'demo-front'),
      recorder.trigger({ id: '2', name: 'Demo Back Door', enabled: true, triggers: ['ding'] }, 'ding', 'demo-back'),
    ]);
    if (results.some(result => result.status !== 'complete')) throw new Error('Demo recording failed. See messages above.');
    console.log('Demo passed: two playable synthetic video/audio clips saved. This does not test Ring connectivity.');
    return;
  }
  if (command === 'service') {
    if (positionals[1] === 'install') await doctor({ requireLogin: true });
    await service(positionals[1] ?? 'status'); return;
  }
  if (!['login', 'cameras', 'record', 'start'].includes(command)) throw new Error(`Unknown command: ${command}\n${help}`);
  const release = await acquireLock(path.join(stateDirectory, 'recorder.lock'));
  try {
    if (command === 'login') { const { login } = await import('./ring.js'); await login(); return; }
    const config = command === 'start' || command === 'record' ? await doctor({ requireLogin: true }) : await loadConfig();
    await withRing(config, async ({ cameras }) => {
      if (command === 'cameras') {
        console.table(cameras.map(camera => ({ id: String(camera.id), name: camera.name, model: camera.model, battery: camera.batteryLevel === null ? '—' : `${camera.batteryLevel}%`, offline: camera.isOffline })));
        if (values.save) {
          const raw = JSON.parse(await readFile(configPath, 'utf8'));
          const existing = new Map(raw.cameras.map(camera => [String(camera.id), camera]));
          raw.cameras = cameras.map(camera => existing.get(String(camera.id)) ?? { id: String(camera.id), name: camera.name, enabled: Boolean(camera.isDoorbot), triggers: ['motion', 'ding'] });
          validateConfig(raw);
          await writePrivateJson(configPath, raw);
          console.log('Saved cameras to config.json. Newly discovered doorbells are enabled; other cameras are disabled.');
        }
        return;
      }
      const { RingBackend, listenForEvents } = await import('./ring.js');
      const selected = config.cameras.filter(camera => camera.enabled);
      const available = new Map(cameras.map(camera => [String(camera.id), camera]));
      for (const camera of selected) if (!available.has(camera.id)) throw new Error(`Configured camera ${camera.name} is missing from this Ring account. Run npm run cameras to check.`);
      const recorder = new Recorder(config, new RingBackend(cameras), { log });
      if (command === 'record') {
        const camera = selected.find(camera => camera.id === values.camera || camera.name === values.camera);
        if (!camera) throw new Error('Specify an enabled camera id: npm run record -- --camera ID');
        const stop = () => { void recorder.stop(); };
        process.once('SIGINT', stop); process.once('SIGTERM', stop);
        try {
          const result = await recorder.trigger(camera, 'manual');
          if (result.status !== 'complete') throw new Error('Test recording failed. See the recording message above.');
        } finally { await recorder.stop(); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
        return;
      }
      await recorder.prune();
      let dashboard;
      try {
        const { startHub } = await import('./hub/server.js');
        dashboard = await startHub(config, { cameras, recorder });
      } catch (error) { log(`Dashboard could not start: ${error.message}. Camera recording will continue.`); }
      const subscriptions = selected.map(configured => listenForEvents(available.get(configured.id), (reason, eventId) => {
        const hubCamera = dashboard?.hub.store.config.cameras.find(camera => camera.provider === 'ring' && camera.providerId === configured.id);
        if (hubCamera && !hubCamera.enabled) { log(`Ignored ${reason} from paused camera ${configured.name}.`); return; }
        log(`Received ${reason} from ${configured.name}.`);
        void dashboard?.hub.observeRing(configured.id, reason, null, eventId).catch(() => {});
        void recorder.trigger(configured, reason, eventId).then(result => {
          if (['busy', 'cooldown', 'duplicate'].includes(result.status)) log(`${configured.name}: ${reason} skipped (${result.status}).`);
          void dashboard?.hub.observeRing(configured.id, reason, result, eventId).catch(() => {});
        }).catch(error => log(`Event failed: ${error.message}`));
      }));
      let pruning = false;
      const cleanup = setInterval(async () => {
        if (pruning) return;
        pruning = true;
        try { await recorder.prune(); await dashboard?.hub.library.scan(true); } catch (error) { log(`Retention cleanup failed: ${error.message}`); }
        finally { pruning = false; }
      }, 3600000);
      log(`Listening for ${selected.map(camera => camera.name).join(', ')}. Press Ctrl+C to stop.`);
      log('Keep this Mac awake, or install the background service after testing.');
      let stop;
      const stopped = new Promise(resolve => { stop = resolve; });
      process.once('SIGINT', stop); process.once('SIGTERM', stop);
      try { await stopped; }
      finally {
        clearInterval(cleanup);
        subscriptions.forEach(subscription => subscription.unsubscribe());
        await dashboard?.close();
        await recorder.stop();
        process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
        log('Recorder stopped.');
      }
    });
  } finally { await release(); }
}

main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; }).finally(() => {
  // Ring's networking helpers can retain sockets after disconnect. All owned
  // streams/token writes have been awaited before exiting this command.
  process.exit(process.exitCode ?? 0);
});
