import path from 'node:path';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, lstat, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { writePrivateJson } from '../config.js';
import { ensureStorage } from '../storage.js';
import { run } from '../process.js';

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(id);
const source = camera => `${camera.provider}:${camera.providerId || ''}`;
export class CameraStills {
  constructor(directory, config) {
    this.directory = directory; this.config = config;
    this.images = new Map(); this.pending = new Map(); this.errors = new Map(); this.closed = false;
  }
  async load() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const file of await readdir(this.directory)) {
      if (!file.endsWith('.json') || !validId(file.slice(0, -5))) continue;
      try {
        if (!(await lstat(path.join(this.directory, file))).isFile()) continue;
        const item = JSON.parse(await readFile(path.join(this.directory, file), 'utf8'));
        if (item.id !== file.slice(0, -5) || !validId(item.id) || !/^[a-f0-9]{24}$/.test(item.revision) || !Number.isFinite(Date.parse(item.at)) || typeof item.source !== 'string') continue;
        if ((await lstat(this.imagePath(item))).isFile()) this.images.set(item.id, item);
      } catch {}
    }
  }
  imagePath(item) { return path.join(this.directory, `${item.id}-${item.revision}.jpg`); }
  current(camera) { const item = this.images.get(camera.id); return item?.source === source(camera) ? item : null; }
  status(camera) {
    const item = this.current(camera);
    return { available: Boolean(item), at: item?.at || null, url: item ? `/api/cameras/${camera.id}/still?version=${item.revision}` : null,
      refreshing: this.pending.has(camera.id), error: this.errors.get(camera.id) || null };
  }
  file(camera, version) {
    const item = this.current(camera);
    if (!item || (version && version !== item.revision)) throw Object.assign(new Error('This camera still is no longer available. Refresh the dashboard.'), { status: 404 });
    return this.imagePath(item);
  }
  refresh(camera, capture) {
    if (!validId(camera.id)) return Promise.reject(new Error('Invalid camera.'));
    if (this.closed) return Promise.reject(new Error('The recorder is stopping.'));
    if (this.pending.has(camera.id)) return this.pending.get(camera.id).promise;
    const abort = new AbortController(), slot = { abort, promise: null };
    this.errors.delete(camera.id);
    slot.promise = this.capture(camera, capture, abort.signal).catch(error => {
      const message = error.status === 409 ? 'The camera is busy. Wait for its current capture to finish, then refresh the still.' : 'Could not capture a new still. Check the camera connection and try again.';
      if (!this.closed) this.errors.set(camera.id, message);
      throw new Error(message);
    }).finally(() => { this.pending.delete(camera.id); });
    this.pending.set(camera.id, slot);
    return slot.promise;
  }
  async capture(camera, capture, signal) {
    const binding = source(camera);
    await ensureStorage(this.directory, this.config.minimumFreeGB);
    const temporary = await mkdtemp(path.join(this.directory, '.capture-'));
    let published;
    try {
      const video = path.join(temporary, 'preview.mp4'), jpeg = path.join(temporary, 'still.jpg');
      await capture(video, signal);
      if (signal.aborted || this.closed) throw new Error('Capture stopped.');
      await run(this.config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-map', '0:v:0', '-vf', 'scale=trunc(min(1280\\,iw)/2)*2:-2', '-frames:v', '1', '-q:v', '3', jpeg], { timeoutMs: 15000 });
      const bytes = await readFile(jpeg);
      if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 || signal.aborted || this.closed || source(camera) !== binding) throw new Error('Capture stopped or camera assignment changed.');
      const item = { id: camera.id, source: binding, revision: randomBytes(12).toString('hex'), at: new Date().toISOString() };
      const previous = this.images.get(camera.id);
      published = this.imagePath(item);
      await chmod(jpeg, 0o600); await rename(jpeg, published);
      await writePrivateJson(path.join(this.directory, `${camera.id}.json`), item);
      this.images.set(camera.id, item); published = null;
      if (previous) await rm(this.imagePath(previous), { force: true }).catch(() => {});
      return this.status(camera);
    } finally {
      if (published) await rm(published, { force: true }).catch(() => {});
      await rm(temporary, { recursive: true, force: true });
    }
  }
  async close() {
    this.closed = true;
    for (const slot of this.pending.values()) slot.abort.abort();
    await Promise.allSettled([...this.pending.values()].map(slot => slot.promise));
  }
}
