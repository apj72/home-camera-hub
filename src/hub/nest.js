import { randomBytes, createHash } from 'node:crypto';

const SDM = 'https://smartdevicemanagement.googleapis.com/v1/';
const OAUTH = 'https://oauth2.googleapis.com/token';
export const NEST_REDIRECT = 'http://localhost:8770/api/nest/callback';

export class NestProvider {
  constructor(store, { fetcher = fetch, onEvent = async () => {} } = {}) {
    this.store = store;
    this.fetcher = fetcher;
    this.onEvent = onEvent;
    this.devices = [];
    this.states = new Map();
    this.refreshing = null;
    this.stopped = false;
    this.pollTimer = null;
    this.lastError = null;
    this.eventsReady = false;
  }
  get settings() { return this.store.secrets.nest || {}; }
  get configured() { return Boolean(this.settings.projectId && this.settings.clientId && this.settings.clientSecret); }
  get connected() { return Boolean(this.settings.refreshToken); }
  publicStatus() {
    return { configured: this.configured, connected: this.connected, projectId: this.settings.projectId || '',
      clientId: this.settings.clientId || '', subscription: this.settings.subscription || '',
      email: this.settings.email || this.store.config.accountEmail || '', redirectUri: NEST_REDIRECT, error: this.lastError,
      eventsReady: this.eventsReady, devices: this.devices.map(device => ({ id: device.name,
        name: device.traits?.['sdm.devices.traits.Info']?.customName || device.parentRelations?.[0]?.displayName || 'Nest camera',
        protocols: device.traits?.['sdm.devices.traits.CameraLiveStream']?.supportedProtocols || [],
        online: device.traits?.['sdm.devices.traits.Connectivity']?.status !== 'OFFLINE' })) };
  }
  async configure(input) {
    const previous = this.settings;
    for (const key of ['projectId', 'clientId']) if (typeof input[key] !== 'string' || !input[key].trim() || input[key].length > 300) throw new Error(`Enter the Nest ${key}.`);
    if (!/^[a-zA-Z0-9-]+$/.test(input.projectId)) throw new Error('Invalid Device Access project ID.');
    if (input.subscription && !/^projects\/[a-z0-9-]+\/subscriptions\/[a-zA-Z0-9._~-]+$/.test(input.subscription)) throw new Error('Use the full Pub/Sub subscription name: projects/PROJECT/subscriptions/NAME');
    if (input.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email)) throw new Error('Enter a valid Google account email.');
    if (!input.clientSecret && !previous.clientSecret) throw new Error('Enter the Google OAuth client secret.');
    const changed = previous.projectId !== input.projectId.trim() || previous.clientId !== input.clientId.trim();
    this.store.secrets.nest = { ...previous, projectId: input.projectId.trim(), clientId: input.clientId.trim(),
      clientSecret: input.clientSecret || previous.clientSecret, subscription: input.subscription?.trim() || '', email: input.email?.trim() || '' };
    if (changed) { delete this.store.secrets.nest.refreshToken; delete this.store.secrets.nest.accessToken; }
    await this.store.persist('secrets');
    return this.publicStatus();
  }
  authorize() {
    if (!this.configured) throw new Error('Save the Google project settings first.');
    for (const [state, value] of this.states) if (value.expires < Date.now()) this.states.delete(state);
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    this.states.set(state, { verifier, expires: Date.now() + 10 * 60000 });
    const url = new URL(`https://nestservices.google.com/partnerconnections/${this.settings.projectId}/auth`);
    // Partner Connections Manager handles Google account selection and can add
    // its own login_hint. Passing one here can produce duplicate parameters at
    // Google's OAuth endpoint, which rejects the entire authorization request.
    for (const [key, value] of Object.entries({ redirect_uri: NEST_REDIRECT, client_id: this.settings.clientId,
      access_type: 'offline', prompt: 'consent', response_type: 'code',
      scope: 'https://www.googleapis.com/auth/sdm.service https://www.googleapis.com/auth/pubsub',
      state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) url.searchParams.set(key, value);
    return url.toString();
  }
  async tokenRequest(parameters) {
    const response = await this.fetcher(OAUTH, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.settings.clientId, client_secret: this.settings.clientSecret, ...parameters }), signal: AbortSignal.timeout(15000) });
    const data = await response.json();
    if (!response.ok || !data.access_token) throw new Error('Google authorization failed. Check the OAuth credentials and authorize again.');
    Object.assign(this.store.secrets.nest, { accessToken: data.access_token, tokenExpires: Date.now() + (data.expires_in || 3600) * 1000,
      ...(data.refresh_token ? { refreshToken: data.refresh_token } : {}) });
    await this.store.persist('secrets');
    return data.access_token;
  }
  async callback(code, state) {
    const pending = this.states.get(state);
    this.states.delete(state);
    if (!pending || pending.expires < Date.now() || !code) throw new Error('Google sign-in expired or did not match this session. Start authorization again.');
    await this.tokenRequest({ code, code_verifier: pending.verifier, redirect_uri: NEST_REDIRECT, grant_type: 'authorization_code' });
    await this.discover();
    this.startEvents();
  }
  async accessToken(force = false) {
    if (!force && this.settings.accessToken && this.settings.tokenExpires > Date.now() + 60000) return this.settings.accessToken;
    if (!this.settings.refreshToken) throw new Error('Authorize your Nest account first.');
    if (!this.refreshing) this.refreshing = this.tokenRequest({ grant_type: 'refresh_token', refresh_token: this.settings.refreshToken }).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  async request(url, body, retry = true) {
    const token = await this.accessToken();
    const response = await this.fetcher(url, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
    if (response.status === 401 && retry) { await this.accessToken(true); return this.request(url, body, false); }
    const data = await response.json();
    if (!response.ok) throw new Error(`Google request failed (${response.status}). Check project permissions, device access and API setup.`);
    return data;
  }
  async discover() {
    const data = await this.request(`${SDM}enterprises/${encodeURIComponent(this.settings.projectId)}/devices`);
    this.devices = (data.devices || []).filter(device => device.traits?.['sdm.devices.traits.CameraLiveStream']);
    this.lastError = null;
    return this.publicStatus();
  }
  async execute(device, action, params) {
    if (!this.devices.some(item => item.name === device)) throw new Error('Choose a Nest camera discovered on this authorized account.');
    return (await this.request(`${SDM}${device}:executeCommand`, { command: `sdm.devices.commands.CameraLiveStream.${action}`, params })).results || {};
  }
  async startStream(device, offerSdp) {
    if (typeof offerSdp !== 'string' || offerSdp.length > 100000 || !offerSdp.includes('m=video')) throw new Error('Invalid video stream offer.');
    const found = this.devices.find(item => item.name === device);
    if (!found?.traits?.['sdm.devices.traits.CameraLiveStream']?.supportedProtocols?.includes('WEB_RTC')) throw new Error('This Nest camera still uses the legacy RTSP path. Transfer it to Google Home to use this WebRTC viewer.');
    return this.execute(device, 'GenerateWebRtcStream', { offerSdp });
  }
  async stopStream(device, mediaSessionId) { return this.execute(device, 'StopWebRtcStream', { mediaSessionId }); }
  startEvents() {
    clearTimeout(this.pollTimer);
    this.stopped = false;
    if (!this.connected || !this.settings.subscription) return;
    const poll = async () => {
      if (this.stopped) return;
      try {
        const url = `https://pubsub.googleapis.com/v1/${this.settings.subscription}`;
        const data = await this.request(`${url}:pull`, { maxMessages: 20 });
        const acknowledgements = [];
        for (const message of data.receivedMessages || []) {
          let event;
          try { event = JSON.parse(Buffer.from(message.message.data, 'base64').toString('utf8')); }
          catch { acknowledgements.push(message.ackId); continue; }
          await this.onEvent(event, message.message.messageId);
          acknowledgements.push(message.ackId);
        }
        if (acknowledgements.length) await this.request(`${url}:acknowledge`, { ackIds: acknowledgements });
        this.eventsReady = true;
        this.lastError = null;
      } catch { this.lastError = 'Nest event connection needs attention. Check the Pub/Sub subscription and Google permissions.'; this.eventsReady = false; }
      if (!this.stopped) this.pollTimer = setTimeout(poll, this.eventsReady ? 2000 : 30000);
    };
    void poll();
  }
  async close() { this.stopped = true; clearTimeout(this.pollTimer); await this.store.pending; }
}
