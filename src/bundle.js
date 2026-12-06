import path from 'node:path';
import { readFile, lstat, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export async function bundleManifest(directory) {
  try { return JSON.parse(await readFile(path.join(directory, 'runtime', 'manifest.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('The bundled runtime manifest is invalid. Download a fresh installer.'); }
}
export async function validateBundle(directory, { platform = process.platform, arch = process.arch } = {}) {
  const manifest = await bundleManifest(directory);
  if (!manifest) return false;
  if (manifest.platform !== platform || manifest.arch !== arch || manifest.schema !== 1) throw new Error('This package is not compatible with this Mac.');
  const required = ['runtime/bin/node', 'runtime/bin/ffmpeg', 'runtime/bin/ffprobe', 'runtime/bin/HomeCameraHubCredentials', 'node_modules/ring-client-api/package.json', 'node_modules/hls.js/dist/hls.min.js', 'package-lock.json'];
  if (!manifest.files || required.some(file => !Object.hasOwn(manifest.files, file))) throw new Error('The Mac package is incomplete. Download a fresh installer.');
  for (const [file, expected] of Object.entries(manifest.files)) {
    if (!/^[a-f0-9]{64}$/.test(expected) || path.isAbsolute(file) || file.split('/').some(part => ['..', '.', ''].includes(part))) throw new Error('Invalid package integrity information.');
    const absolute = path.join(directory, file), info = await lstat(absolute).catch(() => null);
    if (!info?.isFile() || info.isSymbolicLink()) throw new Error('The Mac package has missing or linked runtime files.');
    if (createHash('sha256').update(await readFile(absolute)).digest('hex') !== expected) throw new Error('The Mac package is damaged or has been changed. Download a fresh installer.');
  }
  return true;
}
export async function fileHashes(root, directories) {
  const files = {};
  async function scan(relative) {
    const absolute = path.join(root, relative), info = await lstat(absolute);
    if (info.isSymbolicLink()) throw new Error('Runtime packages must not contain symbolic links.');
    if (info.isDirectory()) { for (const item of (await readdir(absolute)).sort()) await scan(path.posix.join(relative, item)); }
    else files[relative] = createHash('sha256').update(await readFile(absolute)).digest('hex');
  }
  for (const directory of directories) await scan(directory);
  return files;
}
