import { mkdtemp, cp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/process.js';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const staging = await mkdtemp(path.join(os.tmpdir(), 'ring-recorder-package-'));
const folder = path.join(staging, 'home-camera-hub');
try {
  await mkdir(folder);
  // An explicit source allow-list prevents credentials, footage and logs from
  // being copied, even if someone later adds more local state to the project.
  for (const entry of ['package.json', 'package-lock.json', 'README.md', 'SECURITY.md', 'config.example.json', '.gitignore', 'src', 'public', 'scripts', 'test', 'Install.command', 'Login.command', 'Start.command', 'Update.command']) {
    await cp(path.join(project, entry), path.join(folder, entry), { recursive: true });
  }
  await mkdir(path.join(project, 'dist'), { recursive: true });
  const archive = path.join(project, 'dist', 'home-camera-hub-mac.zip');
  await run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--keepParent', folder, archive], { timeoutMs: 30000 });
  console.log(`Created ${archive}\nIncludes source and setup instructions. Excludes login credentials, config.json, recordings, logs and node_modules.`);
} finally { await rm(staging, { recursive: true, force: true }); }
