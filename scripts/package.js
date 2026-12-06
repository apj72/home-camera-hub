import { mkdtemp, cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/process.js';
import { buildRuntime } from './build-runtime.mjs';
import { fileHashes, validateBundle } from '../src/bundle.js';
import { releaseEntries } from './update.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const staging = await mkdtemp(path.join(os.tmpdir(), 'ring-recorder-package-'));
const folder = path.join(staging, 'home-camera-hub');
try {
  await mkdir(folder);
  // An explicit source allow-list prevents credentials, footage and logs from
  // being copied, even if someone later adds more local state to the project.
  for (const entry of releaseEntries) {
    await cp(path.join(project, entry), path.join(folder, entry), { recursive: true });
  }
  const runtime = await buildRuntime();
  await cp(runtime, path.join(folder, 'runtime'), { recursive: true });
  // Dependency installation happens here on the development machine only.
  const dependencyStage = path.join(project, '.cache/package-dependencies');
  await mkdir(dependencyStage, { recursive: true });
  for (const file of ['package.json', 'package-lock.json']) await cp(path.join(project, file), path.join(dependencyStage, file));
  await run(path.join(path.dirname(process.execPath), 'npm'), ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { timeoutMs: 600000, cwd: dependencyStage });
  await cp(path.join(dependencyStage, 'node_modules'), path.join(folder, 'node_modules'), { recursive: true });
  await rm(path.join(folder, 'node_modules/.bin'), { recursive: true, force: true });
  const version = JSON.parse(await readFile(path.join(folder, 'package.json'), 'utf8')).version;
  const files = await fileHashes(folder, ['runtime/bin', 'runtime/licenses', 'runtime/sources', 'runtime/helper-source.sha256', 'runtime/node.sha256', 'runtime/min-macos.txt', 'node_modules', 'package-lock.json']);
  await writeFile(path.join(folder, 'runtime/manifest.json'), JSON.stringify({ schema: 1, platform: 'darwin', arch: 'arm64', minMacOS: '13.5', appVersion: version, files }, null, 2) + '\n');
  await validateBundle(folder);
  await mkdir(path.join(project, 'dist'), { recursive: true });
  const archive = path.join(project, 'dist', 'home-camera-hub-mac.zip');
  await run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--keepParent', folder, archive], { timeoutMs: 30000 });
  console.log(`Created ${archive}\nComplete Apple Silicon package: Node, FFmpeg/FFprobe, production dependencies and precompiled Keychain helper. No development tools are required on the destination Mac. Private configuration, credentials and footage are excluded.`);
} finally { await rm(staging, { recursive: true, force: true }); }
