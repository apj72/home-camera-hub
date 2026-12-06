import path from 'node:path';
import os from 'node:os';
import { readFile, writeFile, mkdir, copyFile, mkdtemp, rm, access, chmod } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = data => createHash('sha256').update(data).digest('hex');
const exists = async file => access(file).then(() => true, () => false);
export async function buildRuntime() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Build the Mac package on an Apple Silicon Mac.');
  const sources = JSON.parse(await readFile(path.join(project, 'scripts/runtime-sources.json'), 'utf8'));
  const assets = path.join(project, '.cache/runtime-assets'), build = path.join(project, '.cache/runtime-build');
  await mkdir(assets, { recursive: true }); await mkdir(build, { recursive: true });
  for (const value of Object.values(sources)) {
    const file = path.join(assets, path.basename(new URL(value.url).pathname));
    if (!await exists(file)) await exec('/usr/bin/curl', ['--fail', '--location', '--retry', '2', '--max-time', '240', '--output', file, value.url], { timeout: 250000 });
    if (hash(await readFile(file)) !== value.sha256) throw new Error(`Checksum mismatch for ${path.basename(file)}.`);
    const folder = value === sources.node ? `node-v${value.version}-darwin-arm64` : value === sources.ffmpeg ? `ffmpeg-${value.version}` : `x264-${value.revision}`;
    if (!await exists(path.join(build, folder))) await exec('/usr/bin/tar', ['-xf', file, '-C', build]);
  }
  let media = (await readFile(path.join(build, 'media-prefix.txt'), 'utf8').catch(() => '')).trim();
  if (!media || !await exists(path.join(media, 'bin/ffmpeg'))) {
    media = await mkdtemp('/private/tmp/home-camera-hub-media.');
    await exec('/bin/bash', [path.join(project, 'scripts/build-media.sh'), build, media], { timeout: 1200000, maxBuffer: 20000000 });
    await writeFile(path.join(build, 'media-prefix.txt'), media + '\n');
  }
  const output = path.join(project, '.cache/mac-runtime'); await rm(output, { recursive: true, force: true });
  for (const directory of ['bin', 'licenses', 'sources']) await mkdir(path.join(output, directory), { recursive: true });
  const nodeRelease = `node-v${sources.node.version}-darwin-arm64`;
  const nodeArchive = path.join(assets, path.basename(new URL(sources.node.url).pathname));
  const nodeStage = await mkdtemp('/private/tmp/home-camera-hub-node.');
  try {
    await exec('/usr/bin/tar', ['-xf', nodeArchive, '-C', nodeStage, `${nodeRelease}/bin/node`, `${nodeRelease}/LICENSE`]);
    const binary = path.join(output, 'bin/node');
    await copyFile(path.join(nodeStage, nodeRelease, 'bin/node'), binary);
    await copyFile(path.join(nodeStage, nodeRelease, 'LICENSE'), path.join(output, 'licenses/Node-LICENSE.txt'));
    // Validate the pinned archive above and sign the distributed copy on this host.
    // This also works when local macOS rejects the upstream signature.
    await exec('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'local.home-camera-hub.node', binary]);
  } finally { await rm(nodeStage, { recursive: true, force: true }); }
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const target = path.join(output, 'bin', tool); await copyFile(path.join(media, 'bin', tool), target); await chmod(target, 0o755);
    await exec('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', `local.home-camera-hub.${tool}`, target]);
  }
  const temporary = await mkdtemp('/private/tmp/home-camera-hub-helper.');
  try {
    const swift = path.join(temporary, 'credentials.swift'); await copyFile(path.join(project, 'scripts/native/credentials.swift'), swift);
    const helper = path.join(output, 'bin/HomeCameraHubCredentials');
    await exec('/usr/bin/xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macosx13.5', '-module-cache-path', path.join(temporary, 'modules'), swift, '-o', helper], { timeout: 180000 });
    await exec('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'local.home-camera-hub.credentials', helper]);
    await writeFile(path.join(output, 'helper-source.sha256'), hash(await readFile(swift)) + '\n');
  } finally { await rm(temporary, { recursive: true, force: true }); }
  for (const tool of ['node', 'ffmpeg', 'ffprobe', 'HomeCameraHubCredentials']) {
    const target = path.join(output, 'bin', tool); await chmod(target, 0o755);
    const dependencies = (await exec('/usr/bin/otool', ['-L', target])).stdout.trim().split('\n').slice(1).map(line => line.trim().split(' (')[0]);
    if (dependencies.some(name => !name.startsWith('/usr/lib/') && !name.startsWith('/System/Library/'))) throw new Error(`${tool} still requires an external library.`);
    if ((await readFile(target)).includes(Buffer.from(os.homedir()))) throw new Error(`${tool} contains a private build path. Rebuild with a generic temporary prefix.`);
    await exec('/usr/bin/codesign', ['--verify', '--strict', target]);
  }
  await exec(path.join(output, 'bin/HomeCameraHubCredentials'), ['--self-test']);
  await writeFile(path.join(output, 'node.sha256'), hash(await readFile(path.join(output, 'bin/node'))) + '\n');
  await writeFile(path.join(output, 'min-macos.txt'), '13.5\n');
  for (const value of [sources.ffmpeg, sources.x264]) await copyFile(path.join(assets, path.basename(new URL(value.url).pathname)), path.join(output, 'sources', path.basename(new URL(value.url).pathname)));
  await copyFile(path.join(project, 'scripts/build-media.sh'), path.join(output, 'sources/build-media.sh'));
  await copyFile(path.join(project, 'scripts/runtime-sources.json'), path.join(output, 'sources/runtime-sources.json'));
  await copyFile(path.join(build, `ffmpeg-${sources.ffmpeg.version}`, 'COPYING.GPLv2'), path.join(output, 'licenses/FFmpeg-GPLv2.txt'));
  await copyFile(path.join(build, `x264-${sources.x264.revision}`, 'COPYING'), path.join(output, 'licenses/x264-COPYING.txt'));
  await writeFile(path.join(output, 'licenses/README.txt'), 'Node.js is distributed with its license and third-party notices. FFmpeg is statically linked with x264 and is distributed under GPLv2-or-later. The exact corresponding source archives, checksums and build recipe are included in ../sources. Apple system libraries and compiler tools are not distributed. The Keychain helper source is in scripts/native/credentials.swift in the application.\n');
  return output;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildRuntime().then(output => console.log(`Built complete runtime: ${output}`)).catch(error => { console.error(error.message); process.exitCode = 1; });
