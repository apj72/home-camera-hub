/* Home Camera Hub. All footage and setup requests go to this local server. */
let state, csrf = '', area = 'all', query = '', playerSession = null, peer = null, hls = null, liveTimer = null, playbackTimer = null, toastTimer;
const stillRequests = new Set();
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
const date = value => new Date(value);
const time = value => date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = value => date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const duration = seconds => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
const bytes = value => value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GB` : value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : value >= 1024 ? `${(value / 1024).toFixed(1)} KB` : `${value} B`;
const localDay = value => { const d = date(value); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const eventName = value => ({ motion: 'Motion detected', manual: 'Manual recording', ding: 'Doorbell press', person: 'Person detected', error: 'Recording issue' }[value] || value);
const providerName = value => ({ ring: 'ring', nest: 'Google Nest', tapo: 'tapo' }[value] || value);
const outside = camera => camera.provider === 'tapo' || camera.id.includes('garage') || /front door|back door|garden|outdoor|garage|outside|exterior|patio|entrance/i.test(`${camera.name} ${camera.location}`);
function notify(message, error = false) { $('#toast').textContent = message; $('#toast').className = `toast${error ? ' error' : ''}`; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, error ? 8000 : 4500); }
async function api(url, { method = 'GET', data } = {}) {
  const response = await fetch(url, { method, credentials: 'same-origin', headers: { ...(method !== 'GET' ? { 'X-Hub-CSRF': csrf, 'Content-Type': 'application/json' } : {}) }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}) });
  const result = await response.json();
  if (response.status === 401) { location.replace('/'); throw new Error('Your session has expired. Sign in again.'); }
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}
function currentPage() { const page = location.hash.slice(1).split('?')[0] || 'overview'; return ['overview', 'timeline', 'connections', 'storage', 'network', 'ai'].includes(page) ? page : 'overview'; }
function route() {
  const page = currentPage();
  document.querySelectorAll('.page').forEach(section => { section.hidden = section.id !== `page-${page}`; });
  document.querySelectorAll('[data-nav]').forEach(link => link.classList.toggle('active', link.dataset.nav === page));
  $('#breadcrumb-page').textContent = ({ overview: 'Overview', timeline: 'History', connections: 'Connections', storage: 'Storage', network: 'Network access', ai: 'AI recognition' })[page];
  if (state) { renderTimeline(); renderConnections(); if (page === 'network') void renderNetwork(); }
  window.scrollTo({ top: 0, behavior: 'instant' });
}
async function refresh() {
  try {
    state = await api('/api/state');
    $('#error-banner').hidden = true;
    render();
  } catch (error) { $('#error-banner').textContent = error.message; $('#error-banner').hidden = false; }
}
function render() {
  const attached = state.recorderAttached;
  $('#service-pill').textContent = attached ? 'Recorder running' : 'Library preview';
  $('#service-pill').classList.toggle('inactive', !attached);
  $('#preview-banner').hidden = attached;
  $('#sign-out').hidden = !state.network?.remote;
  $('#today-label').textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
  $('#nav-count').textContent = state.summary.history ?? state.summary.clips;
  $('#app-version').textContent = `Home Camera Hub · v${state.version}`;
  $('#camera-count').textContent = state.cameras.length;
  const statData = [
    ['Cameras connected', `${state.summary.configured}<small>/ ${state.summary.cameras}</small>`, `${state.summary.cameras - state.summary.configured} waiting for setup`, '▦'],
    ['Recorded today', state.summary.today, 'Saved automatically to your Mac', '◷'],
    ['Local recordings', bytes(state.storage.bytes), `${state.summary.clips} clips in your library`, '▤'],
    ['Keep recordings', `${state.storage.retentionDays}<small>days</small>`, `${bytes(state.storage.freeBytes)} free on disk`, '◴'],
  ];
  $('#stats').innerHTML = statData.map(([label, value, note, icon]) => `<div class="stat"><div class="stat-label">${esc(label)}<span class="stat-icon" aria-hidden="true">${icon}</span></div><strong class="stat-value">${value}</strong><div class="stat-note">${esc(note)}</div></div>`).join('');
  renderCameras();
  $('#recent-recordings').innerHTML = state.recordings.length ? state.recordings.slice(0, 4).map(clipRow).join('') : empty('Your first moments will appear here', 'Recordings from connected cameras are saved automatically.');
  const selectedCamera = $('#filter-camera').value;
  $('#filter-camera').innerHTML = '<option value="">All cameras</option>' + state.cameras.map(camera => `<option value="${esc(camera.id)}">${esc(camera.name)}</option>`).join('');
  $('#filter-camera').value = selectedCamera;
  renderTimeline();
  renderConnections();
  renderStorage();
  renderAI();
  $('#last-updated').textContent = `Updated ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ${state.network?.enabled ? 'Home network enabled' : 'This Mac only'}`;
  if (currentPage() === 'network') void renderNetwork();
}
function empty(title, detail) { return `<div class="empty"><h3>${esc(title)}</h3><p>${esc(detail)}</p></div>`; }
function networkRow(camera, key, label) {
  const value = camera.network?.[key] || '';
  const source = camera.network?.[key === 'ipAddress' ? 'ipSource' : 'macSource'] || '';
  return `<div class="device-address"><span>${label}</span><span class="address-value${value ? '' : ' muted'}" title="${esc(source)}">${esc(value || 'Not available')}</span>${value ? `<button class="address-copy" data-copy-address="${esc(value)}" aria-label="Copy ${label} for ${esc(camera.name)}">Copy</button>` : `<button class="address-copy" data-settings="${esc(camera.id)}" aria-label="Add ${label} for ${esc(camera.name)}">Add</button>`}</div>`;
}
function renderCameras() {
  const stillsBusy = state.cameras.some(camera => camera.still?.refreshing || camera.still?.queued) || stillRequests.size > 0;
  $('#refresh-all-stills').disabled = stillsBusy || !state.cameras.some(camera => camera.canRefreshStill);
  $('#refresh-all-stills').textContent = stillsBusy ? 'Refreshing stills…' : 'Refresh all stills';
  const cameras = state.cameras.filter(camera => (area === 'all' || (area === 'outside') === outside(camera)) && `${camera.name} ${camera.location} ${camera.provider}`.toLowerCase().includes(query.toLowerCase()));
  $('#camera-grid').innerHTML = cameras.map(camera => {
    const labels = { setup: 'Setup required', paused: 'Paused', ready: 'Connected', unverified: 'Not verified', offline: 'Offline', recording: 'Recording', capturing: 'Capturing still' };
    const poster = camera.latest;
    const still = camera.still, refreshing = still?.refreshing || stillRequests.has(camera.id), queued = still?.queued;
    return `<article class="camera-card" data-camera="${esc(camera.id)}">
      ${still?.available ? `<a class="camera-image saved-still" href="${esc(still.url)}" target="_blank" rel="noreferrer" aria-label="View saved still from ${esc(camera.name)}"><img src="${esc(still.url)}" alt="Saved camera view from ${esc(camera.name)}" loading="lazy"><span class="image-shade"></span><span class="recorded-label">SAVED STILL</span><span class="image-time">${day(still.at)} · ${time(still.at)}</span></a>` : poster ? `<button class="camera-image" data-play="${poster.id}" aria-label="Play latest ${esc(camera.name)} recording"><img src="${poster.thumbnailUrl}" alt="Latest recording from ${esc(camera.name)}" loading="lazy"><span class="image-shade"></span><span class="recorded-label">LATEST RECORDING</span><span class="image-time">${day(poster.at)} · ${time(poster.at)}</span><span class="image-duration">${duration(poster.duration)}</span></button>` : `<div class="camera-image placeholder${outside(camera) ? '' : ' inside'}"><svg viewBox="0 0 40 40" aria-hidden="true"><rect x="5" y="10" width="23" height="20" rx="4"/><path d="m28 16 8-4v16l-8-4"/><circle cx="16" cy="20" r="5"/></svg><span>${refreshing || queued ? 'Capturing the first still…' : camera.configured ? 'Refresh still to save this camera’s view' : 'Connect to bring this view home'}</span></div>`}
      <div class="still-controls"><span>${refreshing ? 'Capturing a new still…' : queued ? 'Waiting to capture…' : still?.at ? `Still saved ${day(still.at)} · ${time(still.at)}` : 'No saved still'}</span><button class="button compact secondary" data-refresh-still="${esc(camera.id)}" aria-label="Refresh still for ${esc(camera.name)}" ${camera.canRefreshStill && !refreshing ? '' : 'disabled'}><span aria-hidden="true">↻</span> ${refreshing ? 'Capturing…' : queued ? 'Queued' : 'Refresh still'}</button></div>${still?.error ? `<p class="still-error" role="status">${esc(still.error)}${still.available ? ' Previous still kept.' : ''}</p>` : ''}
      <div class="camera-info"><div class="camera-title-row"><div><h3>${esc(camera.name)}</h3><p class="camera-location">${esc(camera.location)}</p></div><button class="icon-button" data-settings="${esc(camera.id)}" aria-label="Settings for ${esc(camera.name)}">⋯</button></div>
      <div class="camera-details"><span class="provider-word ${camera.provider}">${providerName(camera.provider)}</span>${camera.battery !== null ? `<span class="battery"><span class="battery-symbol" aria-hidden="true"></span>${camera.battery}%</span>` : ''}<span class="tag ${camera.status === 'ready' ? 'ready' : camera.status}">${labels[camera.status]}</span></div>
      <div class="device-network">${networkRow(camera, 'ipAddress', 'IP address')}${networkRow(camera, 'macAddress', 'MAC address')}</div>
      ${aiObservation(camera.ai, true)}
      <div class="camera-actions">${camera.configured ? `<button class="button secondary" data-live="${esc(camera.id)}" ${camera.canLive ? '' : 'disabled'}>Live view</button><button class="button secondary" data-record="${esc(camera.id)}" ${camera.canRecord ? '' : 'disabled'}>${camera.recording ? 'Recording…' : 'Record clip'}</button>` : `<button class="button secondary" data-setup="${esc(camera.id)}">Set up camera</button>`}</div></div></article>`;
  }).join('') || '<div class="loading-panel">No cameras match your search.</div>';
}
function clipRow(clip) {
  const camera = state.cameras.find(camera => clip.cameraId === (camera.provider === 'ring' ? camera.providerId : camera.id));
  return `<article class="recording-row"><button class="clip-thumb" data-play="${clip.id}" aria-label="Play ${esc(clip.cameraName)} ${esc(eventName(clip.trigger))} recording"><img src="${clip.thumbnailUrl}" alt="" loading="lazy"></button><div class="recording-info"><h3>${esc(camera?.name || clip.cameraName)} <span class="tag">${esc(eventName(clip.trigger))}</span></h3><p>${duration(clip.duration)} · ${clip.width} × ${clip.height}${clip.audio ? ' · Audio' : ''}</p></div><div class="recording-time">${time(clip.at)}<span>${day(clip.at)}</span></div><div class="recording-actions"><button class="button compact secondary" data-play="${clip.id}">Play clip</button></div></article>`;
}
function renderConnections() {
  if (!state) return;
  $('#provider-summary').innerHTML = ['ring', 'nest', 'tapo'].map(provider => {
    const cameras = state.cameras.filter(camera => camera.provider === provider);
    const connected = cameras.filter(camera => camera.configured).length;
    return `<div class="provider-box"><div><span class="provider-word ${provider}">${providerName(provider)}</span><span class="tag ${connected ? 'ready' : 'setup'}">${connected ? 'Connected' : 'Setup required'}</span></div><p>${connected} of ${cameras.length} cameras connected</p></div>`;
  }).join('');
  const nest = state.nest;
  $('#nest-health').textContent = state.network?.remote ? 'Complete Google authorization on the server Mac at http://localhost:8770. Once connected, Nest viewing works from your other devices.' : nest.error || (nest.connected && !nest.subscription ? 'Google authorization is saved. Add a Pub/Sub subscription to receive motion events.' : nest.eventsReady ? 'Google event connection is active.' : '');
  $('#nest-status').textContent = nest.connected ? (nest.eventsReady ? 'Video & events connected' : 'Google authorized') : 'Setup required';
  $('#nest-status').className = `tag ${nest.connected ? 'ready' : 'setup'}`;
  const form = $('#nest-form');
  if (!form.contains(document.activeElement) && !form.dataset.dirty) for (const name of ['email', 'projectId', 'clientId', 'subscription']) form.elements[name].value = nest[name] || '';
  $('#authorize-nest').disabled = !nest.configured || Boolean(state.network?.remote);
  $('#discover-nest').disabled = !nest.connected;
  if (!$('#nest-assignments').contains(document.activeElement)) $('#nest-assignments').innerHTML = state.cameras.filter(camera => camera.provider === 'nest').map(camera => assignment(camera, nest.devices)).join('');
  const tapo = state.cameras.find(camera => camera.provider === 'tapo');
  $('#tapo-status').textContent = tapo?.configured ? 'Camera connected' : 'Setup required';
  $('#tapo-status').className = `tag ${tapo?.configured ? 'ready' : 'setup'}`;
  const tapoForm = $('#tapo-form');
  if (tapo && !tapoForm.contains(document.activeElement) && !tapoForm.dataset.dirty) for (const key of ['name', 'location', 'host']) tapoForm.elements[key].value = tapo[key] || '';
  if (!$('#ring-assignments').contains(document.activeElement)) $('#ring-assignments').innerHTML = state.cameras.filter(camera => camera.provider === 'ring').map(camera => assignment(camera, state.ringDevices)).join('');
}
function assignment(camera, devices) {
  const options = devices.map(device => `<option value="${esc(device.id)}" ${device.id === camera.providerId ? 'selected' : ''}>${esc(device.name)}</option>`).join('');
  return `<div class="assignment-row"><div><h3>${esc(camera.name)}</h3><p>${camera.providerId ? 'Device assigned' : 'Choose the matching camera'}</p></div><select data-assignment="${esc(camera.id)}" aria-label="Device for ${esc(camera.name)}"><option value="">${devices.length ? 'Select device' : 'No devices discovered yet'}</option>${options}</select><button class="button secondary compact" data-assign="${esc(camera.id)}" ${devices.length ? '' : 'disabled'}>Save</button></div>`;
}
function renderStorage() {
  $('#storage-overview').innerHTML = `<div class="storage-cards"><div class="storage-card"><h2>Recording library</h2><div class="storage-number">${bytes(state.storage.bytes)}</div><p>${state.summary.clips} recordings · ${bytes(state.storage.freeBytes)} available on disk</p></div><div class="storage-card"><h2>Automatic retention</h2><div class="storage-number">${state.storage.retentionDays} days</div><p>Completed clips are cleaned up on startup and hourly.</p></div></div><div class="setup-section"><h2>Recording folder</h2><p>Your original files are kept here, with a metadata file alongside each clip.</p><code class="storage-path">${esc(state.storage.path)}</code></div>`;
}
async function renderNetwork() {
  if (!state?.network) return;
  try {
    const network = state.network.canManage ? await api('/api/network') : state.network;
    $('#network-status').textContent = network.enabled ? 'Enabled · HTTPS' : 'This Mac only';
    $('#network-status').className = `tag ${network.enabled ? 'ready' : ''}`;
    $('#network-urls').innerHTML = [...(network.urls || []), ...(network.hostnameUrl ? [network.hostnameUrl] : [])].map(url => `<a class="storage-path" href="${esc(url)}" target="_blank" rel="noreferrer">${esc(url)}</a>`).join('');
    $('#network-disabled').hidden = network.enabled;
    $('#enable-network').hidden = network.enabled || !state.network.canManage;
    $('#network-code-section').hidden = !network.enabled || !state.network.canManage;
    $('#network-code').value = state.network.canManage ? network.accessCode || '' : '';
    $('#certificate-fingerprint').textContent = network.certificateFingerprint || 'Available after network access is enabled.';
    $('#download-certificate').hidden = !network.enabled || !state.network.canManage;
    $('#phone-prepare').hidden = !network.enabled || network.trustReady || !state.network.canManage;
    $('#phone-prepare-remote').hidden = network.enabled && (network.trustReady || state.network.canManage);
    $('#phone-trust-ready').hidden = !network.enabled || !network.trustReady;
    $('#root-fingerprint').textContent = network.rootFingerprint || '';
    $('#create-mac-installer').hidden = !network.enabled || network.trustReady || !state.network.canManage;
    $('#mac-trust-prepare-note').hidden = !network.enabled || network.trustReady || !state.network.canManage;
    $('#download-mac-installer').hidden = !network.enabled || !network.trustReady;
    $('#mac-trust-remote-note').hidden = network.enabled && (network.trustReady || state.network.canManage);
    $('#phone-install-status').textContent = matchMedia('(display-mode: standalone)').matches || navigator.standalone ? 'You’re using the Home Screen app.' : 'Add Camera Hub to your Home Screen after the one-time setup below.';
    $('#network-management-note').textContent = state.network.canManage ? 'The access code is shown only on this Mac. Creating a new code signs out other devices. Your router settings are unchanged.' : 'View or reset the access code on the server Mac at http://localhost:8770.';
  } catch (error) { notify(error.message, true); }
}
function setMessage(id, message, failure = false) { $(id).textContent = message; $(id).className = `full form-message ${failure ? 'failure' : 'success'}`; }
async function closePlayer() {
  clearTimeout(liveTimer); liveTimer = null;
  clearTimeout(playbackTimer); playbackTimer = null;
  const session = playerSession; playerSession = null;
  peer?.close(); peer = null;
  hls?.destroy(); hls = null;
  const video = $('#video-player'); video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load();
  $('#player-dialog').close();
  if (session) await api(`/api/live/${session.id}`, { method: 'DELETE' }).catch(() => {});
}
async function openClip(id) {
  let clip = state.recordings.find(clip => clip.id === id);
  if (!clip) {
    try { const event = await api(`/api/history/clip-${encodeURIComponent(id)}`); clip = { ...event.recording, cameraName: event.cameraName, at: event.at, trigger: event.type }; }
    catch { notify('That clip is no longer in the library.', true); return; }
  }
  await closePlayer();
  $('#player-title').textContent = clip.cameraName;
  $('#player-detail').textContent = `${eventName(clip.trigger)} · ${day(clip.at)} at ${time(clip.at)}`;
  $('#player-note').textContent = `${duration(clip.duration)} · ${clip.width} × ${clip.height}${clip.audio ? ' · Audio recorded' : ''} · Saved on this Mac`;
  $('#player-loading').hidden = true;
  $('#download-clip').hidden = false;
  $('#download-clip').href = `${clip.videoUrl}?download=1`;
  $('#ptz-controls').hidden = true;
  const video = $('#video-player'); video.muted = false; video.src = clip.videoUrl;
  $('#player-dialog').showModal();
  await video.play().catch(() => {});
}
async function openLive(id) {
  const camera = state.cameras.find(camera => camera.id === id);
  await closePlayer();
  $('#player-title').textContent = `${camera.name} · Live view`;
  $('#player-detail').textContent = camera.provider === 'tapo' ? 'Direct local camera connection' : 'Live video through your camera provider';
  $('#player-note').textContent = 'Live view ends after two minutes. Close it before starting a local recording.';
  $('#download-clip').hidden = true;
  $('#ptz-controls').hidden = !camera.ptz;
  $('#ptz-controls').dataset.camera = id;
  $('#player-loading').hidden = false;
  $('#player-dialog').showModal();
  const video = $('#video-player'); video.muted = true;
  let offerSdp;
  try {
    if (camera.provider !== 'tapo') {
      peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      const stream = new MediaStream();
      peer.ontrack = event => { stream.addTrack(event.track); video.srcObject = stream; void video.play().catch(() => {}); };
      peer.addTransceiver('audio', { direction: 'recvonly' });
      peer.addTransceiver('video', { direction: 'recvonly' });
      if (camera.provider === 'nest') peer.createDataChannel('dataSendChannel');
      await peer.setLocalDescription(await peer.createOffer());
      await new Promise(resolve => {
        if (peer.iceGatheringState === 'complete') { resolve(); return; }
        const timeout = setTimeout(resolve, 4000);
        peer.addEventListener('icegatheringstatechange', () => { if (peer?.iceGatheringState === 'complete') { clearTimeout(timeout); resolve(); } });
      });
      if (!$('#player-dialog').open || !peer) return;
      offerSdp = peer.localDescription.sdp;
    }
    const result = await api(`/api/cameras/${id}/live`, { method: 'POST', data: { offerSdp } });
    if (!$('#player-dialog').open) { await api(`/api/live/${result.id}`, { method: 'DELETE' }); return; }
    playerSession = result;
    const playbackFailed = message => {
      if (playerSession?.id !== result.id) return;
      void closePlayer().then(() => notify(message, true));
    };
    playbackTimer = setTimeout(() => playbackFailed('Live video did not start. Check the camera connection and try again.'), 35000);
    if (result.mode === 'hls') {
      peer?.close(); peer = null;
      // Chrome can advertise native HLS support while failing to parse a camera
      // stream. Prefer the bundled MediaSource player wherever it is supported.
      if (window.Hls?.isSupported()) {
        hls = new Hls({ enableWorker: false });
        hls.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) playbackFailed('Live video playback failed. Check the camera connection and try again.'); });
        hls.on(Hls.Events.MANIFEST_PARSED, () => { void video.play().catch(() => {}); });
        hls.loadSource(result.url); hls.attachMedia(video);
      }
      else if (video.canPlayType('application/vnd.apple.mpegurl')) { video.src = result.url; await video.play().catch(() => {}); }
      else throw new Error('This browser cannot play the live stream. Try current Chrome or Safari.');
    } else { if (!peer) return; await peer.setRemoteDescription({ type: 'answer', sdp: result.answerSdp }); }
    liveTimer = setTimeout(() => { void closePlayer(); notify('Live view ended to conserve camera and server resources.'); }, result.expiresIn * 1000);
  } catch (error) { await closePlayer(); notify(error.message, true); }
}
$('#video-player').addEventListener('playing', () => { clearTimeout(playbackTimer); playbackTimer = null; $('#player-loading').hidden = true; });
$('#video-player').addEventListener('error', () => { if ($('#player-dialog').open) { if (playerSession) void closePlayer(); notify('The video could not be played. Try reopening it.', true); } });
$('#close-player').addEventListener('click', () => { void closePlayer(); });
$('#player-dialog').addEventListener('cancel', event => { event.preventDefault(); void closePlayer(); });
$('#close-settings').addEventListener('click', () => $('#settings-dialog').close());
document.addEventListener('click', async event => {
  const target = event.target.closest('button');
  if (!target) return;
  try {
    if (target.dataset.refreshStill) {
      const id = target.dataset.refreshStill; if (stillRequests.has(id)) return;
      stillRequests.add(id); renderCameras();
      try { await api(`/api/cameras/${id}/still`, { method: 'POST', data: {} }); notify('Camera still updated.'); }
      catch (error) { notify(error.message, true); }
      finally { stillRequests.delete(id); await refresh(); }
      return;
    }
    if (target.dataset.copyAddress) {
      try { await navigator.clipboard.writeText(target.dataset.copyAddress); notify('Address copied.'); }
      catch { const value = target.parentElement.querySelector('.address-value'); const selection = window.getSelection(); const range = document.createRange(); range.selectNodeContents(value); selection.removeAllRanges(); selection.addRange(range); notify('Address selected. Copy it with your browser’s Copy command.'); }
    }
    if (target.dataset.area) { area = target.dataset.area; document.querySelectorAll('[data-area]').forEach(button => button.classList.toggle('selected', button === target)); renderCameras(); }
    if (target.dataset.play) await openClip(target.dataset.play);
    if (target.dataset.live) await openLive(target.dataset.live);
    if (target.dataset.record) {
      target.disabled = true; target.textContent = 'Recording…'; notify('Recording started. The clip will appear when it finishes.');
      await api(`/api/cameras/${target.dataset.record}/record`, { method: 'POST', data: {} });
      notify('Recording saved to your local library.'); await refresh();
    }
    if (target.dataset.setup) {
      const camera = state.cameras.find(camera => camera.id === target.dataset.setup);
      location.hash = 'connections';
      setTimeout(() => $(`#${camera.provider}-section`).scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
    }
    if (target.dataset.settings) {
      const camera = state.cameras.find(camera => camera.id === target.dataset.settings);
      const form = $('#camera-settings-form');
      for (const name of ['id', 'name', 'location']) form.elements[name].value = camera[name];
      form.elements.ipAddress.value = camera.network?.savedIp || '';
      form.elements.macAddress.value = camera.network?.savedMac || '';
      form.elements.ipAddress.placeholder = camera.network?.ipAddress || 'e.g. 192.168.1.20';
      form.elements.macAddress.placeholder = camera.network?.macAddress || 'e.g. AA:BB:CC:DD:EE:00';
      $('#camera-network-note').textContent = `Detected IP: ${camera.network?.ipAddress || 'not available'}${camera.network?.ipSource ? ` (${camera.network.ipSource})` : ''}. MAC: ${camera.network?.macAddress || 'not available'}${camera.network?.macSource ? ` (${camera.network.macSource})` : ''}.`;
      form.elements.enabled.checked = camera.enabled;
      $('#settings-dialog').showModal();
    }
    if (target.dataset.assign) {
      const id = target.dataset.assign;
      const providerId = document.querySelector(`[data-assignment="${id}"]`).value;
      if (!providerId) throw new Error('Choose a camera first.');
      await api(`/api/cameras/${id}/settings`, { method: 'POST', data: { providerId, enabled: true } });
      notify('Camera assigned and enabled.'); await refresh();
    }
    if (target.dataset.direction) await api(`/api/cameras/${$('#ptz-controls').dataset.camera}/ptz`, { method: 'POST', data: { direction: target.dataset.direction } });
  } catch (error) { notify(error.message, true); if (target.dataset.record) { target.disabled = false; target.textContent = 'Record clip'; } }
});
$('#camera-search').addEventListener('input', event => { query = event.target.value; if (state) renderCameras(); });
$('#refresh-all-stills').addEventListener('click', async event => {
  event.currentTarget.disabled = true;
  try { const result = await api('/api/stills/refresh', { method: 'POST', data: {} }); notify(result.queued ? `Refreshing stills from ${result.queued} camera(s).` : 'Connect and enable cameras before capturing stills.'); await refresh(); }
  catch (error) { notify(error.message, true); renderCameras(); }
});
initializeHistory();
for (const id of ['#nest-form', '#tapo-form']) $(id).addEventListener('input', () => { $(id).dataset.dirty = 'true'; });
$('#nest-form').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.currentTarget;
  try { await api('/api/nest/config', { method: 'POST', data: Object.fromEntries(new FormData(form)) }); form.elements.clientSecret.value = ''; delete form.dataset.dirty; setMessage('#nest-message', 'Settings saved privately. Next, authorize this app with Google.'); await refresh(); }
  catch (error) { setMessage('#nest-message', error.message, true); }
});
$('#authorize-nest').addEventListener('click', async () => {
  try { const result = await api('/api/nest/authorize', { method: 'POST', data: {} }); location.href = result.url; }
  catch (error) { setMessage('#nest-message', error.message, true); }
});
$('#discover-nest').addEventListener('click', async event => {
  event.currentTarget.disabled = true;
  try { const result = await api('/api/nest/discover', { method: 'POST', data: {} }); setMessage('#nest-message', `Found ${result.devices.length} Nest camera(s). Assign them to the locations below.`); await refresh(); }
  catch (error) { setMessage('#nest-message', error.message, true); }
  finally { $('#discover-nest').disabled = !state.nest.connected; }
});
$('#copy-callback').addEventListener('click', async () => { try { await navigator.clipboard.writeText('http://localhost:8770/api/nest/callback'); notify('Callback URL copied.'); } catch { notify('Copy the callback URL shown beside this button.'); } });
$('#tapo-form').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button[type="submit"]'); button.disabled = true; button.textContent = 'Testing connection…';
  try {
    const result = await api('/api/cameras/tapo-outdoor/connect', { method: 'POST', data: Object.fromEntries(new FormData(form)) });
    form.elements.password.value = ''; delete form.dataset.dirty;
    setMessage('#tapo-message', result.error ? `Video connected. ${result.error}` : 'Camera connected. Test Live View and Record clip, then trigger motion to verify events.');
    await refresh();
  } catch (error) { setMessage('#tapo-message', error.message, true); }
  finally { button.disabled = false; button.textContent = 'Test & connect Tapo'; }
});
$('#camera-settings-form').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.currentTarget;
  try { await api(`/api/cameras/${form.elements.id.value}/settings`, { method: 'POST', data: { name: form.elements.name.value, location: form.elements.location.value, enabled: form.elements.enabled.checked, ipAddress: form.elements.ipAddress.value, macAddress: form.elements.macAddress.value } }); $('#settings-dialog').close(); notify('Camera settings saved.'); await refresh(); }
  catch (error) { notify(error.message, true); }
});
$('#enable-network').addEventListener('click', async event => {
  event.currentTarget.disabled = true;
  try { await api('/api/network/enable', { method: 'POST', data: {} }); await refresh(); notify('Home network access enabled.'); }
  catch (error) { notify(error.message, true); }
  finally { $('#enable-network').disabled = false; }
});
$('#prepare-phone-trust').addEventListener('click', async event => {
  const button = event.currentTarget; button.disabled = true; button.textContent = 'Preparing…';
  try { await api('/api/network/prepare-trust', { method: 'POST', data: {} }); await refresh(); await renderNetwork(); notify('iPhone access prepared. Continue setup in Safari on your iPhone.'); }
  catch (error) { notify(error.message, true); }
  finally { button.disabled = false; button.textContent = 'Prepare iPhone access'; }
});
$('#create-mac-installer').addEventListener('click', async event => {
  const button = event.currentTarget; button.disabled = true; button.textContent = 'Preparing installer…';
  try {
    await api('/api/network/prepare-trust', { method: 'POST', data: {} });
    await refresh(); await renderNetwork();
    $('#download-mac-installer').click();
    notify('Copy the downloaded installer ZIP to the Mac you use to view the hub.');
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; button.textContent = 'Create Mac certificate installer'; }
});
$('#reveal-network-code').addEventListener('click', event => {
  const visible = $('#network-code').type === 'text';
  $('#network-code').type = visible ? 'password' : 'text';
  event.currentTarget.textContent = visible ? 'Show code' : 'Hide code';
});
$('#copy-network-code').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#network-code').value); notify('Access code copied.'); }
  catch { $('#network-code').type = 'text'; $('#network-code').select(); notify('Select and copy the access code shown here.'); }
});
$('#rotate-network-code').addEventListener('click', async () => {
  try { await api('/api/network/rotate', { method: 'POST', data: {} }); await renderNetwork(); notify('New access code created. Other devices have been signed out.'); }
  catch (error) { notify(error.message, true); }
});
$('#sign-out').addEventListener('click', async () => {
  try { await closePlayer(); await api('/api/logout', { method: 'POST', data: {} }); location.replace('/'); }
  catch (error) { notify(error.message, true); }
});
window.addEventListener('hashchange', route);
window.addEventListener('pagehide', () => { peer?.close(); hls?.destroy(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && state) void refresh(); });
route();
(async () => {
  try {
    csrf = (await api('/api/bootstrap')).csrf;
    await refresh();
    const nestResult = new URLSearchParams(location.search).get('nest');
    if (nestResult) { setMessage('#nest-message', nestResult === 'connected' ? 'Google authorized. Assign your cameras below.' : 'Google sign-in could not be completed. Review setup and authorize again.', nestResult !== 'connected'); history.replaceState(null, '', '/#connections'); route(); }
    setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
  } catch (error) { $('#error-banner').textContent = error.message; $('#error-banner').hidden = false; }
})();

