import path from 'node:path';
import { readFile, mkdtemp, rm, chmod, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { writePrivateJson } from '../config.js';
import { run } from '../process.js';
import { AiRuntime, AI_RUNTIME, privateAiDirectory } from './ai-runtime.js';

const objectTypes = ['person', 'vehicle', 'animal', 'parcel', 'bicycle', 'door'];
const sceneTypes = ['camera', 'synthetic', 'unusable'];
export const AI_SCHEMA = {
  type: 'object',
  properties: {
    scene: { type: 'string', enum: sceneTypes },
    summary: { type: 'string' },
    detections: { type: 'array', items: {
      type: 'object',
      properties: { label: { type: 'string' }, evidence: { type: 'string' } },
      required: ['label', 'evidence'],
      additionalProperties: false,
    } },
    conditions: { type: 'array', items: { type: 'string' } },
    uncertainty: { type: 'string' },
    uncertainObjects: { type: 'array', items: { type: 'string' } },
  },
  required: ['scene', 'summary', 'detections', 'conditions', 'uncertainty', 'uncertainObjects'],
  additionalProperties: false,
};
const binding = camera => `${camera.provider}:${camera.providerId || camera.id}`;
const keyFor = source => createHash('sha256').update(`${source.kind}:${source.sourceId}:${source.cameraId}:${source.binding}`).digest('hex').slice(0, 24);
export function validateAnalysis(input) {
  if (!input || !sceneTypes.includes(input.scene) || typeof input.summary !== 'string' || !input.summary.trim() || input.summary.length > 1200 ||
    !Array.isArray(input.detections) || input.detections.length > 12 || input.detections.some(item => typeof item?.label !== 'string' || typeof item.evidence !== 'string' || item.evidence.length > 600) ||
    !Array.isArray(input.conditions) || input.conditions.length > 8 || input.conditions.some(item => typeof item !== 'string' || item.length > 200) || typeof input.uncertainty !== 'string' || input.uncertainty.length > 600) throw new Error('The model returned an invalid analysis.');
  if (!Array.isArray(input.uncertainObjects) || input.uncertainObjects.length > 8 || input.uncertainObjects.some(item => typeof item !== 'string' || item.length > 160)) throw new Error('The model returned an invalid analysis.');
  if (input.scene !== 'camera' || /\b(?:test pattern|color bars|colour bars|calibration chart)\b/i.test(input.summary)) {
    return { summary: input.scene === 'unusable' ? 'The sampled images were too unclear to assess.' : 'The sampled images appear to show a test pattern or synthetic scene.',
      objects: [], conditions: [], uncertainty: 'No object tags were assigned.', uncertainObjects: [] };
  }
  const detections = input.detections
    .filter(item => item.evidence.trim().length >= 12 && !/\b(?:unclear|uncertain|possibly|maybe|no evidence|not visible)\b/i.test(item.evidence))
    .map(item => item.label.trim().toLowerCase());
  return { summary: input.summary.trim(), objects: [...new Set(detections.filter(label => objectTypes.includes(label)))],
    conditions: input.conditions.map(item => item.trim()).filter(Boolean), uncertainty: input.uncertainty.trim(), uncertainObjects: input.uncertainObjects.map(item => item.trim()).filter(Boolean) };
}
export class CameraAi {
  constructor(directory, { sources, resolve, busy = () => false, ffmpeg = 'ffmpeg', now = Date.now, runtime = null, extract = null, interval = 10000 } = {}) {
    this.directory = directory; this.file = path.join(directory, 'state.json'); this.sources = sources; this.resolve = resolve; this.busy = busy;
    this.ffmpeg = ffmpeg; this.now = now; this.interval = interval; this.extract = extract || ((source, signal) => this.frames(source, signal));
    this.data = { schema: 1, enabled: false, enabledAt: null, jobs: [] }; this.progress = { stage: 'Not enabled', completed: 0, total: 0 };
    this.runtime = runtime || new AiRuntime(directory, { progress: progress => { this.progress = progress; } });
    this.pending = Promise.resolve(); this.management = Promise.resolve();
    this.worker = null; this.settingUp = null; this.nextSetup = 0; this.abort = null; this.closed = false; this.lastError = null;
  }
  async start() {
    try { await privateAiDirectory(this.directory); }
    catch { this.lastError = 'The AI storage folder could not be opened.'; return; }
    this.timer = setInterval(() => { void this.tick(); }, this.interval); this.timer.unref();
    try { this.data = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') { this.lastError = 'AI settings could not be read. Camera recording is unaffected.'; return; } }
    if (this.data?.schema !== 1 || typeof this.data.enabled !== 'boolean' || !Array.isArray(this.data.jobs) || this.data.jobs.length > 2000 || this.data.jobs.some(job => typeof job?.sourceAt !== 'string')) {
      this.data = { schema: 1, enabled: false, enabledAt: null, jobs: [] }; this.lastError = 'AI settings need repair. Camera recording is unaffected.'; return;
    }
    for (const job of this.data.jobs) if (job.status === 'analysing') job.status = 'queued';
    void this.tick();
  }
  save() {
    const snapshot = structuredClone(this.data);
    const operation = this.pending.then(() => writePrivateJson(this.file, snapshot));
    this.pending = operation.catch(() => {}); return operation;
  }
  manage(action) {
    const operation = this.management.then(() => this[action]());
    this.management = operation.catch(() => {});
    return operation;
  }
  async enable() {
    if (this.closed) throw new Error('The hub is stopping.');
    await privateAiDirectory(this.directory);
    if (!this.timer) {
      this.timer = setInterval(() => { void this.tick(); }, this.interval);
      this.timer.unref();
    }
    if (!this.data.enabled) { this.data.enabled = true; this.data.enabledAt ||= new Date(this.now()).toISOString(); }
    this.lastError = null; this.nextSetup = 0; await this.save(); void this.tick(); return this.status();
  }
  async disable() {
    this.data.enabled = false;
    this.abort?.abort();
    await this.runtime.stop();
    await this.settingUp;
    await this.worker;
    await this.save();
    this.progress = { stage: 'Paused', completed: 0, total: 0 }; return this.status();
  }
  setup() {
    if (this.settingUp || this.now() < this.nextSetup || !this.data.enabled || this.closed) return;
    this.settingUp = this.runtime.prepare().then(() => { this.lastError = null; }).catch(async error => {
      if (this.data.enabled && !this.closed) {
        this.lastError = error.name === 'TypeError' ? 'Could not reach the AI download or local service. Setup will retry.' : error.message;
        this.nextSetup = this.now() + 60000;
      }
      await this.runtime.stop();
    }).finally(() => { this.settingUp = null; });
  }
  tick() {
    if (this.closed || (!this.data.enabled && !this.data.jobs.length) || this.worker) return this.worker || Promise.resolve();
    this.worker = this.work().catch(() => { this.lastError = 'Automatic analysis could not finish. It will retry; camera recording continues.'; }).finally(() => { this.worker = null; });
    return this.worker;
  }
  async work() {
    const available = (await this.sources()).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 1500);
    if (this.closed) return;
    const existing = new Set(this.data.jobs.map(job => job.id)); let changed = false;
    const sourceIds = new Set(available.map(source => keyFor(source)));
    // Descriptions are camera data: remove them when their source is removed or
    // the camera is reassigned, and never keep a hidden AI copy of the image.
    const retained = this.data.jobs.filter(job => sourceIds.has(job.id));
    if (retained.length !== this.data.jobs.length) { this.data.jobs = retained; changed = true; }
    if (!this.data.enabled) { if (changed) await this.save(); return; }
    let queued = this.data.jobs.filter(job => ['queued', 'analysing'].includes(job.status)).length;
    for (const source of available) {
      if (source.kind === 'recording' && Date.parse(source.at) < Date.parse(this.data.enabledAt)) continue;
      const id = keyFor(source); if (existing.has(id)) continue;
      if (queued >= 100) break;
      this.data.jobs.push({ id, kind: source.kind, sourceId: source.sourceId, cameraId: source.cameraId, binding: source.binding, sourceAt: source.at,
        recordingId: source.kind === 'recording' ? source.sourceId : null, status: 'queued', attempts: 0, retryAt: 0, result: null });
      queued++; changed = true;
    }
    if (this.data.jobs.length > 1500) { this.data.jobs.sort((a, b) => b.sourceAt.localeCompare(a.sourceAt)); this.data.jobs = this.data.jobs.slice(0, 1500); changed = true; }
    if (changed) await this.save();
    if (this.closed || !this.data.enabled) return;
    if (!this.runtime.ready) { this.setup(); return; }
    if (this.busy()) return;
    const job = this.data.jobs.filter(job => job.status === 'queued' && job.retryAt <= this.now()).sort((a, b) => a.sourceAt.localeCompare(b.sourceAt))[0];
    if (!job) return;
    job.status = 'analysing'; job.attempts++; this.abort = new AbortController(); const abort = this.abort;
    await this.save();
    const priority = setInterval(() => { if (this.busy() || this.closed || !this.data.enabled) abort.abort(); }, 500); priority.unref();
    try {
      const source = await this.resolve(job);
      if (!source || binding(source.camera) !== job.binding) throw Object.assign(new Error('Source removed'), { gone: true });
      const frames = await this.extract(source, abort.signal);
      if (abort.signal.aborted) throw new Error('Analysis paused.');
      const answer = validateAnalysis(await this.runtime.generate(frames.images, AI_SCHEMA, AbortSignal.any([abort.signal, AbortSignal.timeout(180000)])));
      if (abort.signal.aborted || !this.data.enabled || this.closed) throw new Error('Analysis paused.');
      const current = await this.resolve(job);
      if (!current || binding(current.camera) !== job.binding) throw Object.assign(new Error('Source removed'), { gone: true });
      Object.assign(job, { status: 'complete', analysedAt: new Date(this.now()).toISOString(), model: AI_RUNTIME.model, modelDigest: AI_RUNTIME.modelDigest, promptVersion: 2, frameOffsets: frames.offsets, result: answer, error: null });
      this.lastError = null;
    } catch (error) {
      if (error.gone) this.data.jobs = this.data.jobs.filter(item => item.id !== job.id);
      else if (abort.signal.aborted) { job.status = 'queued'; job.attempts--; }
      else { job.status = job.attempts >= 3 ? 'failed' : 'queued'; job.retryAt = this.now() + 30000 * job.attempts; job.error = 'Could not analyse this image. Automatic retries are limited to three attempts.'; }
    } finally { clearInterval(priority); this.abort = null; await this.save(); }
  }
  async frames(source, signal) {
    const temporary = await mkdtemp(path.join(this.directory, '.frames-'));
    try {
      const duration = Number(source.duration);
      const offsets = source.kind === 'recording' && duration >= 1 ? [Math.min(.5, duration / 4), duration / 2, duration * .8] : [0];
      const images = [];
      for (const [index, offset] of offsets.entries()) {
        if (signal.aborted) throw new Error('Analysis paused.');
        const file = path.join(temporary, `${index}.jpg`);
        await run(this.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...(source.kind === 'recording' ? ['-ss', String(offset)] : []), '-i', source.file, '-map', '0:v:0', '-vf', 'scale=trunc(min(768\\,iw)/2)*2:-2', '-frames:v', '1', '-q:v', '4', file], { timeoutMs: 15000, signal });
        await chmod(file, 0o600); const image = await readFile(file);
        if (image.length > 2 * 1024 ** 2 || image[0] !== 255 || image[1] !== 216) throw new Error('Invalid analysis frame.');
        images.push(image);
      }
      return { images, offsets };
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
  publicJob(job) {
    if (!job) return null;
    return { id: job.id, cameraId: job.cameraId, kind: job.kind, recordingId: job.recordingId, sourceAt: job.sourceAt, status: job.status,
      analysedAt: job.analysedAt || null, result: job.result, model: job.model || AI_RUNTIME.model, frameOffsets: job.frameOffsets || [], error: job.error || null,
      ...(job.recordingId ? { eventUrl: `#timeline?event=clip-${job.recordingId}` } : {}) };
  }
  forRecording(id) { return this.publicJob(this.data.jobs.find(job => job.recordingId === id)); }
  forCamera(camera) { return this.publicJob(this.data.jobs.filter(job => job.cameraId === camera.id && job.binding === binding(camera) && job.status === 'complete').sort((a, b) => b.sourceAt.localeCompare(a.sourceAt))[0]); }
  status() {
    const count = status => this.data.jobs.filter(job => job.status === status).length;
    return { enabled: this.data.enabled, ready: this.runtime.ready, settingUp: Boolean(this.settingUp), progress: this.progress, error: this.lastError,
      queued: count('queued'), analysing: count('analysing'), completed: count('complete'), failed: count('failed'), model: AI_RUNTIME.model,
      downloadBytes: AI_RUNTIME.bytes + AI_RUNTIME.modelBytes, minimumMacOS: AI_RUNTIME.minimumMacOS,
      recent: [...this.data.jobs].sort((a, b) => (b.analysedAt || b.sourceAt).localeCompare(a.analysedAt || a.sourceAt)).slice(0, 20).map(job => this.publicJob(job)) };
  }
  async retry() {
    this.lastError = null; this.nextSetup = 0;
    for (const job of this.data.jobs) if (job.status === 'failed') Object.assign(job, { status: 'queued', attempts: 0, retryAt: 0, error: null });
    await this.save(); void this.tick(); return this.status();
  }
  async removeDownloads() {
    await this.disable();
    await this.worker;
    for (const name of await readdir(this.directory)) {
      if (name === 'models' || /^ollama-[0-9.]+$/.test(name) || /^\.runtime-/.test(name)) await rm(path.join(this.directory, name), { recursive: true, force: true });
    }
    this.progress = { stage: 'AI downloads removed', completed: 0, total: 0 }; return this.status();
  }
  async close() { this.closed = true; clearInterval(this.timer); this.abort?.abort(); await this.runtime.stop(); await this.worker; await this.settingUp; await this.management; await this.pending; }
}
