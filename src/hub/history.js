// A public history item is constructed explicitly: filesystem paths, provider
// payloads, source event IDs and credentials must never be copied to the API.
const eventTypes = new Set(['motion', 'person', 'ding', 'manual', 'error']);
const invalid = message => Object.assign(new Error(message), { status: 400 });
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
function cameraFor(recording, cameras) {
  return cameras.find(camera => String(camera.provider === 'ring' ? camera.providerId : camera.id) === String(recording.cameraId));
}
function publicRecording(recording) {
  return { id: recording.id, duration: Number(recording.duration) || 0, width: recording.width || null, height: recording.height || null,
    audio: Boolean(recording.audio), bytes: Number(recording.bytes) || 0,
    videoUrl: `/api/recordings/${recording.id}/video`, thumbnailUrl: `/api/recordings/${recording.id}/thumbnail` };
}
function cameraFields(camera, fallback = '') {
  return { cameraId: camera?.id || '', cameraName: camera?.name || fallback || 'Unassigned camera',
    location: camera?.location || '', provider: camera?.provider || 'unknown' };
}
export function buildHistory({ cameras, recordings, events }) {
  const items = [], bySource = new Map();
  for (const recording of recordings) {
    if (!timestamp(recording.at)) continue;
    const camera = cameraFor(recording, cameras);
    const item = { id: `clip-${recording.id}`, at: new Date(recording.at).toISOString(), ...cameraFields(camera, recording.cameraName),
      type: eventTypes.has(recording.trigger) ? recording.trigger : 'manual', kind: 'recording', message: '',
      notifications: [], recording: publicRecording(recording) };
    items.push(item);
    if (recording.sourceEventId && camera) bySource.set(`${camera.id}:${recording.sourceEventId}`, item);
  }
  const seen = new Set();
  for (const event of events) {
    if (!timestamp(event.at) || !eventTypes.has(event.type)) continue;
    const key = `${event.cameraId}:${event.type}:${event.sourceId || event.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const notice = { id: event.id, type: event.type, at: new Date(event.at).toISOString(), message: typeof event.message === 'string' ? event.message.slice(0, 300) : '' };
    const linked = event.sourceId && event.type !== 'error' ? bySource.get(`${event.cameraId}:${event.sourceId}`) : null;
    if (linked) {
      linked.notifications.push(notice);
      if (event.type === 'person') linked.type = 'person';
      continue;
    }
    items.push({ id: `alert-${event.id}`, at: notice.at, ...cameraFields(cameras.find(camera => camera.id === event.cameraId)),
      type: event.type, kind: event.type === 'error' ? 'issue' : 'notification', message: notice.message,
      notifications: [notice], recording: null });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}
function parseTime(value, name) {
  if (!value) return null;
  if (!timestamp(value)) throw invalid(`Invalid ${name} timestamp.`);
  return Date.parse(value);
}
export function queryHistory(items, query = {}, now = Date.now()) {
  const camera = query.camera || '', type = query.type || '', availability = query.availability || 'all';
  if (type && !eventTypes.has(type)) throw invalid('Invalid event type.');
  if (!['all', 'video', 'alerts', 'issues'].includes(availability)) throw invalid('Invalid history filter.');
  if (query.q && (typeof query.q !== 'string' || query.q.length > 120)) throw invalid('Search must be no more than 120 characters.');
  const from = parseTime(query.from, 'start'), to = parseTime(query.to, 'end');
  if (from !== null && to !== null && to <= from) throw invalid('End must be after start.');
  const focusFrom = parseTime(query.focusFrom, 'focus start'), focusTo = parseTime(query.focusTo, 'focus end');
  if ((focusFrom === null) !== (focusTo === null) || (focusFrom !== null && focusTo <= focusFrom)) throw invalid('Invalid selected time window.');
  const limit = Number(query.limit ?? 50), bins = Number(query.bins ?? 24);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('History page size must be between 1 and 100.');
  if (!Number.isInteger(bins) || bins < 1 || bins > 48) throw invalid('Invalid chart bucket count.');
  const search = (query.q || '').trim().toLowerCase();
  const matches = items.filter(item => {
    const at = Date.parse(item.at);
    return (!camera || item.cameraId === camera) && (!type || item.type === type || item.notifications.some(notice => notice.type === type)) &&
      (from === null || at >= from) && (to === null || at < to) &&
      (availability === 'all' || (availability === 'video' && item.recording) || (availability === 'alerts' && item.notifications.length) || (availability === 'issues' && item.kind === 'issue')) &&
      (!search || `${item.cameraName} ${item.location} ${item.provider} ${item.type} ${item.message} ${item.ai?.result?.summary || ''} ${(item.ai?.result?.objects || []).join(' ')} ${(item.ai?.result?.conditions || []).join(' ')}`.toLowerCase().includes(search));
  });
  const chartFrom = from ?? (matches.length ? matches.reduce((earliest, item) => Math.min(earliest, Date.parse(item.at)), Infinity) : now - 86400000);
  const chartTo = Math.max(to ?? now, chartFrom + 1);
  const histogram = Array.from({ length: bins }, (_, index) => ({ from: new Date(chartFrom + (chartTo - chartFrom) * index / bins).toISOString(),
    to: new Date(chartFrom + (chartTo - chartFrom) * (index + 1) / bins).toISOString(), total: 0, recordings: 0, alerts: 0, issues: 0 }));
  for (const item of matches) {
    const bucket = histogram[Math.min(bins - 1, Math.floor((Date.parse(item.at) - chartFrom) / (chartTo - chartFrom) * bins))];
    bucket.total++;
    if (item.recording) bucket.recordings++;
    else if (item.kind === 'issue') bucket.issues++;
    else bucket.alerts++;
  }
  const focused = matches.filter(item => focusFrom === null || (Date.parse(item.at) >= focusFrom && Date.parse(item.at) < focusTo));
  const summary = { entries: focused.length, recordings: focused.filter(item => item.recording).length,
    notifications: focused.reduce((sum, item) => sum + item.notifications.filter(notice => notice.type !== 'error').length, 0),
    issues: focused.filter(item => item.kind === 'issue').length,
    durationSeconds: focused.reduce((sum, item) => sum + (item.recording?.duration || 0), 0) };
  let remaining = focused;
  if (query.cursor) {
    let cursor;
    if (typeof query.cursor !== 'string' || query.cursor.length > 600) throw invalid('Invalid history cursor.');
    try { cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString()); } catch { throw invalid('Invalid history cursor.'); }
    if (!cursor || !timestamp(cursor.at) || typeof cursor.id !== 'string' || cursor.id.length > 100) throw invalid('Invalid history cursor.');
    remaining = focused.filter(item => item.at < cursor.at || (item.at === cursor.at && item.id.localeCompare(cursor.id) > 0));
  }
  const entries = remaining.slice(0, limit), last = entries.at(-1);
  const nextCursor = remaining.length > limit ? Buffer.from(JSON.stringify({ at: last.at, id: last.id })).toString('base64url') : null;
  const timeline = focused.map(item => ({ id: item.id, at: item.at, cameraId: item.cameraId, cameraName: item.cameraName,
    provider: item.provider, type: item.type, kind: item.kind, hasVideo: Boolean(item.recording) }));
  return { entries, timeline, total: focused.length, overallTotal: matches.length, summary, histogram, nextCursor, generatedAt: new Date(now).toISOString() };
}