function aiObservation(observation, compact = false) {
  if (!observation) return '';
  if (observation.status !== 'complete' || !observation.result) return `<div class="ai-observation ai-pending"><span class="ai-observation-label">✧ AI recognition</span><p>${observation.status === 'failed' ? 'Analysis could not finish.' : observation.status === 'analysing' ? 'Analysing saved images…' : 'Queued for automatic analysis'}</p></div>`;
  const result = observation.result;
  const limitations = [result.uncertainty, ...(result.uncertainObjects || [])].filter(Boolean);
  return `<div class="ai-observation${compact ? ' compact-observation' : ''}"><div class="ai-observation-label"><span aria-hidden="true">✧</span> AI observation <span>AI-generated</span></div><p class="ai-summary">${esc(result.summary)}</p><div class="ai-tags">${result.objects.map(object => `<span>${esc(object)}</span>`).join('')}</div>${result.conditions.length ? `<p class="small">${result.conditions.map(esc).join(' · ')}</p>` : ''}${limitations.length ? `<details class="ai-uncertainty"><summary>Uncertainty &amp; limitations</summary><p>${limitations.map(esc).join(' · ')}</p></details>` : ''}<div class="ai-source-note">${observation.kind === 'recording' ? `${observation.frameOffsets.length} video samples` : 'Saved still'} · captured ${day(observation.sourceAt)} ${time(observation.sourceAt)}${observation.eventUrl ? ` · <a href="${esc(observation.eventUrl)}">View analysed event</a>` : ''}</div></div>`;
}
function renderAI() {
  const ai = state.ai;
  if (!ai) return;
  const canManage = state.network?.canManage;
  $('#ai-status-label').textContent = !ai.enabled ? 'Paused' : ai.error ? 'Needs attention' : ai.ready ? 'Automatic recognition on' : 'Preparing local AI';
  $('#ai-status-label').className = `tag ${ai.ready && ai.enabled ? 'ready' : ''}`;
  const stage = ai.enabled ? (ai.progress?.stage || 'Preparing local AI') : 'Recognition is paused. Saved results and downloaded models are kept.';
  const total = ai.progress?.total || 0, completed = Math.min(total, ai.progress?.completed || 0);
  $('#ai-progress').innerHTML = `<strong>${esc(stage)}</strong>${ai.enabled && total ? `<progress max="${total}" value="${completed}" aria-label="AI download progress"></progress><span>${bytes(completed)} of ${bytes(total)} · current file</span>` : ''}${ai.enabled && ai.progress?.detail ? `<span>${esc(ai.progress.detail)}</span>` : ''}`;
  $('#ai-error').hidden = !ai.error; $('#ai-error').textContent = ai.error || '';
  $('#ai-enable').hidden = ai.enabled; $('#ai-enable').disabled = !canManage;
  $('#ai-pause').hidden = !ai.enabled; $('#ai-pause').disabled = !canManage;
  $('#ai-retry').hidden = !ai.enabled || (!ai.error && !ai.failed); $('#ai-retry').disabled = !canManage;
  $('#ai-remove').disabled = !canManage;
  $('#ai-management-note').textContent = canManage ? 'Setup is automatic: the hub downloads, verifies and starts the local runtime and vision model. No terminal commands or developer tools are needed.' : 'To enable, pause or repair AI, open http://localhost:8770 on the server Mac. Observations can be viewed from your other devices.';
  $('#ai-stats').innerHTML = [['Waiting', ai.queued], ['Analysing', ai.analysing], ['Completed', ai.completed], ['Needs retry', ai.failed]].map(([label, count]) => `<div class="stat"><div class="stat-label">${label}</div><strong class="stat-value">${count}</strong></div>`).join('');
  $('#ai-results').innerHTML = ai.recent.length ? ai.recent.map(item => `<article class="ai-result"><div class="ai-result-heading"><h3>${esc(state.cameras.find(camera => camera.id === item.cameraId)?.name || 'Camera')}</h3><span class="tag">${esc(item.status)}</span></div>${aiObservation(item)}</article>`).join('') : empty('Your observations will appear here', ai.enabled ? 'New recordings and saved stills enter the queue automatically. Camera viewing and recording take priority.' : 'Enable recognition once, then the hub analyses new camera moments automatically.');
}
for (const [id, action] of [['ai-enable', 'enable'], ['ai-pause', 'disable'], ['ai-retry', 'retry'], ['ai-remove', 'remove']]) {
  document.getElementById(id).addEventListener('click', async event => {
    if (action === 'remove' && !confirm('Remove the downloaded AI runtime and model? Camera connections, recordings and saved observations will be kept. Enabling AI again will download its files again.')) return;
    const button = event.currentTarget;
    button.disabled = true;
    try { await api(`/api/ai/${action}`, { method: 'POST' }); await refresh(); }
    catch (error) { notify(error.message, true); button.disabled = false; }
  });
}
