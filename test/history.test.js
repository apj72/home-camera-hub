import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHistory, queryHistory } from '../src/hub/history.js';
const cameras = [{ id: 'ring-1', provider: 'ring', providerId: '1', name: 'Entrance', location: 'Outside' }, { id: 'nest-1', provider: 'nest', providerId: 'device-nest', name: 'Studio', location: 'Inside' }];
const clip = (id = 'a'.repeat(24), extra = {}) => ({ id, cameraId: '1', cameraName: 'Old name', at: '2026-01-02T10:00:00.000Z', trigger: 'motion', duration: 30, width: 1920, height: 1080, audio: true, bytes: 500000, file: '/private/footage/video.mp4', ...extra });
const alert = (id = 'notice-1', extra = {}) => ({ id, cameraId: 'ring-1', type: 'motion', at: '2026-01-02T10:00:00.000Z', ...extra });

test('history links exact source references without exposing paths or provider payloads', () => {
  const items = buildHistory({ cameras, recordings: [clip(undefined, { sourceEventId: 'private-source-id', password: 'secret-password' })], events: [alert(undefined, { sourceId: 'private-source-id', payload: { secret: true } })] });
  assert.equal(items.length, 1);
  assert.equal(items[0].notifications.length, 1);
  assert.equal(items[0].cameraName, 'Entrance');
  assert.equal(items[0].recording.videoUrl, `/api/recordings/${'a'.repeat(24)}/video`);
  for (const secret of ['/private/footage', 'private-source-id', 'secret-password', 'payload']) assert.ok(!JSON.stringify(items).includes(secret));
});

test('legacy alerts stay separate, duplicates are suppressed, and expired clips leave readable notifications', () => {
  const event = alert();
  const items = buildHistory({ cameras, recordings: [clip()], events: [event, event, alert('issue', { type: 'error', message: 'Recording failed.' })] });
  assert.equal(items.length, 3);
  assert.equal(items.find(item => item.id === 'alert-notice-1').recording, null);
  assert.equal(items.find(item => item.id === 'alert-issue').kind, 'issue');
  const retained = buildHistory({ cameras, recordings: [], events: [event] });
  assert.equal(retained[0].kind, 'notification');
  assert.equal(retained[0].recording, null);
});

test('source references are scoped to a camera, and Nest person alerts enrich a motion recording', () => {
  const items = buildHistory({ cameras, recordings: [clip(undefined, { cameraId: 'nest-1', sourceEventId: 'shared-id' })],
    events: [alert('wrong-camera', { sourceId: 'shared-id' }), alert('person', { cameraId: 'nest-1', type: 'person', sourceId: 'shared-id' })] });
  assert.equal(items.length, 2);
  assert.equal(items.find(item => item.recording).type, 'person');
  assert.equal(items.find(item => item.id === 'alert-wrong-camera').recording, null);
});

test('history filters apply date boundaries, camera, event, search and recording availability consistently', () => {
  const items = buildHistory({ cameras, recordings: [clip(), clip('b'.repeat(24), { cameraId: 'nest-1', at: '2026-01-03T00:00:00.000Z', trigger: 'manual' })],
    events: [alert('issue', { type: 'error', message: 'Recording failed.' })] });
  const query = { from: '2026-01-02T00:00:00.000Z', to: '2026-01-03T00:00:00.000Z' };
  const result = queryHistory(items, query);
  assert.equal(result.total, 2);
  assert.equal(result.summary.recordings, 1);
  assert.equal(result.summary.issues, 1);
  assert.equal(result.histogram.reduce((sum, bucket) => sum + bucket.total, 0), 2);
  assert.equal(queryHistory(items, { ...query, availability: 'video' }).total, 1);
  assert.equal(queryHistory(items, { ...query, q: 'failed' }).total, 1);
  assert.equal(queryHistory(items, { camera: 'nest-1', type: 'manual', q: 'studio' }).total, 1);
  assert.equal(queryHistory(items, { ...query, availability: 'alerts' }).total, 1);
});

test('cursor pagination survives newly arriving events and equal timestamps without duplicates', () => {
  const items = buildHistory({ cameras, recordings: Array.from({ length: 5 }, (_, i) => clip(String(i).padStart(24, '0'))), events: [] });
  const first = queryHistory(items, { limit: 2 });
  assert.ok(first.nextCursor);
  const newEvent = buildHistory({ cameras, recordings: [], events: [alert('new', { at: '2026-01-03T00:00:00.000Z' })] });
  const second = queryHistory([...newEvent, ...items], { limit: 2, cursor: first.nextCursor });
  const third = queryHistory(items, { limit: 2, cursor: second.nextCursor });
  const ids = [...first.entries, ...second.entries, ...third.entries].map(item => item.id);
  assert.equal(ids.length, 5); assert.equal(new Set(ids).size, 5); assert.equal(third.nextCursor, null);
});

test('chart focus narrows entries but keeps the full-range activity chart', () => {
  const items = buildHistory({ cameras, recordings: [clip(), clip('b'.repeat(24), { at: '2026-01-02T11:00:00.000Z' })], events: [] });
  const result = queryHistory(items, { from: '2026-01-02T00:00:00Z', to: '2026-01-03T00:00:00Z', focusFrom: '2026-01-02T10:00:00Z', focusTo: '2026-01-02T11:00:00Z' });
  assert.equal(result.total, 1); assert.equal(result.overallTotal, 2);
  assert.equal(result.histogram.reduce((sum, bucket) => sum + bucket.total, 0), 2);
});

test('invalid filters and cursors are rejected and malformed records are skipped', () => {
  const invalids = [{ limit: 1000 }, { bins: 0 }, { type: 'unknown' }, { availability: 'unknown' }, { from: 'invalid' }, { from: '2026-01-03', to: '2026-01-02' }, { cursor: 'invalid' }, { cursor: Buffer.from('{}').toString('base64url') }, { q: 'a'.repeat(121) }, { focusFrom: '2026-01-02' }];
  for (const query of invalids) assert.throws(() => queryHistory([], query), error => error.status === 400);
  assert.deepEqual(buildHistory({ cameras, recordings: [clip(undefined, { at: 'invalid' })], events: [alert(undefined, { at: 'invalid' })] }), []);
});

test('the horizontal rail receives every matching event independently of detail pagination', () => {
  const items = buildHistory({ cameras, recordings: Array.from({ length: 75 }, (_, i) => clip(String(i).padStart(24, '0'))), events: [] });
  const result = queryHistory(items, { limit: 2 });
  assert.equal(result.entries.length, 2); assert.equal(result.timeline.length, 75);
  assert.equal(new Set(result.timeline.map(item => item.id)).size, 75);
  assert.equal(result.timeline[0].hasVideo, true);
  assert.equal(result.timeline[0].recording, undefined);
  assert.ok(!JSON.stringify(result.timeline).includes('/private/footage'));
});
