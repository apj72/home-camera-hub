let historyData = null, historyMarkers = [], historyKind = 'all', historySequence = 0, historyLoading = false, historySearchTimer, historyLinkId = '';
let selectedMomentId = '', selectedGroupIds = [], railWindowStart = null, momentSequence = 0, railDrag = null;
const momentCache = new Map();
function historyTime(value) { return new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
function historyDay(value) { return new Date(value).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); }
function eventIcon(type) {
  const paths = { motion: '<circle cx="12" cy="12" r="3"/><path d="M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8M8.2 8.2a5.4 5.4 0 0 0 0 7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6"/>', person: '<circle cx="12" cy="7" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
    ding: '<path d="M5 17h14l-2-4V9a5 5 0 0 0-10 0v4l-2 4ZM10 21h4M12 2v2"/>', manual: '<rect x="3" y="6" width="12" height="13" rx="2"/><path d="m15 10 6-3v11l-6-3"/>', error: '<path d="m12 3 10 18H2L12 3ZM12 9v5M12 17v.5"/>' };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[type] || paths.motion}</svg>`;
}
function historyBounds() {
  const range = $('#history-range').value;
  let start = new Date(), end = new Date(); start.setHours(0, 0, 0, 0); end.setHours(24, 0, 0, 0);
  if (range === 'custom' && $('#filter-date').value) { start = new Date(`${$('#filter-date').value}T00:00:00`); end = new Date(start); end.setDate(end.getDate() + 1); }
  else if (range === '7d') start.setDate(start.getDate() - 6);
  else if (range === '30d') start.setDate(start.getDate() - 29);
  return { from: range === 'all' ? '' : start.toISOString(), to: end.toISOString(), bins: 24 };
}
function historyQuery() { return new URLSearchParams({ ...historyBounds(), camera: $('#filter-camera').value, type: $('#filter-event').value, availability: historyKind, q: $('#history-search').value.trim(), limit: '50' }); }
function renderTimeline() {
  if (!state || currentPage() !== 'timeline') return;
  const link = new URLSearchParams(location.hash.split('?')[1] || '').get('event');
  if (!link) historyLinkId = '';
  if (link && historyLinkId !== link) { void openHistoryLink(); return; }
  if (!historyLoading) void loadHistory();
}
async function loadHistory() {
  const sequence = ++historySequence; historyLoading = true; $('#refresh-history').disabled = true;
  try {
    const result = await api(`/api/history?${historyQuery()}`);
    if (sequence !== historySequence) return;
    historyData = result;
    historyMarkers = (result.timeline || result.entries.map(item => ({ ...item, hasVideo: Boolean(item.recording) }))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
    for (const item of result.entries) momentCache.set(item.id, item);
    if (!historyMarkers.some(item => item.id === selectedMomentId)) { selectedMomentId = historyMarkers.at(-1)?.id || ''; selectedGroupIds = []; }
    $('#history-error').hidden = true;
    renderHistorySummary(result.summary); renderTimeRail(); renderMomentPicker(); void renderSelectedMoment();
    $('#history-count').textContent = `${result.total} ${result.total === 1 ? 'event' : 'events'} · Select an icon to explore`;
    $('#history-updated').textContent = `Updated ${time(result.generatedAt)} · Local recordings and alerts received by this hub`;
  } catch (error) { if (sequence === historySequence) { $('#history-error').textContent = error.message; $('#history-error').hidden = false; } }
  finally { if (sequence === historySequence) { historyLoading = false; $('#refresh-history').disabled = false; } }
}
function renderHistorySummary(summary) {
  $('#history-summary').innerHTML = `<span><strong>${summary.recordings}</strong> recorded clips</span><span><strong>${summary.notifications}</strong> notifications</span><span class="${summary.issues ? 'has-issues' : ''}"><strong>${summary.issues}</strong> issues</span><span><strong>${duration(summary.durationSeconds)}</strong> recorded time</span>`;
}
function railBounds() {
  const buckets = historyData?.histogram || [];
  const from = Date.parse(buckets[0]?.from || historyBounds().from || new Date(Date.now() - 86400000).toISOString());
  const to = Date.parse(buckets.at(-1)?.to || historyBounds().to);
  return { from, to, span: Math.max(to - from, 1) };
}
function railWindow() {
  const bounds = railBounds(), zoom = $('#timeline-zoom').value;
  const span = zoom === 'full' ? bounds.span : Math.min(Number(zoom), bounds.span);
  const selected = historyMarkers.find(item => item.id === selectedMomentId);
  const center = selected ? Date.parse(selected.at) : bounds.to;
  const start = railWindowStart ?? center - span * .8;
  const from = Math.max(bounds.from, Math.min(start, bounds.to - span));
  return { from, to: from + span, span, bounds };
}
// Spatial grouping is per camera, retaining every event ID. Dense groups become
// individual clickable icons when zoomed; simultaneous events use the picker.
function groupRailEvents(markers, from, to, width) {
  const lanes = new Map();
  for (const marker of markers) {
    const at = Date.parse(marker.at);
    if (!Number.isFinite(at) || at < from || at >= to) continue;
    const point = 24 + (at - from) / (to - from) * Math.max(width - 48, 1);
    const lane = lanes.get(marker.cameraId) || [];
    const previous = lane.at(-1);
    if (previous && point - previous.x < 48) { previous.members.push(marker); previous.lastX = point; previous.x = (previous.firstX + point) / 2; }
    else lane.push({ x: point, firstX: point, lastX: point, members: [marker] });
    lanes.set(marker.cameraId, lane);
  }
  return lanes;
}
function renderTimeRail() {
  const host = $('#timeline-rail'), width = Math.max(180, Math.round(host.getBoundingClientRect().width));
  const window = railWindow(), rows = [...new Map(historyMarkers.map(marker => [marker.cameraId, { id: marker.cameraId, name: marker.cameraName, provider: marker.provider }])).values()];
  const rowHeight = 70, rulerHeight = 44, height = rulerHeight + Math.max(rows.length, 1) * rowHeight + 12;
  rows.sort((a, b) => { const ai = state.cameras.findIndex(camera => camera.id === a.id), bi = state.cameras.findIndex(camera => camera.id === b.id); return (ai < 0 ? Infinity : ai) - (bi < 0 ? Infinity : bi); });
  const groups = groupRailEvents(historyMarkers, window.from, window.to, width);
  $('#timeline-cameras').innerHTML = '<div class="lane-label-heading">CAMERA</div>' + rows.map(camera => `<div class="timeline-camera"><strong title="${esc(camera.name)}">${esc(camera.name)}</strong><span>${esc(providerName(camera.provider))}</span></div>`).join('');
  const intervals = [60000, 300000, 900000, 1800000, 3600000, 7200000, 10800000, 21600000, 43200000, 86400000, 172800000, 604800000];
  const interval = intervals.find(value => window.span / value <= Math.max(3, Math.floor(width / 78))) || intervals.at(-1);
  const ticks = [];
  const offset = new Date(window.from).getTimezoneOffset() * 60000;
  const firstTick = Math.ceil((window.from - offset) / interval) * interval + offset;
  for (let at = firstTick; at <= window.to; at += interval) {
    const x = 24 + (at - window.from) / window.span * Math.max(width - 48, 1);
    const label = window.span > 172800000 ? day(new Date(at).toISOString()) : at === window.bounds.to && localDay(new Date(at)) !== localDay(new Date(window.from)) ? '24:00' : time(new Date(at).toISOString());
    ticks.push(`<line class="rail-grid" x1="${x}" x2="${x}" y1="33" y2="${height - 12}"/><line class="rail-tick" x1="${x}" x2="${x}" y1="28" y2="34"/><text class="rail-tick-label" x="${x}" y="20" text-anchor="middle">${esc(label)}</text>`);
  }
  const selected = historyMarkers.find(marker => marker.id === selectedMomentId), selectedAt = selected ? Date.parse(selected.at) : null;
  let cursor = '';
  if (selectedAt !== null && selectedAt >= window.from && selectedAt < window.to) {
    const x = 24 + (selectedAt - window.from) / window.span * Math.max(width - 48, 1);
    cursor = `<line class="rail-playhead" x1="${x}" x2="${x}" y1="27" y2="${height - 12}"/><rect class="rail-playhead-label" x="${Math.max(0, Math.min(x - 28, width - 56))}" y="2" width="56" height="23" rx="5"/><text class="rail-selected-time" x="${Math.max(28, Math.min(x, width - 28))}" y="18" text-anchor="middle">${time(selected.at)}</text>`;
  }
  let visibleCount = 0;
  const tracks = rows.map((camera, row) => {
    const y = rulerHeight + row * rowHeight + rowHeight / 2;
    return `<line class="rail-lane" x1="0" x2="${width}" y1="${y}" y2="${y}"/>` + (groups.get(camera.id) || []).map(group => {
      visibleCount += group.members.length;
      const active = group.members.some(item => item.id === selectedMomentId), representative = group.members.find(item => item.id === selectedMomentId) || group.members.find(item => item.type === 'error') || group.members.at(-1);
      const ids = group.members.map(item => item.id).join(',');
      const label = group.members.length === 1 ? `${historyTime(representative.at)} · ${eventName(representative.type)} · ${camera.name}${representative.hasVideo ? ' · Video available' : ''}` : `${group.members.length} events · ${time(group.members[0].at)} to ${time(group.members.at(-1).at)} · ${camera.name} · ${[...new Set(group.members.map(item => eventName(item.type)))].join(", ")}`;
      return `<foreignObject x="${group.x - 24}" y="${y - 24}" width="48" height="48"><button xmlns="http://www.w3.org/1999/xhtml" class="rail-event type-${esc(representative.type)}${active ? ' selected' : ''}" data-rail-events="${esc(ids)}" data-rail-event="${esc(representative.id)}" aria-label="${esc(label)}" title="${esc(label)}" aria-pressed="${active}">${eventIcon(representative.type)}${group.members.length > 1 ? `<span class="rail-group-count">${group.members.length}</span>` : representative.hasVideo ? '<span class="rail-video-dot" aria-label="Video available"></span>' : ''}</button></foreignObject>`;
    }).join('');
  }).join('');
  const vacant = visibleCount ? '' : `<text class="rail-empty" x="${width / 2}" y="${rulerHeight + 42}" text-anchor="middle">${historyMarkers.length ? 'No events in this interval' : 'No events in this range'}</text>`;
  host.innerHTML = `<svg class="rail-canvas" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" role="group" aria-label="Events placed along a horizontal time scale">${ticks.join('')}${cursor}${tracks}${vacant}</svg>`;
  $('#rail-earlier').disabled = window.from <= window.bounds.from; $('#rail-later').disabled = window.to >= window.bounds.to;
  const sameDay = localDay(new Date(window.bounds.from)) === localDay(new Date(window.bounds.to - 1));
  $('#rail-date-label').textContent = sameDay ? historyDay(new Date(window.bounds.from).toISOString()) : `${day(new Date(window.bounds.from).toISOString())} to ${day(new Date(window.bounds.to - 1).toISOString())}`;
  const endLabel = localDay(new Date(window.from)) !== localDay(new Date(window.to)) && time(new Date(window.to).toISOString()) === '00:00' && window.span <= 86400000 ? '24:00' : time(new Date(window.to).toISOString());
  $('#rail-window-label').textContent = `${time(new Date(window.from).toISOString())}–${endLabel} · ${visibleCount} ${visibleCount === 1 ? 'event' : 'events'} in view`;
}
function renderMomentPicker() {
  const items = selectedGroupIds.map(id => historyMarkers.find(marker => marker.id === id)).filter(Boolean);
  $('#moment-picker').hidden = items.length < 2;
  if (items.length < 2) { $('#moment-picker').innerHTML = ''; return; }
  $('#moment-picker').innerHTML = `<div class="moment-picker-label">${items.length} events in this group<span>Select an event, or zoom in on the rail.</span></div><div class="moment-picker-options">${items.map(item => `<button class="moment-choice type-${esc(item.type)}${item.id === selectedMomentId ? ' selected' : ''}" data-moment-pick="${esc(item.id)}" aria-pressed="${item.id === selectedMomentId}">${eventIcon(item.type)}<span><strong>${historyTime(item.at)}</strong><small>${esc(eventName(item.type))}</small></span>${item.hasVideo ? '<span class="moment-choice-video">Video</span>' : ''}</button>`).join('')}</div>`;
}
async function selectMoment(id, groupIds = null, center = false) {
  if (!historyMarkers.some(marker => marker.id === id)) return;
  selectedMomentId = id;
  if (groupIds) selectedGroupIds = groupIds;
  const window = railWindow(), at = Date.parse(historyMarkers.find(marker => marker.id === id).at);
  if (center || at < window.from || at >= window.to) railWindowStart = at - window.span / 2;
  renderTimeRail(); renderMomentPicker(); await renderSelectedMoment();
}
async function renderSelectedMoment() {
  const id = selectedMomentId, sequence = ++momentSequence, index = historyMarkers.findIndex(marker => marker.id === id);
  $('#moment-previous').disabled = index <= 0; $('#moment-next').disabled = index < 0 || index >= historyMarkers.length - 1;
  $('#moment-position').textContent = index >= 0 ? `${index + 1} of ${historyMarkers.length}` : '';
  if (!id) { $('#moment-heading').textContent = 'No moment selected'; $('#moment-pane').innerHTML = empty('No activity found', 'Choose another date or adjust the filters to explore your history.'); return; }
  $('#moment-heading').textContent = historyTime(historyMarkers[index].at);
  try {
    const item = momentCache.get(id) || await api(`/api/history/${encodeURIComponent(id)}`);
    if (sequence !== momentSequence || selectedMomentId !== id) return;
    momentCache.set(id, item);
    const clip = item.recording, status = item.kind === 'issue' ? 'Recording issue' : clip ? 'Recording available' : 'Notification only';
    const preview = clip ? `<button class="moment-preview" data-play="${clip.id}" aria-label="Play recording from ${esc(item.cameraName)}"><img src="${clip.thumbnailUrl}" alt="Recording from ${esc(item.cameraName)}"><span class="moment-preview-shade"></span><span class="moment-preview-top">${esc(day(item.at))} · ${historyTime(item.at)}</span><span class="moment-play">${eventIcon('manual')}<span>Play recording</span></span><span class="moment-preview-bottom">${esc(item.cameraName)}<small>${duration(clip.duration)}${clip.audio ? ' · Audio' : ''}</small></span></button>` : `<div class="moment-preview moment-no-video type-${esc(item.type)}">${eventIcon(item.type)}<strong>${item.kind === 'issue' ? 'Recording needs attention' : 'An alert without a recording'}</strong><p>${item.kind === 'issue' ? 'The alert is saved so you can investigate what happened.' : 'This notification has no linked video in your local library.'}</p></div>`;
    $('#moment-pane').innerHTML = `<article class="moment-detail" data-moment-id="${esc(item.id)}">${preview}<div class="moment-detail-content"><div class="moment-detail-tags"><span class="moment-status ${item.kind === 'issue' ? 'issue' : clip ? 'video' : 'alert'}">${status}</span><span>${esc(providerName(item.provider))}</span></div><h2>${esc(eventName(item.type))}</h2><p class="moment-camera">${esc(item.cameraName)}${item.location ? ` <span>· ${esc(item.location)}</span>` : ''}</p><dl class="moment-facts"><div><dt>Date &amp; time</dt><dd>${day(item.at)} · ${historyTime(item.at)}</dd></div><div><dt>${clip ? 'Video length' : 'Event type'}</dt><dd>${clip ? duration(clip.duration) : esc(eventName(item.type))}</dd></div>${clip ? `<div><dt>Picture</dt><dd>${clip.width && clip.height ? `${clip.width} × ${clip.height}` : 'Resolution not available'}</dd></div><div><dt>File &amp; audio</dt><dd>${bytes(clip.bytes)} · ${clip.audio ? 'Audio included' : 'No audio'}</dd></div>` : ''}</dl>${aiObservation(item.ai)}${item.message ? `<p class="moment-message">${esc(item.message)}</p>` : ''}${clip && item.notifications.length ? `<details class="moment-notifications"><summary>${item.notifications.length} linked ${item.notifications.length === 1 ? 'alert' : 'alerts'}</summary><ul>${item.notifications.map(notice => `<li>${historyTime(notice.at)} · ${esc(eventName(notice.type))}${notice.message ? ` · ${esc(notice.message)}` : ''}</li>`).join('')}</ul></details>` : ''}<div class="moment-actions">${clip ? `<button class="button primary" data-play="${clip.id}">Play video</button><a class="button secondary" href="${clip.videoUrl}?download=1" download>Download</a>` : `<button class="button secondary" data-history-camera="${esc(item.cameraId)}">View this camera</button>`}<button class="button secondary" data-history-link="${esc(item.id)}">Copy event link</button></div><button class="text-button moment-zoom" id="zoom-to-moment">Zoom to this moment</button></div></article>`;
  } catch (error) { if (sequence === momentSequence) $('#moment-pane').innerHTML = empty('This moment is unavailable', error.message); }
}
async function openHistoryLink() {
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('event');
  if (!id || historyLinkId === id) return;
  historyLinkId = id; ++historySequence;
  try {
    const item = await api(`/api/history/${encodeURIComponent(id)}`); momentCache.set(id, item);
    $('#filter-date').value = localDay(item.at); $('#history-range').value = 'custom'; $('#filter-camera').value = '';
    $('#filter-event').value = ''; $('#history-search').value = ''; historyKind = 'all';
    document.querySelectorAll('[data-history-kind]').forEach(button => button.classList.toggle('selected', button.dataset.historyKind === 'all'));
    selectedMomentId = id; selectedGroupIds = []; railWindowStart = null; await loadHistory();
  } catch (error) { historyLoading = false; $('#refresh-history').disabled = false; $('#moment-pane').innerHTML = empty('Linked event is unavailable', error.message); }
}
function initializeHistory() {
  $('#filter-date').value = localDay(new Date());
  $('#timeline-legend').innerHTML = [['motion', 'Motion'], ['person', 'Person'], ['ding', 'Doorbell'], ['manual', 'Video'], ['error', 'Issue']].map(([type, name]) => `<span class="type-${type}">${eventIcon(type)}${name}</span>`).join('');
  const reload = () => { selectedMomentId = ''; selectedGroupIds = []; railWindowStart = null; void loadHistory(); };
  $('#filter-camera').addEventListener('change', reload); $('#filter-event').addEventListener('change', reload);
  $('#filter-date').addEventListener('change', () => { if ($('#filter-date').value) $('#history-range').value = 'custom'; reload(); });
  $('#history-range').addEventListener('change', () => { $('#filter-date').value = ['today', 'custom'].includes($('#history-range').value) ? localDay(new Date()) : ''; reload(); });
  $('#history-search').addEventListener('input', () => { clearTimeout(historySearchTimer); historySearchTimer = setTimeout(reload, 250); });
  $('#refresh-history').addEventListener('click', () => { void loadHistory(); });
  $('#timeline-zoom').addEventListener('change', () => { railWindowStart = null; renderTimeRail(); });
  for (const [selector, direction] of [['#rail-earlier', -1], ['#rail-later', 1]]) $(selector).addEventListener('click', () => { const window = railWindow(); railWindowStart = window.from + direction * window.span * .75; renderTimeRail(); });
  for (const [selector, direction] of [['#moment-previous', -1], ['#moment-next', 1]]) $(selector).addEventListener('click', () => { const index = historyMarkers.findIndex(marker => marker.id === selectedMomentId); const next = historyMarkers[index + direction]; if (next) void selectMoment(next.id, []); });
  $('#history-toggle-filters').addEventListener('click', event => { const open = $('#history-extra-filters').hidden; $('#history-extra-filters').hidden = !open; event.currentTarget.setAttribute('aria-expanded', String(open)); });
  $('#clear-filters').addEventListener('click', () => { $('#filter-camera').value = ''; $('#filter-event').value = ''; $('#history-range').value = 'today'; $('#filter-date').value = localDay(new Date()); $('#history-search').value = ''; $('#timeline-zoom').value = '21600000'; historyKind = 'all'; document.querySelectorAll('[data-history-kind]').forEach(button => button.classList.toggle('selected', button.dataset.historyKind === 'all')); reload(); });
  document.addEventListener('click', async event => {
    const target = event.target.closest('button'); if (!target) return;
    if (target.dataset.railEvents) { const ids = target.dataset.railEvents.split(','); void selectMoment(target.dataset.railEvent, ids); }
    if (target.dataset.momentPick) void selectMoment(target.dataset.momentPick);
    if (target.dataset.historyKind) { historyKind = target.dataset.historyKind; document.querySelectorAll('[data-history-kind]').forEach(button => button.classList.toggle('selected', button === target)); reload(); }
    if (target.dataset.historyCamera !== undefined) { $('#filter-camera').value = target.dataset.historyCamera; reload(); }
    if (target.dataset.historyLink) { const link = `${location.origin}/#timeline?event=${encodeURIComponent(target.dataset.historyLink)}`; try { await navigator.clipboard.writeText(link); notify('Event link copied.'); } catch { notify(`Copy this event link: ${link}`); } }
    if (target.id === 'zoom-to-moment') { $('#timeline-zoom').value = '3600000'; railWindowStart = null; renderTimeRail(); }
  });
  $('#timeline-rail').addEventListener('keydown', event => { if (!event.target.closest('.rail-event') || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return; event.preventDefault(); const index = historyMarkers.findIndex(marker => marker.id === selectedMomentId); const next = historyMarkers[index + (event.key === 'ArrowRight' ? 1 : -1)]; if (next) void selectMoment(next.id, []).then(() => $('#timeline-rail .rail-event[aria-pressed="true"]')?.focus({ preventScroll: true })); });
  const rail = $('#timeline-rail');
  rail.addEventListener('pointerdown', event => { if (event.button !== 0 || event.target.closest('button') || $('#timeline-zoom').value === 'full') return; railDrag = { x: event.clientX, window: railWindow() }; rail.setPointerCapture(event.pointerId); rail.classList.add('dragging'); });
  rail.addEventListener('pointermove', event => { if (!railDrag) return; railWindowStart = railDrag.window.from - (event.clientX - railDrag.x) / Math.max(rail.clientWidth - 48, 1) * railDrag.window.span; renderTimeRail(); });
  const finishDrag = () => { railDrag = null; rail.classList.remove('dragging'); }; rail.addEventListener('pointerup', finishDrag); rail.addEventListener('pointercancel', finishDrag);
  new ResizeObserver(() => { if (historyData && currentPage() === 'timeline') renderTimeRail(); }).observe(rail);
}
