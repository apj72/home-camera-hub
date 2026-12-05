import { readdir, readFile, stat, realpath, mkdir, access, unlink } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { run } from '../process.js';

export class MediaLibrary {
  constructor(directory, cacheDirectory, ffmpeg = 'ffmpeg') {
    this.directory = path.resolve(directory);
    this.cacheDirectory = cacheDirectory;
    this.ffmpeg = ffmpeg;
    this.items = new Map();
    this.lastScan = 0;
    this.scanning = null;
    this.thumbnails = new Map();
  }
  async scan(force = false) {
    if (!force && Date.now() - this.lastScan < 4000) return [...this.items.values()];
    if (this.scanning) return this.scanning;
    this.scanning = this.collect().finally(() => { this.scanning = null; });
    return this.scanning;
  }
  async collect() {
    const items = new Map();
    let folders = [];
    try { folders = await readdir(this.directory, { withFileTypes: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const folder of folders.filter(folder => folder.isDirectory() && folder.name !== 'demo')) {
      const base = path.join(this.directory, folder.name);
      const files = (await readdir(base, { withFileTypes: true })).filter(file => file.isFile() && file.name.endsWith('.json')).slice(-5000);
      for (const file of files) {
        try {
          const metadata = JSON.parse(await readFile(path.join(base, file.name), 'utf8'));
          if (metadata.application !== 'ring-local-recorder' || metadata.status !== 'complete') continue;
          const video = await realpath(path.join(base, file.name.slice(0, -5) + '.mp4'));
          const root = await realpath(this.directory);
          if (!video.startsWith(root + path.sep) || !(await stat(video)).isFile()) continue;
          const id = createHash('sha256').update(path.relative(this.directory, video)).digest('hex').slice(0, 24);
          const info = await stat(video);
          const videoStream = metadata.streams?.find(stream => stream.codec_type === 'video');
          const item = { id, file: video, cameraId: String(metadata.cameraId), cameraName: metadata.cameraName,
            trigger: metadata.trigger, at: metadata.createdAt, duration: metadata.durationSeconds,
            width: videoStream?.width, height: videoStream?.height, bytes: info.size,
            audio: metadata.streams?.some(stream => stream.codec_type === 'audio'), source: metadata.source, sourceEventId: metadata.sourceEventId };
          items.set(id, item);
        } catch (error) { if (!['ENOENT', 'SyntaxError'].includes(error.code || error.name)) throw error; }
      }
    }
    this.items = items;
    this.lastScan = Date.now();
    // A thumbnail is footage too: do not retain it after its clip expires.
    try {
      for (const entry of await readdir(this.cacheDirectory, { withFileTypes: true })) {
        if (entry.isFile() && /^[a-f0-9]{24}\.jpg$/.test(entry.name) && !items.has(entry.name.slice(0, -4))) await unlink(path.join(this.cacheDirectory, entry.name));
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return [...items.values()];
  }
  async get(id) {
    await this.scan();
    const item = this.items.get(id);
    if (!item) throw Object.assign(new Error('Recording not found.'), { status: 404 });
    // Repeat the boundary check at read time, including after retention runs.
    const file = await realpath(item.file);
    const root = await realpath(this.directory);
    if (!file.startsWith(root + path.sep)) throw Object.assign(new Error('Invalid recording path.'), { status: 403 });
    return { ...item, file };
  }
  publicItem(item) {
    const { file, sourceEventId, ...safe } = item;
    return { ...safe, videoUrl: `/api/recordings/${item.id}/video`, thumbnailUrl: `/api/recordings/${item.id}/thumbnail` };
  }
  async thumbnail(id) {
    if (this.thumbnails.has(id)) return this.thumbnails.get(id);
    const operation = (async () => {
      const item = await this.get(id);
      await mkdir(this.cacheDirectory, { recursive: true, mode: 0o700 });
      const file = path.join(this.cacheDirectory, `${id}.jpg`);
      try { await access(file); }
      catch { await run(this.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '1', '-i', item.file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', file]); }
      return file;
    })();
    this.thumbnails.set(id, operation);
    try { return await operation; }
    finally { this.thumbnails.delete(id); }
  }
}

export async function sendFile(req, res, file, type, { download = false, cache = false } = {}) {
  const info = await stat(file);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cache ? 'private, max-age=3600' : 'no-store' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${path.basename(file).replace(/[^a-zA-Z0-9_.-]/g, '_')}"`;
  let start = 0, end = info.size - 1;
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); res.end(); return; }
    if (!match[1]) start = Math.max(0, info.size - Number(match[2]));
    else { start = Number(match[1]); if (match[2]) end = Math.min(Number(match[2]), end); }
    if (start > end || start >= info.size || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); res.end(); return; }
    headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
  }
  headers['Content-Length'] = Math.max(0, end - start + 1);
  res.writeHead(req.headers.range ? 206 : 200, headers);
  if (req.method === 'HEAD' || info.size === 0) { res.end(); return; }
  const stream = createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
