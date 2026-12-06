import path from 'node:path';
import { statfs } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { HubStore } from './store.js';
import { MediaLibrary } from './media.js';
import { NestProvider } from './nest.js';
import { NestBackend } from './nest-recording.js';
import { RtspBackend, HlsSessions, testRtsp, validateTapo } from './rtsp.js';
import { TapoOnvif } from './onvif.js';
import { Recorder } from '../recorder.js';
import { stateDirectory } from '../config.js';
import { listenForEvents } from '../ring.js';
import { NeighbourCache, deviceNetwork } from './device-network.js';
import { buildHistory, queryHistory } from './history.js';
import { CameraStills } from './stills.js';
import { CameraAi } from './ai.js';

export class HubController {
  constructor(config, runtime = null, options = {}) {
    this.config = config;
    this.runtime = runtime;
    this.store = new HubStore(config, options);
    this.library = new MediaLibrary(config.outputDirectory, path.join(options.directory || stateDirectory, '.cache', 'thumbnails'), config.ffmpegPath);
    this.hls = new HlsSessions(path.join(options.directory || stateDirectory, '.cache', 'streams'), config.ffmpegPath);
    this.onvif = new TapoOnvif();
    this.live = new Map();
    this.extraRing = new Map();
    this.startedAt = new Date().toISOString();
    this.nest = new NestProvider(this.store, { onEvent: (event, messageId) => this.nestEvent(event, messageId) });
    this.nestRecorder = new Recorder(config, new NestBackend(this.nest));
    this.tapoRecorder = new Recorder(config, new RtspBackend(id => this.store.secrets.tapo?.[id]));
    this.deviceChecks = new Map();
    this.neighbours = new NeighbourCache();
    this.stills = new CameraStills(path.join(options.directory || stateDirectory, '.cache', 'stills'), config);
    this.stillQueue = new Set(); this.stillWorker = null; this.initialStills = new Set(); this.closed = false;
    this.autoStills = options.autoStills !== false;
    this.ai = new CameraAi(path.join(options.directory || stateDirectory, 'ai'), {
      sources: () => this.aiSources(), resolve: job => this.aiSource(job), ffmpeg: config.ffmpegPath,
      busy: () => Boolean(this.runtime?.recorder.active.size || this.nestRecorder.active.size || this.tapoRecorder.active.size || this.live.size),
      ...options.aiOptions,
    });
  }
  async start() {
    await this.store.load();
    await this.library.scan(true);
    await this.stills.load();
    await this.ai.start();
    if (this.runtime) {
      for (const camera of this.store.config.cameras) if (camera.provider === 'ring' && camera.enabled) this.attachRing(camera);
      if (this.nest.connected) {
        void this.nest.discover().then(() => { this.nest.startEvents(); this.seedStills(); }).catch(() => { this.nest.lastError = 'Nest authorization needs checking.'; });
      }
      this.seedStills();
      for (const camera of this.store.config.cameras.filter(camera => camera.provider === 'tapo' && camera.enabled && this.store.secrets.tapo?.[camera.id])) {
        void this.startTapoEvents(camera).catch(() => {});
      }
    }
  }
  attachRing(camera) {
    if (!this.runtime || !camera.providerId || this.extraRing.has(camera.id) || this.config.cameras.some(item => item.id === camera.providerId && item.enabled)) return;
    const device = this.runtime.cameras.find(item => String(item.id) === camera.providerId);
    if (!device) return;
    const subscription = listenForEvents(device, (reason, eventId) => { void (async () => {
      const current = this.store.camera(camera.id);
      if (!current.enabled) return;
      await this.observeRing(camera.providerId, reason, null, eventId);
      const result = await this.runtime.recorder.trigger({ id: current.providerId, name: current.name, enabled: true, triggers: ['motion', 'ding'] }, reason, eventId);
      await this.observeRing(camera.providerId, reason, result, eventId);
    })().catch(() => {}); });
    this.extraRing.set(camera.id, subscription);
  }
  async observeRing(providerId, reason, result, sourceId) {
    const camera = this.store.config.cameras.find(camera => camera.provider === 'ring' && camera.providerId === String(providerId));
    if (!camera) return;
    if (!result) {
      if (sourceId && this.store.events.some(event => event.cameraId === camera.id && event.sourceId === sourceId && event.type === reason)) return;
      await this.store.event(camera.id, reason, sourceId ? { sourceId } : {});
    }
    else if (result.status === 'failed') await this.store.event(camera.id, 'error', { message: 'Recording failed. Check camera connectivity.' });
    else if (result.status === 'complete') await this.recordingFinished();
  }
  async startTapoEvents(camera) {
    try {
      const result = await this.onvif.connect(camera.id, this.store.secrets.tapo[camera.id], async type => {
        if (!this.store.camera(camera.id).enabled) return;
        const sourceId = randomUUID();
        await this.store.event(camera.id, type, { sourceId });
        const result = await this.tapoRecorder.trigger({ ...this.store.camera(camera.id), triggers: ['motion'] }, 'motion', sourceId);
        if (result.status === 'failed') await this.store.event(camera.id, 'error', { message: 'Recording failed. Check camera connectivity.' });
        if (result.status === 'complete') await this.recordingFinished();
      });
      this.deviceChecks.set(camera.id, { online: true, checkedAt: new Date().toISOString(), ...result });
      return result;
    } catch (error) {
      const previous = this.deviceChecks.get(camera.id) || {};
      this.deviceChecks.set(camera.id, { ...previous, error: error.message });
      throw error;
    }
  }
  async connectTapo(id, input) {
    const camera = this.store.camera(id);
    if (camera.provider !== 'tapo') throw new Error('This is not a Tapo camera.');
    const old = this.store.secrets.tapo?.[id] || {};
    const credentials = validateTapo({ ...input, password: input.password || old.password });
    const streams = await testRtsp(credentials, this.config.ffprobePath);
    this.store.secrets.tapo ||= {};
    this.store.secrets.tapo[id] = credentials;
    await this.store.persist('secrets');
    await this.store.updateCamera(id, { name: input.name || camera.name, location: input.location || camera.location, enabled: true, providerId: credentials.host });
    this.deviceChecks.set(id, { online: true, streams, checkedAt: new Date().toISOString() });
    if (this.runtime) await this.startTapoEvents(camera).catch(() => {});
    this.seedStills();
    return { connected: true, streams, onvif: Boolean(this.onvif.connections.get(id)), error: this.deviceChecks.get(id)?.error || null };
  }
  async nestEvent(event, messageId) {
    const camera = this.store.config.cameras.find(camera => camera.provider === 'nest' && camera.providerId === event.resourceUpdate?.name);
    if (!camera || !camera.enabled) return;
    if (this.store.events.some(item => item.sourceId === messageId)) return;
    if (event.timestamp && Date.now() - Date.parse(event.timestamp) > 60000) return;
    const names = Object.keys(event.resourceUpdate?.events || {});
    const type = names.some(name => name.includes('CameraPerson')) ? 'person' : names.some(name => name.includes('CameraMotion')) ? 'motion' : null;
    if (!type) return;
    await this.store.event(camera.id, type, { sourceId: messageId });
    void this.nestRecorder.trigger({ ...camera, triggers: ['motion'] }, 'motion', messageId).then(async result => {
      if (result.status === 'failed') await this.store.event(camera.id, 'error', { message: 'Recording failed. Check camera connectivity.' });
      if (result.status === 'complete') await this.recordingFinished();
    }).catch(() => {});
  }
  async updateCamera(id, input) {
    const current = this.store.camera(id);
    if (input.providerId && this.store.config.cameras.some(camera => camera.id !== id && camera.provider === current.provider && camera.providerId === input.providerId)) throw new Error('That device is already assigned to another camera.');
    if (input.providerId && current.provider === 'ring' && !this.runtime?.cameras.some(item => String(item.id) === input.providerId)) throw new Error('Choose a Ring camera discovered by this recorder.');
    if (input.providerId && current.provider === 'nest' && !this.nest.devices.some(item => item.name === input.providerId)) throw new Error('Choose a Nest camera discovered after authorization.');
    const camera = await this.store.updateCamera(id, input);
    if (camera.provider === 'ring') this.attachRing(camera);
    this.seedStills();
    return camera;
  }
  canCaptureStill(camera) {
    if (!this.runtime || !camera.enabled || !camera.providerId) return false;
    if (camera.provider === 'ring') return this.runtime.cameras.some(device => String(device.id) === camera.providerId && !device.isOffline);
    if (camera.provider === 'nest') return this.nest.connected && this.nest.devices.some(device => device.name === camera.providerId && device.traits?.['sdm.devices.traits.Connectivity']?.status !== 'OFFLINE');
    return Boolean(this.store.secrets.tapo?.[camera.id]);
  }
  seedStills() {
    if (!this.autoStills || this.closed) return;
    const cameras = this.store.config.cameras.filter(camera => {
      const key = `${camera.id}:${camera.providerId}`;
      if (!this.canCaptureStill(camera) || this.stills.current(camera) || this.initialStills.has(key)) return false;
      this.initialStills.add(key); return true;
    });
    this.queueStills(cameras);
  }
  queueStills(cameras = this.store.config.cameras.filter(camera => this.canCaptureStill(camera))) {
    if (this.closed) return { queued: 0 };
    for (const camera of cameras) this.stillQueue.add(camera.id);
    if (!this.stillWorker && this.stillQueue.size) this.stillWorker = (async () => {
      while (!this.closed && this.stillQueue.size) {
        const id = this.stillQueue.values().next().value; this.stillQueue.delete(id);
        try { await this.refreshStill(id); } catch {}
      }
    })().finally(() => { this.stillWorker = null; });
    return { queued: cameras.length };
  }
  async refreshStill(id) {
    const camera = this.store.camera(id);
    if (!this.canCaptureStill(camera)) throw new Error('Connect and enable this camera before refreshing its still.');
    if ([...this.live.values()].some(session => session.cameraId === id)) throw new Error('Close this camera’s live view before refreshing its still.');
    const recorder = camera.provider === 'ring' ? this.runtime.recorder : camera.provider === 'nest' ? this.nestRecorder : this.tapoRecorder;
    const recordingCamera = { ...camera, id: this.recordingCameraId(camera) };
    await this.stills.refresh(camera, (file, signal) => recorder.withCamera(recordingCamera.id, reservation =>
      recorder.backend.record(recordingCamera, file, { ...this.config, durationSeconds: 2 }, AbortSignal.any([signal, reservation]))));
    void this.ai.tick();
    return this.stills.status(camera);
  }
  async recordingFinished() { await this.library.scan(true); void this.ai.tick(); }
  async aiSources() {
    const result = [];
    for (const item of await this.library.scan()) {
      const camera = this.store.config.cameras.find(camera => this.recordingCameraId(camera) === item.cameraId);
      if (camera) result.push({ kind: 'recording', sourceId: item.id, cameraId: camera.id, binding: `${camera.provider}:${camera.providerId || camera.id}`, at: item.at });
    }
    for (const camera of this.store.config.cameras) {
      const still = this.stills.current(camera);
      if (still) result.push({ kind: 'still', sourceId: still.revision, cameraId: camera.id, binding: `${camera.provider}:${camera.providerId || camera.id}`, at: still.at });
    }
    return result;
  }
  async aiSource(job) {
    const camera = this.store.config.cameras.find(camera => camera.id === job.cameraId);
    if (!camera || `${camera.provider}:${camera.providerId || camera.id}` !== job.binding) return null;
    if (job.kind === 'still') {
      const still = this.stills.current(camera);
      if (still?.revision !== job.sourceId) return null;
      return { kind: 'still', camera, file: this.stills.file(camera, job.sourceId) };
    }
    try {
      const item = await this.library.get(job.sourceId);
      if (item.cameraId !== this.recordingCameraId(camera)) return null;
      return { kind: 'recording', camera, file: item.file, duration: item.duration };
    } catch (error) { if (error.status === 404 || error.code === 'ENOENT') return null; throw error; }
  }
  recordingCameraId(camera) { return camera.provider === 'ring' ? camera.providerId : camera.id; }
  async historyItems() {
    return buildHistory({ cameras: this.store.config.cameras, recordings: await this.library.scan(), events: this.store.events })
      .map(item => ({ ...item, ai: item.recording ? this.ai.forRecording(item.recording.id) : null }));
  }
  async history(query) { return queryHistory(await this.historyItems(), query); }
  async historyItem(id) {
    const item = (await this.historyItems()).find(item => item.id === id);
    if (!item) throw Object.assign(new Error('History event is no longer available.'), { status: 404 });
    return item;
  }
  info() { return { name: 'Home Camera Hub', version: '0.10.0', startedAt: this.startedAt, recorderAttached: Boolean(this.runtime) }; }
  async state() {
    const recordings = (await this.library.scan()).sort((a, b) => b.at.localeCompare(a.at));
    const neighbours = this.runtime ? await this.neighbours.read() : [];
    const activeRing = this.runtime?.recorder.active;
    const cameras = this.store.config.cameras.map(camera => {
      const device = camera.provider === 'ring' ? this.runtime?.cameras.find(item => String(item.id) === camera.providerId) : null;
      const latest = recordings.find(item => item.cameraId === this.recordingCameraId(camera));
      const check = this.deviceChecks.get(camera.id);
      const nestDevice = this.nest.devices.find(item => item.name === camera.providerId);
      const configured = camera.provider === 'ring' ? Boolean(camera.providerId) : camera.provider === 'nest' ? Boolean(this.nest.connected && camera.providerId) : Boolean(this.store.secrets.tapo?.[camera.id]);
      const recording = !this.stills.pending.has(camera.id) && (camera.provider === 'ring' ? Boolean(activeRing?.has(camera.providerId)) : (camera.provider === 'nest' ? this.nestRecorder : this.tapoRecorder).active.has(camera.id));
      const online = device ? !device.isOffline : camera.provider === 'nest' && nestDevice ? nestDevice.traits?.['sdm.devices.traits.Connectivity']?.status !== 'OFFLINE' : check?.online ?? null;
      const lastEvent = this.store.events.find(event => event.cameraId === camera.id);
      const still = { ...this.stills.status(camera), queued: this.stillQueue.has(camera.id) };
      return { ...camera, configured, online, recording, battery: device?.batteryLevel ?? null,
        still, ai: this.ai.forCamera(camera), canRefreshStill: this.canCaptureStill(camera) && !recording && !still.refreshing && !still.queued && ![...this.live.values()].some(session => session.cameraId === camera.id),
        network: deviceNetwork(camera, device, check, this.store.secrets.tapo?.[camera.id], neighbours),
        status: !configured ? 'setup' : !camera.enabled ? 'paused' : still.refreshing ? 'capturing' : recording ? 'recording' : online === false ? 'offline' : online === true ? 'ready' : 'unverified',
        lastEvent: lastEvent?.at || latest?.at || null,
        latest: latest ? this.library.publicItem(latest) : null,
        canLive: Boolean(this.runtime && configured && camera.enabled && !recording && !still.refreshing),
        canRecord: Boolean(this.runtime && configured && camera.enabled && !recording && !still.refreshing),
        ptz: camera.provider === 'tapo' && Boolean(this.onvif.connections.get(camera.id)),
        error: check?.error || (camera.provider === 'nest' ? this.nest.lastError : null),
        host: camera.provider === 'tapo' ? this.store.secrets.tapo?.[camera.id]?.host || '' : '',
      };
    });
    const fs = await statfs(this.config.outputDirectory);
    const today = new Date().toLocaleDateString('en-GB');
    return { ...this.info(),
      cameras, recordings: recordings.slice(0, 500).map(item => this.library.publicItem(item)), events: this.store.events.slice(0, 100),
      storage: { bytes: recordings.reduce((sum, item) => sum + item.bytes, 0), freeBytes: fs.bavail * fs.bsize, retentionDays: this.config.retentionDays, path: this.config.outputDirectory },
      summary: { cameras: cameras.length, configured: cameras.filter(camera => camera.configured).length,
        today: recordings.filter(item => new Date(item.at).toLocaleDateString('en-GB') === today).length, clips: recordings.length,
        history: buildHistory({ cameras: this.store.config.cameras, recordings, events: this.store.events }).length },
      nest: this.nest.publicStatus(), ringDevices: this.runtime?.cameras.map(item => ({ id: String(item.id), name: item.name, model: item.model })) || [],
      ai: this.ai.status(),
    };
  }
  async record(id) {
    const camera = this.store.camera(id);
    if (!camera.enabled) throw new Error('Enable and connect this camera first.');
    if (camera.provider !== 'tapo' && !camera.providerId) throw new Error('Assign a connected device to this camera first.');
    if (!this.runtime) throw new Error('This is a library preview. Start the main recorder service to use camera controls.');
    if (this.stills.pending.has(id)) throw new Error('Wait for the still capture to finish.');
    if ([...this.live.values()].some(session => session.cameraId === id)) throw new Error('Close this camera’s live view before starting a local recording.');
    let result;
    if (camera.provider === 'ring') result = await this.runtime.recorder.trigger({ id: camera.providerId, name: camera.name, enabled: true, triggers: ['motion', 'ding'] }, 'manual');
    else result = await (camera.provider === 'nest' ? this.nestRecorder : this.tapoRecorder).trigger({ ...camera, triggers: ['motion'] }, 'manual');
    if (result.status !== 'complete') {
      if (result.status === 'failed') await this.store.event(camera.id, 'error', { message: 'Recording failed. Check camera connectivity.' });
      throw new Error(result.error || 'This camera is already recording.');
    }
    await this.recordingFinished();
    return { status: result.status, duration: result.durationSeconds };
  }
  async startLive(id, offerSdp) {
    const camera = this.store.camera(id);
    if (!this.runtime || !camera.enabled) throw new Error('Start the recorder and connect this camera before opening Live View.');
    if (this.stills.pending.has(id)) throw new Error('Wait for the still capture to finish.');
    if (this.live.size >= 3 || [...this.live.values()].some(session => session.cameraId === id)) throw new Error('Close an existing live view before opening another.');
    const key = randomBytes(18).toString('hex');
    // Reserve synchronously to prevent two simultaneous requests for one camera.
    const session = { cameraId: id, close: async () => {}, timer: null };
    this.live.set(key, session);
    try {
      let response;
      if (camera.provider === 'tapo') {
        const credentials = this.store.secrets.tapo?.[id];
        if (!credentials) throw new Error('Connect the Tapo camera first.');
        response = await this.hls.start(credentials);
        const hlsId = response.id;
        session.close = () => this.hls.stop(hlsId);
        response = { ...response, mode: 'hls' };
      } else {
        if (typeof offerSdp !== 'string' || offerSdp.length > 100000 || !offerSdp.includes('m=video')) throw new Error('Invalid browser video offer.');
        if (camera.provider === 'ring') {
          if (this.runtime.recorder.active.has(camera.providerId)) throw new Error('Wait for the current recording to finish.');
          const device = this.runtime.cameras.find(item => String(item.id) === camera.providerId);
          if (!device) throw new Error('Ring camera not found. Configure it in Ring and restart the recorder.');
          const live = device.createSimpleWebRtcSession();
          session.close = () => live.end().catch(() => {});
          response = { mode: 'webrtc', answerSdp: await live.start(offerSdp) };
        } else {
          const device = this.nest.devices.find(device => device.name === camera.providerId);
          const protocols = device?.traits?.['sdm.devices.traits.CameraLiveStream']?.supportedProtocols || [];
          if (protocols.includes('RTSP') && !protocols.includes('WEB_RTC')) {
            const result = await this.nest.execute(camera.providerId, 'GenerateRtspStream', {});
            session.close = () => this.nest.execute(camera.providerId, 'StopRtspStream', { streamExtensionToken: result.streamExtensionToken }).catch(() => {});
            const streamed = await this.hls.startUrl(result.streamUrls.rtspUrl);
            session.close = async () => { await this.hls.stop(streamed.id); await this.nest.execute(camera.providerId, 'StopRtspStream', { streamExtensionToken: result.streamExtensionToken }).catch(() => {}); };
            response = { ...streamed, mode: 'hls' };
          } else {
            const result = await this.nest.startStream(camera.providerId, offerSdp);
            session.close = () => this.nest.stopStream(camera.providerId, result.mediaSessionId).catch(() => {});
            response = { mode: 'webrtc', answerSdp: result.answerSdp };
          }
        }
      }
      session.timer = setTimeout(() => { void this.stopLive(key); }, 120000);
      return { ...response, id: key, expiresIn: 120 };
    } catch (error) { await this.stopLive(key); throw error; }
  }
  async stopLive(id) {
    const session = this.live.get(id);
    if (!session) return;
    this.live.delete(id); clearTimeout(session.timer); await session.close();
  }
  async close() {
    this.closed = true; this.stillQueue.clear();
    await this.ai.close();
    await this.stills.close(); await this.stillWorker;
    await Promise.all([...this.live.keys()].map(id => this.stopLive(id)));
    this.extraRing.forEach(subscription => subscription.unsubscribe());
    await this.nest.close();
    await this.onvif.close();
    await this.hls.close();
    await Promise.all([this.nestRecorder.stop(), this.tapoRecorder.stop()]);
    await this.store.pending;
  }
}
