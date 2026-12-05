let historyData = null, historyEntries = [], historyFocus = null, historyKind = 'all', historySequence = 0, historyLoading = false, historySearchTimer, historyLinkId = '';
function historyTime(value) { return new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
function historyDay(value) { return new Date(value).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); }
function historyBounds() {
  const range = $('#history-range').value;
  let start = new Date(), end = new Date();
  start.setHours(0, 0, 0, 0); end.setHours(24, 0, 0, 0);
  if (range === 'custom' && $('#filter-date').value) { start = new Date(`${$('#filter-date').value}T00:00:00`); end = new Date(start); end.setDate(end.getDate() + 1); }
  else if (range === '7d') start.setDate(start.getDate() - 6);
  else if (range === '30d') start.setDate(start.getDate() - 29);
  return { from: range === 'all' ? '' : start.toISOString(), to: end.toISOString(), bins: range === '7d' ? 7 : range === '30d' || range === 'all' ? 30 : 24 };
}
function historyQuery(cursor = '') {
  const params = new URLSearchParams({ ...historyBounds(), camera: $('#filter-camera').value, type: $('#filter-event').value,
    availability: historyKind, q: $('#history-search').value.trim(), limit: '50' });
  if (historyFocus) { params.set('focusFrom', historyFocus.from); params.set('focusTo', historyFocus.to); }
  if (cursor) params.set('cursor', cursor);
  return params;
}
function renderTimeline() {
  if (state && currentPage() === 'timeline') {
    // Keep a reader's expanded pages in place during the overview's poll.
    if (!historyLoading && historyEntries.length <= 50) void loadHistory();
    void openHistoryLink();
  }
}
async function loadHistory(append = false) {
  if (append && (!historyData?.nextCursor || historyLoading)) return;
  const sequence = ++historySequence;
  historyLoading = true;
  $('#refresh-history').disabled = true; $('#history-more').disabled = true;
  try {
    const result = await api(`/api/history?${historyQuery(append ? historyData.nextCursor : '')}`);
    if (sequence !== historySequence) return;
    historyData = result;
    historyEntries = append ? [...new Map([...historyEntries, ...result.entries].map(entry => [entry.id, entry])).values()] : result.entries;
    $('#history-error').hidden = true;
    renderHistorySummary(result.summary);
    renderHistoryChart(result.histogram);
    renderHistoryEntries();
    $('#history-more').hidden = !result.nextCursor;
    $('#history-count').textContent = `${historyEntries.length} of ${result.total} ${result.total === 1 ? 'entry' : 'entries'}${historyFocus ? ' in selected time block' : ' in this range'}`;
    $('#history-updated').textContent = `Newest first · Updated ${time(result.generatedAt)}`;
  } catch (error) {
    if (sequence !== historySequence) return;
    $('#history-error').textContent = error.message;
    $('#history-error').hidden = false;
    if (!historyData) $('#timeline-list').innerHTML = empty('History could not be loaded', 'Use Refresh history to try again.');
  } finally {
    if (sequence === historySequence) { historyLoading = false; $('#refresh-history').disabled = false; $('#history-more').disabled = false; }
  }
}
function renderHistorySummary(summary) {
  const rows = [['Recorded clips', summary.recordings, 'Available to play on this Mac', 'video'], ['Notifications', summary.notifications, 'Motion, person and doorbell alerts', 'alert'],
    ['Recording issues', summary.issues, 'Events that need attention', 'issue'], ['Recorded time', duration(summary.durationSeconds), 'Total video in the selected range', 'duration']];
  $('#history-summary').innerHTML = rows.map(([label, value, note, kind]) => `<div class="history-stat ${kind}"><span>${esc(label)}</span><strong>${esc(value)}</strong><p>${esc(note)}</p></div>`).join('');
}
function renderHistoryChart(histogram) {
  const peak = Math.max(1, ...histogram.map(bucket => bucket.total));
  const longRange = ['7d', '30d', 'all'].includes($('#history-range').value);
  $('#history-chart').innerHTML = histogram.map((bucket, index) => {
    const label = `${longRange ? `${day(bucket.from)} ` : ''}${time(bucket.from)}–${time(bucket.to)}: ${bucket.recordings} videos, ${bucket.alerts} alerts without video, ${bucket.issues} issues`;
    let baseline = 100;
    const bars = ['recordings', 'alerts', 'issues'].map(kind => { const height = bucket[kind] / peak * 100; baseline -= height; return height ? `<rect class="history-bar ${kind}" x="0" y="${baseline}" width="16" height="${height}" rx="1"/>` : ''; }).join('');
    return `<button class="history-bucket${historyFocus?.from === bucket.from ? ' selected' : ''}${bucket.total ? ' has-activity' : ''}" data-history-bucket="${index}" aria-label="${esc(label)}" title="${esc(label)}" ${bucket.total ? '' : 'disabled'}><svg class="history-bar-stack" viewBox="0 0 16 100" preserveAspectRatio="none" aria-hidden="true">${bars || '<rect class="history-bar empty-bar" x="0" y="99" width="16" height="1"/>'}</svg><span class="bucket-count">${bucket.total || ''}</span></button>`;
  }).join('');
  const ticks = [...new Set([0, Math.floor(histogram.length / 4), Math.floor(histogram.length / 2), Math.floor(histogram.length * 3 / 4), histogram.length - 1])];
  const showHours = longRange && Date.parse(histogram[0].to) - Date.parse(histogram[0].from) < 86400000;
  $('#history-axis').innerHTML = ticks.map(index => `<span>${esc(longRange ? day(histogram[index].from) : time(histogram[index].from))}${showHours ? `<small>${time(histogram[index].from)}</small>` : ''}</span>`).join('');
  $('#history-focus').hidden = !historyFocus;
  $('#history-focus-label').textContent = historyFocus ? `${day(historyFocus.from)} · ${time(historyFocus.from)} to ${time(historyFocus.to)}` : '';
}
function historyCard(entry) {
  const clip = entry.recording;
  const issue = entry.kind === 'issue';
  const label = issue ? 'Recording issue' : clip ? 'Video saved' : 'Notification';
  const icon = issue ? '!' : clip ? '▶' : '◉';
  const detail = clip ? `${duration(clip.duration)} · ${clip.width && clip.height ? `${clip.width} × ${clip.height} · ` : ''}${clip.audio ? 'Audio · ' : ''}${bytes(clip.bytes)}` : 'No linked video';
  return `<article class="history-event ${entry.kind}" data-history-id="${esc(entry.id)}">
    <div class="history-event-time"><time datetime="${esc(entry.at)}">${historyTime(entry.at)}</time><span class="history-rail-icon" aria-hidden="true">${icon}</span></div>
    <div class="history-event-body">${clip ? `<button class="history-thumbnail" data-play="${clip.id}" aria-label="Play ${esc(entry.cameraName)} recording"><img src="${clip.thumbnailUrl}" alt="Recorded view from ${esc(entry.cameraName)}" loading="lazy"><span>${duration(clip.duration)}</span></button>` : `<div class="history-no-video ${issue ? 'issue' : ''}" aria-hidden="true">${icon}</div>`}
    <div class="history-event-info"><div class="history-event-tags"><span class="history-status ${issue ? 'issue' : clip ? 'video' : 'alert'}">${label}</span><span class="history-provider">${esc(providerName(entry.provider))}</span></div><h3>${esc(eventName(entry.type))}</h3><p class="history-camera">${esc(entry.cameraName)}${entry.location ? ` <span>· ${esc(entry.location)}</span>` : ''}</p><p class="history-metadata">${esc(detail)}${clip && entry.notifications.length ? ` · ${entry.notifications.length} linked ${entry.notifications.length === 1 ? 'alert' : 'alerts'}` : ''}</p>${entry.message ? `<p class="history-message">${esc(entry.message)}</p>` : ''}${clip && entry.notifications.length ? `<details class="history-notifications"><summary>Linked alert details</summary><ul>${entry.notifications.map(notice => `<li><time datetime="${esc(notice.at)}">${historyTime(notice.at)}</time> · ${esc(eventName(notice.type))}${notice.message ? ` · ${esc(notice.message)}` : ''}</li>`).join('')}</ul></details>` : ''}</div>
    <div class="history-event-actions">${clip ? `<button class="button primary compact" data-play="${clip.id}">Play video</button><a class="button secondary compact" href="${clip.videoUrl}?download=1" download>Download</a>` : `<button class="button secondary compact" data-history-camera="${esc(entry.cameraId)}">Camera history</button>`}<button class="history-copy-link" data-history-link="${esc(entry.id)}" aria-label="Copy link to ${esc(entry.cameraName)} ${esc(eventName(entry.type))}">Copy event link</button></div></div></article>`;
}
function renderHistoryEntries() {
  if (!historyEntries.length) { $('#timeline-list').innerHTML = empty('No activity found', 'Try a wider time range, another camera or a different event filter.'); return; }
  let previous = '';
  $('#timeline-list').innerHTML = historyEntries.map(entry => {
    const dateKey = localDay(entry.at), heading = dateKey !== previous ? `<div class="history-day"><h3>${historyDay(entry.at)}</h3><span>Local time</span></div>` : '';
    previous = dateKey;
    return heading + historyCard(entry);
  }).join('');
}
async function openHistoryLink() {
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('event');
  if (!id || historyLinkId === id) return;
  historyLinkId = id;
  try {
    const item = await api(`/api/history/${encodeURIComponent(id)}`);
    $('#history-selected').innerHTML = `<div class="history-selected-heading"><h2>Linked event · ${historyDay(item.at)}</h2><button class="text-button" id="dismiss-history-link">Dismiss</button></div>${historyCard(item)}`;
    $('#history-selected').hidden = false;
  } catch (error) { $('#history-selected').innerHTML = empty('Linked event is unavailable', error.message); $('#history-selected').hidden = false; }
}
function initializeHistory() {
  $('#filter-date').value = localDay(new Date());
  const reload = () => { historyFocus = null; void loadHistory(); };
  $('#filter-camera').addEventListener('change', reload);
  $('#filter-event').addEventListener('change', reload);
  $('#filter-date').addEventListener('change', () => { if ($('#filter-date').value) $('#history-range').value = 'custom'; reload(); });
  $('#history-range').addEventListener('change', () => { $('#filter-date').value = ['today', 'custom'].includes($('#history-range').value) ? localDay(new Date()) : ''; reload(); });
  $('#history-search').addEventListener('input', () => { clearTimeout(historySearchTimer); historySearchTimer = setTimeout(reload, 250); });
  $('#refresh-history').addEventListener('click', () => { void loadHistory(); });
  $('#history-more').addEventListener('click', () => { void loadHistory(true); });
  $('#clear-history-focus').addEventListener('click', reload);
  $('#clear-filters').addEventListener('click', () => {
    $('#filter-camera').value = ''; $('#filter-event').value = ''; $('#history-range').value = 'today'; $('#filter-date').value = localDay(new Date()); $('#history-search').value = ''; historyKind = 'all';
    document.querySelectorAll('[data-history-kind]').forEach(button => button.classList.toggle('selected', button.dataset.historyKind === 'all')); reload();
  });
  document.addEventListener('click', async event => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.dataset.historyKind) { historyKind = target.dataset.historyKind; document.querySelectorAll('[data-history-kind]').forEach(button => button.classList.toggle('selected', button === target)); reload(); }
    if (target.dataset.historyBucket !== undefined) { historyFocus = historyData.histogram[Number(target.dataset.historyBucket)]; void loadHistory(); }
    if (target.dataset.historyCamera !== undefined) { $('#filter-camera').value = target.dataset.historyCamera; reload(); }
    if (target.dataset.historyLink) {
      const link = `${location.origin}/#timeline?event=${encodeURIComponent(target.dataset.historyLink)}`;
      try { await navigator.clipboard.writeText(link); notify('Event link copied. Sign in to the hub to open it on another device.'); }
      catch { notify(`Copy this event link: ${link}`); }
    }
    if (target.id === 'dismiss-history-link') { $('#history-selected').hidden = true; historyLinkId = ''; history.replaceState(null, '', '/#timeline'); }
  });
}
