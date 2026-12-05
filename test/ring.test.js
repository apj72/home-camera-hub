import test from 'node:test';
import assert from 'node:assert/strict';
import { Subject, ReplaySubject } from 'rxjs';
import { PushNotificationAction } from 'ring-client-api';
import { RingBackend, listenForEvents } from '../src/ring.js';
import { requestHiddenInput } from '../src/prompt.js';
import { EventEmitter } from 'node:events';

const config = { durationSeconds: 1, startupTimeoutSeconds: 0.02, ffprobePath: 'ffprobe' };

test('Ring event adapter distinguishes motion and doorbell events and preserves event IDs', () => {
  const camera = { onNewNotification: new Subject() };
  const received = [];
  const subscription = listenForEvents(camera, (...args) => received.push(args));
  for (const category of [PushNotificationAction.Motion, PushNotificationAction.Ding, 'other']) camera.onNewNotification.next({ android_config: { category }, data: { event: { ding: { id: '42' } } } });
  subscription.unsubscribe();
  assert.deepEqual(received, [['motion', '42'], ['ding', '42']]);
});

test('timed-out Ring startup stops a session that arrives late', async () => {
  let stopped = false, transcoded = false;
  const camera = { id: 1, startLiveCall: async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
    return { stop: () => { stopped = true; }, startTranscoding: () => { transcoded = true; } };
  } };
  const backend = new RingBackend([camera]);
  await assert.rejects(backend.record({ id: '1' }, '/tmp/not-used.mp4', config, new AbortController().signal), /timeout/);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(stopped, true);
  assert.equal(transcoded, false);
});

test('a Ring recording waits for media validation and always closes its session', async () => {
  let stopped = false, checked = false, argumentsUsed;
  const ended = new ReplaySubject(1);
  const session = { stop: () => { stopped = true; }, onCallEnded: ended, startTranscoding: async args => { argumentsUsed = args; ended.next(); } };
  const backend = new RingBackend([{ id: 1, startLiveCall: async () => session }], { inspect: async () => { checked = true; } });
  await backend.record({ id: '1' }, '/tmp/not-used.mp4', config, new AbortController().signal);
  assert.equal(stopped, true);
  assert.equal(checked, true);
  assert.deepEqual(argumentsUsed.video, ['-vcodec', 'copy']);
  assert.ok(argumentsUsed.output.includes('+frag_keyframe+empty_moov+default_base_moof'));
});

test('shutdown cancels a pending Ring connection immediately and closes its late session', async () => {
  let stopped = false;
  const camera = { id: 1, startLiveCall: async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
    return { stop: () => { stopped = true; }, startTranscoding: () => { throw new Error('must not transcode'); } };
  } };
  const controller = new AbortController();
  const recording = new RingBackend([camera]).record({ id: '1' }, '/tmp/not-used.mp4', { ...config, startupTimeoutSeconds: 30 }, controller.signal);
  controller.abort();
  await assert.rejects(recording, /stopped/);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(stopped, true);
});

test('private prompt does not echo password and restores terminal mode', async () => {
  const input = new EventEmitter();
  input.isTTY = true; input.isRaw = false;
  input.setRawMode = value => { input.isRaw = value; };
  input.resume = () => {}; input.pause = () => {};
  let output = '';
  const pending = requestHiddenInput('Password: ', input, { write: value => { output += value; } });
  input.emit('keypress', 'private-password', {});
  input.emit('keypress', '\r', { name: 'return' });
  assert.equal(await pending, 'private-password');
  assert.equal(output, 'Password: \n');
  assert.equal(input.isRaw, false);
});

test('private prompt cancellation restores terminal mode', async () => {
  const input = new EventEmitter();
  input.isTTY = true; input.isRaw = false;
  input.setRawMode = value => { input.isRaw = value; };
  input.resume = () => {}; input.pause = () => {};
  const pending = requestHiddenInput('Password: ', input, { write: () => {} });
  input.emit('keypress', '\u0003', { name: 'c', ctrl: true });
  await assert.rejects(pending, /cancelled/);
  assert.equal(input.isRaw, false);
});

test('Ring peer connection is compatible with the patched WebRTC dependency', async () => {
  const { WeriftPeerConnection } = await import('../node_modules/ring-client-api/lib/streaming/peer-connection.js');
  const peer = new WeriftPeerConnection();
  try {
    const offer = await peer.pc.createOffer();
    assert.match(offer.sdp, /H264/);
    assert.match(offer.sdp, /opus/);
  } finally { await peer.pc.close(); peer.unsubscribe(); }
});
