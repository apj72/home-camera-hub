import { run } from './process.js';

export class DemoBackend {
  source = 'synthetic-demo';
  async record(camera, file, config, signal) {
    if (signal.aborted) throw new Error('Demo stopped.');
    // Real video/audio, using the same file validation and metadata path as Ring.
    await run(config.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=15`,
      '-f', 'lavfi', '-i', `sine=frequency=${camera.id === '1' ? 440 : 660}:sample_rate=48000`,
      '-t', String(config.durationSeconds), '-c:v', 'libx264', '-preset', 'ultrafast',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file,
    ], { timeoutMs: (config.durationSeconds + 20) * 1000 });
  }
}
