import { mkdir, rename, writeFile, unlink, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { cameraFolder, ensureStorage, pruneRecordings } from './storage.js';
import { inspectVideo } from './process.js';

export class Recorder {
  constructor(config, backend, { log = console.log, inspect = inspectVideo, now = Date.now } = {}) {
    this.config = config;
    this.backend = backend;
    this.log = log;
    this.inspect = inspect;
    this.now = now;
    this.active = new Map();
    this.lastFinished = new Map();
    this.seen = new Map();
    this.stopped = false;
  }

  trigger(camera, reason, eventId) {
    if (this.stopped || !camera.enabled || (reason !== 'manual' && !camera.triggers.includes(reason))) return Promise.resolve({ status: 'ignored' });
    const now = this.now();
    for (const [key, at] of this.seen) if (now - at > 600000) this.seen.delete(key);
    const eventKey = eventId ? `${camera.id}:${eventId}` : null;
    if (eventKey && this.seen.has(eventKey)) return Promise.resolve({ status: 'duplicate' });
    if (eventKey) this.seen.set(eventKey, now);
    if (this.active.has(camera.id)) return Promise.resolve({ status: 'busy' });
    if (reason !== 'manual' && now - (this.lastFinished.get(camera.id) ?? -Infinity) < this.config.cooldownSeconds * 1000) return Promise.resolve({ status: 'cooldown' });
    // Reserve the slot synchronously, before any filesystem/network awaits.
    const abort = new AbortController();
    const slot = { abort, promise: null };
    this.active.set(camera.id, slot);
    slot.promise = this.capture(camera, reason, abort.signal, eventId).finally(() => {
      this.active.delete(camera.id);
      this.lastFinished.set(camera.id, this.now());
    });
    return slot.promise;
  }

  // Share the existing camera reservation with short preview captures, without
  // adding a recording, consuming event IDs or changing recording cooldowns.
  withCamera(id, operation) {
    if (this.stopped) return Promise.reject(new Error('The recorder is stopping.'));
    if (this.active.has(id)) return Promise.reject(Object.assign(new Error('Wait for the current capture to finish.'), { status: 409 }));
    const abort = new AbortController(), slot = { abort, promise: null };
    this.active.set(id, slot);
    slot.promise = Promise.resolve().then(() => operation(abort.signal)).finally(() => { this.active.delete(id); });
    return slot.promise;
  }

  async capture(camera, reason, signal, eventId) {
    const createdAt = new Date(this.now()).toISOString();
    const directory = path.join(this.config.outputDirectory, cameraFolder(camera));
    const stem = `${createdAt.replace(/[:.]/g, '-')}_${reason}_${randomUUID().slice(0, 8)}`;
    const partial = path.join(directory, `${stem}.partial.mp4`);
    const final = path.join(directory, `${stem}.mp4`);
    try {
      await ensureStorage(this.config.outputDirectory, this.config.minimumFreeGB);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (signal.aborted) throw new Error('Recording stopped.');
      this.log(`Recording ${camera.name} (${reason}) for up to ${this.config.durationSeconds}s…`);
      await this.backend.record(camera, partial, this.config, signal);
      if (signal.aborted) throw new Error('Recording stopped.');
      const video = await this.inspect(partial, this.config.ffprobePath);
      await rename(partial, final);
      await writeFile(final.slice(0, -4) + '.json', JSON.stringify({
        application: 'ring-local-recorder', status: 'complete', createdAt,
        completedAt: new Date(this.now()).toISOString(), cameraId: camera.id,
        cameraName: camera.name, trigger: reason, source: this.backend.source,
        durationSeconds: Number(video.format.duration), streams: video.streams,
        ...(eventId ? { sourceEventId: eventId } : {}),
      }, null, 2) + '\n', { mode: 0o600 });
      this.log(`Saved ${final}`);
      return { status: 'complete', file: final, durationSeconds: Number(video.format.duration) };
    } catch (error) {
      // A failed stream is never advertised as a successful clip.
      await unlink(partial).catch(() => {});
      this.log(`Could not record ${camera.name}: ${error.message}`);
      return { status: 'failed', error: error.message };
    }
  }

  async prune() {
    const count = await pruneRecordings(this.config.outputDirectory, this.config.retentionDays, this.now());
    if (count) this.log(`Removed ${count} expired recording(s).`);
    return count;
  }

  async stop() {
    this.stopped = true;
    for (const slot of this.active.values()) slot.abort.abort();
    await Promise.allSettled([...this.active.values()].map(slot => slot.promise));
  }
}

export async function waitForPlayable(file, ffprobePath) {
  let lastError;
  let previousSize = -1, stableSamples = 0;
  // Ring's onCallEnded can arrive just before its FFmpeg child flushes/closes.
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const info = await stat(file);
      stableSamples = info.size > 0 && info.size === previousSize ? stableSamples + 1 : 0;
      previousSize = info.size;
      if (stableSamples >= 3) return await inspectVideo(file, ffprobePath);
    }
    catch (error) { lastError = error; await delay(200); }
    await delay(200);
  }
  throw lastError || new Error('Recording file did not finish writing.');
}
