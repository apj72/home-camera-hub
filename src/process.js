import { spawn } from 'node:child_process';

export function run(executable, args, { timeoutMs = 15000, cwd, signal } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(executable, args, { cwd, signal, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${executable} timed out.`)); }, timeoutMs);
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-100000); });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-100000); });
    child.on('error', error => { clearTimeout(timer); reject(new Error(`Cannot run ${executable}: ${error.message}`)); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(stdout) : reject(new Error(`${executable} exited ${code}: ${stderr.slice(-2000)}`)); });
  });
}

export async function inspectVideo(file, ffprobePath = 'ffprobe') {
  const data = JSON.parse(await run(ffprobePath, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', file]));
  if (!data.streams?.some(stream => stream.codec_type === 'video') || !(Number(data.format?.duration) > 0)) throw new Error('Recording has no playable video.');
  return data;
}
