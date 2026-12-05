import { mkdir, readdir, lstat, unlink, statfs, readFile, open } from 'node:fs/promises';
import path from 'node:path';

export function cameraFolder(camera) {
  const slug = camera.name.normalize('NFKD').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70).toLowerCase() || 'camera';
  return `${slug}-${camera.id}`;
}

export async function ensureStorage(directory, minimumFreeGB = 0) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const fs = await statfs(directory);
  const free = fs.bavail * fs.bsize;
  if (free < minimumFreeGB * 1024 ** 3) throw new Error(`Less than ${minimumFreeGB} GB free; recording skipped.`);
  return free;
}

// Only delete this application's completed, paired clips. Ignore links and unrelated files.
export async function pruneRecordings(directory, retentionDays, now = Date.now()) {
  const cutoff = now - retentionDays * 86400000;
  let deleted = 0;
  let directories;
  try { directories = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
  for (const folder of directories.filter(entry => entry.isDirectory())) {
    const base = path.join(directory, folder.name);
    for (const entry of await readdir(base, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const metadataFile = path.join(base, entry.name);
      try {
        const metadata = JSON.parse(await readFile(metadataFile, 'utf8'));
        if (metadata.application !== 'ring-local-recorder' || metadata.status !== 'complete' || !Number.isFinite(Date.parse(metadata.createdAt)) || Date.parse(metadata.createdAt) >= cutoff) continue;
        const video = metadataFile.slice(0, -5) + '.mp4';
        const info = await lstat(video);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        await unlink(video);
        await unlink(metadataFile);
        deleted++;
      } catch (error) { if (!['ENOENT', 'SyntaxError'].includes(error.code || error.name)) throw error; }
    }
  }
  return deleted;
}

export async function acquireLock(file) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, 'wx', 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      return async () => { await unlink(file).catch(() => {}); };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(await readFile(file, 'utf8').catch(() => ''));
      if (!Number.isInteger(pid) || pid <= 0) throw new Error(`Invalid recorder lock at ${file}; check that no recorder is running before removing it.`);
      try { process.kill(pid, 0); }
      catch (error) {
        if (error.code !== 'ESRCH') throw error;
        await unlink(file).catch(() => {});
        continue;
      }
      throw new Error(`Another recorder command is already running (PID ${pid}). Stop it first.`);
    }
  }
  throw new Error('Could not acquire recorder lock.');
}
