import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Subject, ReplaySubject } from 'rxjs';
import { RtpPacket } from 'werift';
import { StreamingSession } from 'ring-client-api/streaming/streaming-session';
import { setFfmpegPath } from 'ring-client-api/ffmpeg';
import { RingBackend } from '../src/ring.js';
import { inspectVideo } from '../src/process.js';

test('synthetic RTP passes through the actual Ring streaming adapter into a playable MP4', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ring-recorder-rtp-'));
  const file = path.join(directory, 'stream.mp4');
  const videoSocket = dgram.createSocket('udp4');
  const audioSocket = dgram.createSocket('udp4');
  let sender, stderr = '', session;
  let closed = false;
  const connection = {
    onAudioRtp: new Subject(), onVideoRtp: new Subject(),
    onCallAnswered: new ReplaySubject(1), onCallEnded: new ReplaySubject(1), onError: new Subject(),
    stop() {
      if (closed) return;
      closed = true;
      sender?.kill('SIGTERM');
      this.onCallEnded.next();
    },
    requestKeyFrame() {
      if (sender) return;
      sender = spawn('ffmpeg', [
        '-hide_banner', '-loglevel', 'error',
        '-re', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=15',
        '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=8000',
        '-map', '0:v', '-c:v', 'libx264', '-profile:v', 'baseline', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '15',
        '-t', '6', '-f', 'rtp', '-payload_type', '96', `rtp://127.0.0.1:${videoSocket.address().port}`,
        '-map', '1:a', '-c:a', 'pcm_mulaw', '-ar', '8000', '-ac', '1',
        '-t', '6', '-f', 'rtp', '-payload_type', '0', `rtp://127.0.0.1:${audioSocket.address().port}`,
      ], { stdio: ['ignore', 'ignore', 'pipe'] });
      sender.stderr.on('data', data => { stderr += data; });
      sender.on('error', error => { stderr += error.message; this.stop(); });
    },
  };
  const bind = socket => new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, '127.0.0.1', () => { socket.removeListener('error', reject); resolve(); });
  });
  try {
    await Promise.all([bind(videoSocket), bind(audioSocket)]);
    videoSocket.on('message', packet => connection.onVideoRtp.next(RtpPacket.deSerialize(packet)));
    audioSocket.on('message', packet => connection.onAudioRtp.next(RtpPacket.deSerialize(packet)));
    const sdp = [
      'v=0', 'o=- 0 0 IN IP4 127.0.0.1', 's=Synthetic Ring transport test', 't=0 0',
      'm=audio 1 RTP/AVP 0', 'c=IN IP4 127.0.0.1', 'a=rtpmap:0 PCMU/8000',
      'm=video 1 RTP/AVP 96', 'c=IN IP4 127.0.0.1', 'a=rtpmap:96 H264/90000',
      'a=fmtp:96 packetization-mode=1;profile-level-id=42e01f', '',
    ].join('\r\n');
    connection.onCallAnswered.next(sdp);
    setFfmpegPath('ffmpeg');
    const camera = { id: 1, name: 'Synthetic transport', startLiveCall: async () => {
      session = new StreamingSession(camera, connection);
      return session;
    } };
    await new RingBackend([camera]).record({ id: '1' }, file, { durationSeconds: 2, startupTimeoutSeconds: 5, ffprobePath: 'ffprobe' }, new AbortController().signal);
    const media = await inspectVideo(file);
    assert.ok(media.streams.some(stream => stream.codec_type === 'video' && stream.codec_name === 'h264'), stderr);
    assert.ok(media.streams.some(stream => stream.codec_type === 'audio' && stream.codec_name === 'aac'), stderr);
    assert.ok(Number(media.format.duration) >= 1.5, stderr);
    assert.equal(closed, true);
  } finally {
    session?.stop();
    sender?.kill('SIGTERM');
    for (const socket of [videoSocket, audioSocket]) {
      try { socket.close(); } catch {}
    }
  }
});
