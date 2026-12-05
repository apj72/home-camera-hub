import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../public/history.js', import.meta.url), 'utf8'), context);
const group = context.groupRailEvents;
const from = Date.parse('2026-01-01T00:00:00Z');
const marker = (id, minutes, cameraId = 'camera-1') => ({ id, at: new Date(from + minutes * 60000).toISOString(), cameraId });

test('spatial clustering preserves every event and keeps groups separated within each camera lane', () => {
  const markers = Array.from({ length: 120 }, (_, i) => marker(`event-${i}`, i * 5, `camera-${i % 3}`));
  const lanes = group(markers, from, from + 86400000, 960);
  const ids = [...lanes.values()].flatMap(lane => lane.flatMap(cluster => cluster.members.map(item => item.id)));
  assert.equal(ids.length, 120); assert.equal(new Set(ids).size, 120);
  for (const lane of lanes.values()) for (let i = 1; i < lane.length; i++) assert.ok(lane[i].x - lane[i - 1].x >= 48);
});

test('zooming separates dense events while simultaneous events remain individually available in a group', () => {
  const markers = Array.from({ length: 12 }, (_, i) => marker(`event-${i}`, i * 5));
  const full = group(markers, from, from + 86400000, 960).get('camera-1');
  const zoom = group(markers, from, from + 3600000, 960).get('camera-1');
  assert.ok(zoom.length > full.length); assert.equal(zoom.length, 12);
  const simultaneous = group([marker('a', 0), marker('b', 0), marker('c', 0, 'camera-2')], from, from + 3600000, 960);
  assert.equal(simultaneous.get('camera-1')[0].members.length, 2);
  assert.equal(simultaneous.get('camera-2')[0].members.length, 1);
});

test('viewport bounds exclude out-of-window events and invalid timestamps without invalid coordinates', () => {
  const lanes = group([marker('before', -1), marker('start', 0), marker('end', 60), { id: 'invalid', at: 'invalid', cameraId: 'camera-1' }], from, from + 3600000, 180);
  assert.equal(lanes.get('camera-1').length, 1);
  assert.equal(lanes.get('camera-1')[0].members[0].id, 'start');
  assert.ok(Number.isFinite(lanes.get('camera-1')[0].x));
});
