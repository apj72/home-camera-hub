import { readFile, mkdir, writeFile, rename, chmod } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { credentials } from './credentials.js';

export const projectDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const stateDirectory = process.env.RING_RECORDER_STATE_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Home Camera Hub');
export const configPath = path.join(stateDirectory, 'config.json');
export const authPath = path.join(stateDirectory, 'auth.json');
export const credentialStore = credentials(stateDirectory);

export async function writePrivateJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, file);
}

export function validateConfig(config, base = projectDirectory) {
  const defaults = { durationSeconds: 30, cooldownSeconds: 30, retentionDays: 14, startupTimeoutSeconds: 45, minimumFreeGB: 2, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', cameras: [] };
  const result = { ...defaults, ...config };
  for (const [name, low, high] of [['durationSeconds', 5, 120], ['cooldownSeconds', 0, 3600], ['retentionDays', 1, 3650], ['startupTimeoutSeconds', 5, 120], ['minimumFreeGB', 0, 100000]]) {
    if (!Number.isFinite(result[name]) || result[name] < low || result[name] > high) throw new Error(`${name} must be a number between ${low} and ${high}.`);
  }
  for (const name of ['ffmpegPath', 'ffprobePath']) {
    if (typeof result[name] !== 'string' || !result[name].trim()) throw new Error(`${name} must be an executable name or path.`);
  }
  if (typeof result.outputDirectory !== 'string' || !result.outputDirectory.trim()) throw new Error('outputDirectory is required.');
  result.outputDirectory = path.resolve(base, result.outputDirectory);
  if (!Array.isArray(result.cameras)) throw new Error('cameras must be an array.');
  const ids = new Set();
  result.cameras = result.cameras.map(camera => {
    if (!camera || !/^\d+$/.test(String(camera.id))) throw new Error('Each camera needs its numeric Ring id.');
    const id = String(camera.id);
    if (ids.has(id)) throw new Error(`Duplicate camera id: ${id}`);
    ids.add(id);
    if (typeof camera.name !== 'string' || !camera.name.trim()) throw new Error('Each camera needs a name.');
    if (camera.enabled !== undefined && typeof camera.enabled !== 'boolean') throw new Error('Camera enabled must be true or false.');
    const triggers = camera.triggers ?? ['motion', 'ding'];
    if (!Array.isArray(triggers) || !triggers.length || triggers.some(t => !['motion', 'ding'].includes(t))) throw new Error('Camera triggers must contain motion and/or ding.');
    return { id, name: camera.name, enabled: camera.enabled ?? true, triggers };
  });
  return result;
}

export async function loadConfig() {
  let raw;
  try { raw = await readFile(configPath, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') throw new Error('Run npm run setup first.'); throw error; }
  return validateConfig(JSON.parse(raw), stateDirectory);
}

export async function initializeConfig() {
  try { await readFile(configPath); return false; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  await writeFile(configPath, await readFile(path.join(projectDirectory, 'config.example.json')), { flag: 'wx', mode: 0o600 });
  return true;
}
