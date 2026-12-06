import path from 'node:path';
import { mkdir, readFile, writeFile, rename, chmod, access, mkdtemp, rm, lstat, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

export function nativeCommand(executable, args, { cwd, timeout = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.resume(); child.stderr.resume();
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${path.basename(executable)} timed out.`)); }, timeout);
    child.once('error', () => { clearTimeout(timer); reject(new Error(`Could not run ${path.basename(executable)}. Check the installer files and macOS permissions.`)); });
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`${path.basename(executable)} failed (exit ${code}). Check the installer files and macOS permissions.`)); });
  });
}
export async function buildKeychainHelper(source, dataDirectory, { command = nativeCommand } = {}) {
  if (process.platform !== 'darwin') throw new Error('The connection Keychain is supported on macOS only.');
  const tools = path.join(dataDirectory, 'tools'), helper = path.join(tools, 'HomeCameraHubCredentials');
  for (const directory of [dataDirectory, tools]) {
    const info = await lstat(directory).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (info?.isSymbolicLink()) throw new Error('The private data and helper folders must not be symbolic links.');
  }
  await mkdir(tools, { recursive: true, mode: 0o700 });
  await chmod(dataDirectory, 0o700); await chmod(tools, 0o700);
  const swift = path.join(source, 'scripts', 'native', 'credentials.swift');
  const hash = createHash('sha256').update(await readFile(swift)).digest('hex');
  try {
    if ((await readFile(path.join(tools, 'helper.sha256'), 'utf8')).trim() === hash) {
      await access(helper); await command('/usr/bin/codesign', ['--verify', '--strict', helper]); await command(helper, ['--self-test']); return helper;
    }
  } catch {}
  const temporary = await mkdtemp(path.join(tools, '.build-'));
  try {
    const binary = path.join(temporary, 'HomeCameraHubCredentials');
    const bundled = path.join(source, 'runtime', 'bin', 'HomeCameraHubCredentials');
    const bundledHash = await readFile(path.join(source, 'runtime', 'helper-source.sha256'), 'utf8').catch(() => '');
    if (bundledHash.trim() === hash) {
      await copyFile(bundled, binary); await chmod(binary, 0o700);
      await command('/usr/bin/codesign', ['--verify', '--strict', binary]);
    } else {
      const manifest = await access(path.join(source, 'runtime', 'manifest.json')).then(() => true, () => false);
      if (manifest) throw new Error('The packaged Keychain helper does not match its source. Download a fresh installer.');
      await command('/usr/bin/xcrun', ['swiftc', '-O', '-module-cache-path', path.join(temporary, 'modules'), swift, '-o', binary], { timeout: 180000 });
      await command('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'local.home-camera-hub.credentials', binary]);
    }
    await command(binary, ['--self-test']);
    await chmod(binary, 0o700); await rename(binary, helper);
    await writeFile(path.join(tools, 'helper.sha256'), hash + '\n', { mode: 0o600 });
    return helper;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
