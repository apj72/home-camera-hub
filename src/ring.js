import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { RingApi, PushNotificationAction } from 'ring-client-api';
import { RingRestClient } from 'ring-client-api/rest-client';
import { requestInput, requestHiddenInput } from './prompt.js';
import { authPath, writePrivateJson } from './config.js';
import { waitForPlayable } from './recorder.js';

export async function login() {
  if (!process.stdin.isTTY) throw new Error('Run npm run login in your own Terminal to enter your Ring password privately.');
  const email = (await requestInput('Ring email: ')).trim();
  const password = await requestHiddenInput('Ring password (hidden): ');
  const systemId = randomUUID();
  const client = new RingRestClient({ email, password, systemId, controlCenterDisplayName: 'Ring Local Recorder' });
  try {
    let auth;
    try { auth = await client.getCurrentAuth(); }
    catch {
      if (!client.promptFor2fa) throw new Error('Ring login failed. Check your email/password and try again.');
      console.log(client.promptFor2fa);
      for (let attempt = 0; attempt < 3; attempt++) {
        const code = (await requestHiddenInput('Ring verification code (hidden): ')).trim();
        try { auth = await client.getAuth(code); break; }
        catch { console.log('Verification failed. Try a new code.'); }
      }
    }
    if (!auth?.refresh_token) throw new Error('Ring verification did not complete. Run npm run login again.');
    await writePrivateJson(authPath, { refreshToken: auth.refresh_token, systemId });
    console.log('Signed in. The token is saved privately outside the project; your password is not saved.');
  } finally { client.clearTimeouts(); }
}

export async function connect(config) {
  let auth;
  try { auth = JSON.parse(await readFile(authPath, 'utf8')); }
  catch { throw new Error('No usable Ring login. Run npm run login in your Terminal first.'); }
  if (!auth.refreshToken || !auth.systemId) throw new Error('Invalid saved login. Run npm run login again.');
  const api = new RingApi({
    refreshToken: auth.refreshToken, systemId: auth.systemId,
    controlCenterDisplayName: 'Ring Local Recorder',
    ffmpegPath: config.ffmpegPath, avoidSnapshotBatteryDrain: true,
    cameraStatusPollingSeconds: 60,
  });
  let pendingSave = Promise.resolve();
  let saveFailure;
  const subscription = api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
    // Serialize token rotation; never print credentials or complete API errors.
    auth.refreshToken = newRefreshToken;
    const snapshot = { refreshToken: newRefreshToken, systemId: auth.systemId };
    pendingSave = pendingSave.then(() => writePrivateJson(authPath, snapshot)).catch(() => {
      saveFailure = new Error('Cannot save the renewed Ring login. Check the private state directory permissions.');
      console.error(saveFailure.message);
    });
  });
  const close = async () => { subscription.unsubscribe(); api.disconnect(); await pendingSave; };
  try {
    const cameras = await api.getCameras();
    await pendingSave;
    if (saveFailure) throw saveFailure;
    return { api, cameras, close };
  } catch (error) { await close(); throw error; }
}

export function listenForEvents(camera, callback) {
  return camera.onNewNotification.subscribe(notification => {
    const category = notification.android_config?.category;
    const reason = category === PushNotificationAction.Motion ? 'motion' : category === PushNotificationAction.Ding ? 'ding' : null;
    if (reason) callback(reason, notification.data?.event?.ding?.id);
  });
}

export class RingBackend {
  source = 'ring-live-view';
  constructor(cameras, { inspect = waitForPlayable } = {}) {
    this.cameras = new Map(cameras.map(camera => [String(camera.id), camera]));
    this.inspect = inspect;
  }

  async record(cameraConfig, file, config, signal) {
    const camera = this.cameras.get(cameraConfig.id);
    if (!camera) throw new Error('Camera was not found on the signed-in Ring account.');
    if (camera.isOffline) throw new Error('Doorbell is offline in Ring.');
    let session;
    let startupTimer, hardTimer;
    let cancelled = false;
    let endedSubscription;
    const stop = () => { cancelled = true; session?.stop(); };
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    const onAbort = () => { stop(); rejectAbort(new Error('Recording stopped.')); };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      if (signal.aborted) throw new Error('Recording stopped.');
      const startup = (async () => {
        const live = await camera.startLiveCall();
        session = live;
        if (cancelled) { live.stop(); throw new Error('Recording startup was cancelled.'); }
        await live.startTranscoding({
          input: ['-fflags', '+genpts'],
          video: ['-vcodec', 'copy'],
          audio: ['-acodec', 'aac'],
          output: ['-y', '-t', String(config.durationSeconds), '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', file],
        });
        return live;
      })();
      await Promise.race([
        startup,
        new Promise((_, reject) => { startupTimer = setTimeout(() => { stop(); reject(new Error('Live View did not start within the startup timeout.')); }, config.startupTimeoutSeconds * 1000); }),
        aborted,
      ]);
      clearTimeout(startupTimer);
      if (signal.aborted) throw new Error('Recording stopped.');
      await Promise.race([new Promise((resolve, reject) => {
        hardTimer = setTimeout(() => { stop(); reject(new Error('Recording exceeded its time limit.')); }, (config.durationSeconds + 15) * 1000);
        endedSubscription = session.onCallEnded.subscribe({ next: resolve, error: reject });
      }), aborted]);
      if (signal.aborted) throw new Error('Recording stopped.');
      await this.inspect(file, config.ffprobePath);
    } finally {
      cancelled = true;
      clearTimeout(startupTimer);
      clearTimeout(hardTimer);
      endedSubscription?.unsubscribe();
      signal.removeEventListener('abort', onAbort);
      session?.stop();
    }
  }
}
