import { RTCPeerConnection, RTCRtpCodecParameters } from 'werift';
import { Subject, ReplaySubject } from 'rxjs';
import { StreamingSession } from 'ring-client-api/streaming/streaming-session';
import { RingBackend } from '../ring.js';
import { recordRtsp } from './rtsp.js';

// The same tested RTP -> FFmpeg pipeline used for Ring, with Google's own
// WebRTC signaling. No microphone/speaker audio is sent to the camera.
export class NestBackend {
  source = 'nest-live-view';
  constructor(provider) { this.provider = provider; }
  async record(camera, file, config, signal) {
    const provider = this.provider;
    const device = provider.devices.find(device => device.name === camera.providerId);
    const protocols = device?.traits?.['sdm.devices.traits.CameraLiveStream']?.supportedProtocols || [];
    if (protocols.includes('RTSP') && !protocols.includes('WEB_RTC')) {
      const stream = await provider.execute(camera.providerId, 'GenerateRtspStream', {});
      try { await recordRtsp(stream.streamUrls.rtspUrl, file, config, signal); }
      finally { await provider.execute(camera.providerId, 'StopRtspStream', { streamExtensionToken: stream.streamExtensionToken }).catch(() => {}); }
      return;
    }
    let pc, result, ended = false;
    const connection = {
      onAudioRtp: new Subject(), onVideoRtp: new Subject(), onCallAnswered: new ReplaySubject(1),
      onCallEnded: new ReplaySubject(1), onError: new Subject(),
      requestKeyFrame() {
        for (const transceiver of pc?.getTransceivers?.() || []) if (transceiver.kind === 'video' && transceiver.receiver?.track?.ssrc) {
          void transceiver.receiver.sendRtcpPLI(transceiver.receiver.track.ssrc).catch(() => {});
        }
      },
      stop() { if (ended) return; ended = true; this.onCallEnded.next(); void pc?.close().catch(() => {}); },
    };
    const fakeCamera = { id: camera.id, name: camera.name, startLiveCall: async () => {
      if (ended || signal.aborted) throw new Error('Nest recording stopped.');
      pc = new RTCPeerConnection({ codecs: {
        audio: [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2 })],
        video: [new RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000,
          parameters: 'packetization-mode=1;profile-level-id=42e01f;level-asymmetry-allowed=1', rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }] })],
      }, iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      for (const kind of ['audio', 'video']) {
        const transceiver = pc.addTransceiver(kind, { direction: 'recvonly' });
        transceiver.onTrack.subscribe(track => track.onReceiveRtp.subscribe(packet => connection[kind === 'audio' ? 'onAudioRtp' : 'onVideoRtp'].next(packet)));
      }
      pc.createDataChannel('dataSendChannel');
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (ended || signal.aborted) throw new Error('Nest recording stopped.');
      result = await provider.startStream(camera.providerId, pc.localDescription?.sdp || offer.sdp);
      if (ended || signal.aborted) {
        await provider.stopStream(camera.providerId, result.mediaSessionId).catch(() => {});
        throw new Error('Nest recording stopped.');
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: result.answerSdp });
      connection.onCallAnswered.next(result.answerSdp);
      return new StreamingSession(fakeCamera, connection);
    } };
    try { await new RingBackend([fakeCamera]).record({ ...camera, id: camera.id }, file, config, signal); }
    finally {
      connection.stop();
      await pc?.close().catch(() => {});
      if (result?.mediaSessionId) await provider.stopStream(camera.providerId, result.mediaSessionId).catch(() => {});
    }
  }
}
