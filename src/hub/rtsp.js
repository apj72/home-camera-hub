import { spawn } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from '../process.js';

export function validateTapo(input) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(String(input.host || ''))) throw new Error('Enter the Tapo camera’s private local IPv4 address.');
  const parts = String(input.host || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255) ||
    !(parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31))) throw new Error('Enter the Tapo camera’s private local IPv4 address.');
  if (typeof input.username !== 'string' || input.username.length < 1 || input.username.length > 64 || typeof input.password !== 'string' || input.password.length < 1 || input.password.length > 128) throw new Error('Enter the dedicated Camera Account username and password from the Tapo app.');
  const port = Number(input.onvifPort || 2020);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ONVIF port.');
  return { host: parts.join('.'), username: input.username, password: input.password, onvifPort: port };
}
export function rtspUrl(credentials, stream = 'stream1') {
  return `rtsp://${encodeURIComponent(credentials.username)}:${encodeURIComponent(credentials.password)}@${credentials.host}:554/${stream}`;
}

export async function testRtsp(credentials, ffprobe = 'ffprobe') {
  try {
    const result = JSON.parse(await run(ffprobe, ['-v', 'error', '-rtsp_transport', 'tcp', '-show_entries', 'stream=codec_type,codec_name,width,height', '-of', 'json', rtspUrl(credentials)], { timeoutMs: 15000 }));
    if (!result.streams?.some(stream => stream.codec_type === 'video')) throw new Error('No video.');
    return result.streams;
  } catch { throw new Error('Could not read Tapo video. Check the IP, Camera Account credentials, network, and available camera streams.'); }
}

export class RtspBackend {
  source = 'tapo-rtsp';
  constructor(getCredentials) { this.getCredentials = getCredentials; }
  async record(camera, file, config, signal) {
    const credentials = this.getCredentials(camera.id);
    if (!credentials) throw new Error('Connect this Tapo camera first.');
    await recordRtsp(rtspUrl(credentials), file, config, signal);
  }
}

export async function recordRtsp(url, file, config, signal) {
    await new Promise((resolve, reject) => {
      const args = ['-hide_banner', '-loglevel', 'error', '-y', '-rtsp_transport', 'tcp', '-i', url,
        '-t', String(config.durationSeconds), '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac',
        '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', file];
      const child = spawn(config.ffmpegPath, args, { stdio: 'ignore' });
      const abort = () => { child.kill('SIGTERM'); reject(new Error('Recording stopped.')); };
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Tapo stream timed out.')); }, (config.durationSeconds + config.startupTimeoutSeconds) * 1000);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      child.on('error', () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('Cannot start FFmpeg for the Tapo camera.')); });
      child.on('close', code => { clearTimeout(timer); signal.removeEventListener('abort', abort); code === 0 ? resolve() : reject(new Error('Tapo stream ended before the recording completed.')); });
    });
}

export class HlsSessions {
  constructor(root, ffmpeg) { this.root = root; this.ffmpeg = ffmpeg; this.sessions = new Map(); }
  async start(credentials) {
    return this.startUrl(rtspUrl(credentials, 'stream2'));
  }
  async startUrl(url) {
    const id = randomBytes(18).toString('hex');
    const directory = path.join(this.root, id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const child = spawn(this.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-rtsp_transport', 'tcp', '-i', url,
      '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=trunc(min(1280\\,iw)/2)*2:-2,fps=25', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-profile:a', 'aac_low', '-ar', '48000', '-ac', '1', '-g', '50', '-keyint_min', '50', '-sc_threshold', '0', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '6', '-hls_flags', 'delete_segments+independent_segments',
      path.join(directory, 'index.m3u8')], { stdio: 'ignore' });
    const session = { id, directory, child, expires: Date.now() + 90000, failed: false };
    child.on('error', () => { session.failed = true; });
    child.on('exit', () => { session.failed = true; });
    session.timer = setInterval(() => { if (Date.now() > session.expires || session.failed) void this.stop(id); }, 10000);
    this.sessions.set(id, session);
    try {
      for (let i = 0; i < 60; i++) {
        if (session.failed) throw new Error('Tapo live stream did not start. Check the camera connection.');
        try { const playlist = await readFile(path.join(directory, 'index.m3u8'), 'utf8'); if (playlist.includes('.ts')) return { id, url: `/api/hls/${id}/index.m3u8` }; } catch {}
        await delay(250);
      }
      throw new Error('Tapo live stream timed out.');
    } catch (error) { await this.stop(id); throw error; }
  }
  get(id, file) {
    const session = this.sessions.get(id);
    if (!session || !/^(index\.m3u8|index\d+\.ts)$/.test(file)) throw Object.assign(new Error('Stream expired.'), { status: 404 });
    session.expires = Date.now() + 90000;
    return path.join(session.directory, file);
  }
  async stop(id) {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    clearInterval(session.timer);
    session.child.kill('SIGTERM');
    await rm(session.directory, { recursive: true, force: true });
  }
  async close() { await Promise.all([...this.sessions.keys()].map(id => this.stop(id))); }
}
