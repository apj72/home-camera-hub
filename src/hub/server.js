import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { projectDirectory } from '../config.js';
import { HubController } from './controller.js';
import { sendFile } from './media.js';
import { NetworkAccess, HTTPS_PORT, isLoopback, isPrivateAddress } from './network.js';
import { macTrustInstaller } from './mac-installer.js';

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
async function body(req) {
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 160000) throw Object.assign(new Error('Request is too large.'), { status: 413 }); }
  try { return JSON.parse(text || '{}'); } catch { throw new Error('Request must contain valid JSON.'); }
}

export async function startHub(config, runtime, { port = 8770, host = '127.0.0.1', controller = null, lan = null, ...options } = {}) {
  if (host !== '127.0.0.1') throw new Error('The local management server binds to localhost only.');
  const hub = controller || new HubController(config, runtime, options);
  await hub.start();
  const sessions = new Map();
  const network = new NetworkAccess(hub.store);
  const issueSession = (res, encrypted, authenticated = false) => {
    const sid = randomBytes(32).toString('hex');
    const session = { csrf: randomBytes(32).toString('hex'), expires: Date.now() + 12 * 3600000, authenticated, revision: network.revision };
    sessions.set(sid, session);
    for (const [key, value] of sessions) if (value.expires < Date.now()) sessions.delete(key);
    while (sessions.size > 100) sessions.delete(sessions.keys().next().value);
    res.setHeader('Set-Cookie', `${encrypted ? 'camera_hub_lan_session' : 'camera_hub_session'}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${encrypted ? '; Secure' : ''}`);
    return session;
  };
  const handler = async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Cache-Control', 'no-store');
    try {
      const listeningPort = server.address().port;
      const encrypted = Boolean(req.socket.encrypted);
      const address = req.socket.remoteAddress || '';
      const local = isLoopback(address);
      if (!local && (!encrypted || !isPrivateAddress(address))) { json(res, { error: 'Home network access only.' }, 403); return; }
      const allowedHosts = encrypted ? network.allowedHosts() : [`localhost:${listeningPort}`, `127.0.0.1:${listeningPort}`];
      if (!allowedHosts.includes((req.headers.host || '').toLowerCase())) { json(res, { error: 'This address is not a camera hub network address.' }, 403); return; }
      const origin = `${encrypted ? 'https' : 'http'}://${req.headers.host}`;
      const url = new URL(req.url, origin);
      if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      if (req.headers.origin && req.headers.origin !== origin) { json(res, { error: 'Request origin is not allowed.' }, 403); return; }
      if (url.pathname === '/api/nest/callback' && req.method === 'GET') {
        if (!local || encrypted) { json(res, { error: 'Complete Google authorization using localhost on the server Mac.' }, 403); return; }
        try { await hub.nest.callback(url.searchParams.get('code'), url.searchParams.get('state')); res.writeHead(303, { Location: '/?nest=connected#connections' }); }
        catch { res.writeHead(303, { Location: '/?nest=error#connections' }); }
        res.end(); return;
      }
      const cookieName = encrypted ? 'camera_hub_lan_session' : 'camera_hub_session';
      const sid = new RegExp(`(?:^|;\\s*)${cookieName}=([a-f0-9]{64})(?:;|$)`).exec(req.headers.cookie || '')?.[1];
      let session = sessions.get(sid);
      if (session && (session.expires < Date.now() || (!local && (!session.authenticated || session.revision !== network.revision)))) session = null;
      if (url.pathname === '/api/login' && req.method === 'POST' && encrypted) {
        if (!req.headers['content-type']?.startsWith('application/json')) { json(res, { error: 'Use the camera hub sign-in form.' }, 415); return; }
        const input = await body(req);
        if (!await network.verify(input.code, address)) { json(res, { error: 'That access code is not correct.' }, 401); return; }
        session = issueSession(res, true, true);
        json(res, { signedIn: true }); return;
      }
      const assets = { '/': 'public/index.html', '/app.js': 'public/app.js', '/history.js': 'public/history.js', '/styles.css': 'public/styles.css', '/hls.min.js': 'node_modules/hls.js/dist/hls.min.js', '/login.js': 'public/login.js',
        '/manifest.webmanifest': 'public/manifest.webmanifest', '/icons/apple-touch-icon.png': 'public/icons/apple-touch-icon.png', '/icons/icon-192.png': 'public/icons/icon-192.png', '/icons/icon-512.png': 'public/icons/icon-512.png' };
      if (assets[url.pathname] && ['GET', 'HEAD'].includes(req.method)) {
        if (url.pathname === '/') {
          if (!local && !session) { await sendFile(req, res, path.join(projectDirectory, 'public/login.html'), types['.html']); return; }
          if (local && !session) session = issueSession(res, encrypted);
        }
        await sendFile(req, res, path.join(projectDirectory, assets[url.pathname]), types[path.extname(assets[url.pathname])]); return;
      }
      if (!session) { json(res, { error: 'Sign in to the camera hub, or reload the dashboard on the server Mac.' }, 401); return; }
      if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-hub-csrf'] !== session.csrf) { json(res, { error: 'Request verification failed. Reload the dashboard.' }, 403); return; }
      if (url.pathname === '/api/bootstrap' && req.method === 'GET') { json(res, { csrf: session.csrf }); return; }
      if (url.pathname === '/api/logout' && req.method === 'POST') {
        sessions.delete(sid);
        res.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${encrypted ? '; Secure' : ''}`);
        json(res, { signedOut: true }); return;
      }
      if (url.pathname === '/api/version' && req.method === 'GET') { json(res, { version: hub.info().version }); return; }
      if (url.pathname === '/api/state' && req.method === 'GET') {
        const info = hub.info(), allowed = new Set([...Object.keys(info), 'cameras', 'recordings', 'events', 'storage', 'summary', 'nest', 'ringDevices', 'network', 'ai']);
        const parameters = url.searchParams.getAll('fields');
        const fields = parameters.length ? [...new Set(parameters[0].split(',').map(field => field.trim()))] : null;
        if (parameters.length > 1 || (fields && fields.some(field => !allowed.has(field)))) {
          json(res, { error: `Use fields with comma-separated names: ${[...allowed].join(', ')}.` }, 400); return;
        }
        const value = fields?.every(field => Object.hasOwn(info, field)) ? info : { ...await hub.state(), network: { ...network.publicStatus(), canManage: local, remote: !local } };
        json(res, fields ? Object.fromEntries(fields.map(field => [field, value[field]])) : value); return;
      }
      if (url.pathname === '/api/history' && req.method === 'GET') { json(res, await hub.history(Object.fromEntries(url.searchParams))); return; }
      if (url.pathname === '/api/ai' && req.method === 'GET') { json(res, { ...hub.ai.status(), canManage: local }); return; }
      if (url.pathname.startsWith('/api/ai/') && req.method === 'POST') {
        if (!local) { json(res, { error: 'Set up local AI on the server Mac using localhost.' }, 403); return; }
        const actions = new Map([['enable', 'enable'], ['disable', 'disable'], ['retry', 'retry'], ['remove', 'removeDownloads']]);
        const action = actions.get(url.pathname.slice('/api/ai/'.length));
        if (action) { json(res, await hub.ai.manage(action), ['enable', 'retry'].includes(action) ? 202 : 200); return; }
      }
      if (url.pathname === '/api/stills/refresh' && req.method === 'POST') { json(res, hub.queueStills(), 202); return; }
      if (/^\/api\/history\/[a-zA-Z0-9-]{1,100}$/.test(url.pathname) && req.method === 'GET') { json(res, await hub.historyItem(url.pathname.split('/').at(-1))); return; }
      if (url.pathname.startsWith('/api/network')) {
        if (url.pathname === '/api/network/mac-installer' && req.method === 'GET') {
          const archive = await macTrustInstaller(network);
          res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="Camera-Hub-Mac-Setup.zip"', 'Content-Length': archive.length });
          res.end(archive); return;
        }
        if (url.pathname === '/api/network/trust-profile' && req.method === 'GET' && network.trust.root) {
          res.writeHead(200, { 'Content-Type': 'application/x-apple-aspen-config', 'Content-Disposition': 'attachment; filename="Home-Camera-Hub.mobileconfig"' });
          res.end(network.trust.profile()); return;
        }
        if (!local) { json(res, { error: 'Manage network access on the server Mac using localhost.' }, 403); return; }
        if (url.pathname === '/api/network' && req.method === 'GET') { json(res, network.localStatus()); return; }
        if (url.pathname === '/api/network/certificate' && req.method === 'GET' && network.server) { await sendFile(req, res, network.certificatePath, 'application/x-pem-file', { download: true }); return; }
        if (url.pathname === '/api/network/enable' && req.method === 'POST') {
          await network.start(handler);
          hub.store.config.network = { enabled: true, httpsPort: network.port };
          await hub.store.persist();
          json(res, network.localStatus()); return;
        }
        if (url.pathname === '/api/network/prepare-trust' && req.method === 'POST') { json(res, await network.prepareTrust()); return; }
        if (url.pathname === '/api/network/rotate' && req.method === 'POST') { await network.rotate(); json(res, network.localStatus()); return; }
      }
      let match;
      if ((match = /^\/api\/cameras\/([a-zA-Z0-9-]+)\/still$/.exec(url.pathname))) {
        if (req.method === 'POST') { json(res, await hub.refreshStill(match[1])); return; }
        if (['GET', 'HEAD'].includes(req.method)) { await sendFile(req, res, hub.stills.file(hub.store.camera(match[1]), url.searchParams.get('version')), 'image/jpeg'); return; }
      }
      if ((match = /^\/api\/recordings\/([a-f0-9]{24})\/(video|thumbnail)$/.exec(url.pathname)) && ['GET', 'HEAD'].includes(req.method)) {
        const item = await hub.library.get(match[1]);
        if (match[2] === 'thumbnail') await sendFile(req, res, await hub.library.thumbnail(match[1]), 'image/jpeg', { cache: true });
        else await sendFile(req, res, item.file, 'video/mp4', { download: url.searchParams.has('download') });
        return;
      }
      if ((match = /^\/api\/hls\/([a-f0-9]+)\/(index\.m3u8|index\d+\.ts)$/.exec(url.pathname)) && req.method === 'GET') {
        await sendFile(req, res, hub.hls.get(match[1], match[2]), types[path.extname(match[2])]); return;
      }
      if ((match = /^\/api\/live\/([a-f0-9]+)$/.exec(url.pathname)) && req.method === 'DELETE') { await hub.stopLive(match[1]); json(res, { stopped: true }); return; }
      if ((match = /^\/api\/cameras\/([a-zA-Z0-9-]+)\/(record|live|connect|ptz|settings)$/.exec(url.pathname)) && req.method === 'POST') {
        const input = await body(req);
        const [_, id, action] = match;
        if (action === 'record') json(res, await hub.record(id));
        else if (action === 'live') json(res, await hub.startLive(id, input.offerSdp));
        else if (action === 'connect') json(res, await hub.connectTapo(id, input));
        else if (action === 'ptz') { await hub.onvif.move(id, input.direction); json(res, { moved: true }); }
        else { await hub.updateCamera(id, input); json(res, { saved: true }); }
        return;
      }
      if (url.pathname === '/api/nest/config' && req.method === 'POST') { json(res, await hub.nest.configure(await body(req))); return; }
      if (url.pathname === '/api/nest/authorize' && req.method === 'POST') {
        if (!local || encrypted) throw new Error('Complete Google authorization at http://localhost:8770 on the server Mac.');
        json(res, { url: hub.nest.authorize() }); return;
      }
      if (url.pathname === '/api/nest/discover' && req.method === 'POST') { json(res, await hub.nest.discover()); hub.nest.startEvents(); hub.seedStills(); return; }
      json(res, { error: 'Not found.' }, 404);
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const message = ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'The requested recording is no longer available.' : error.message;
      json(res, { error: message }, error.status || (error.code === 'ENOENT' ? 404 : 400));
    }
  };
  const server = http.createServer(handler);
  server.requestTimeout = 120000;
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
    if (lan?.enabled || (lan === null && hub.store.config.network?.enabled)) {
      await network.start(handler, lan?.port ?? hub.store.config.network?.httpsPort ?? HTTPS_PORT);
      console.log(`Home network: ${network.publicStatus().urls.join(', ') || 'HTTPS enabled; waiting for a private network address'}`);
    }
  } catch (error) { await network.close(); server.close(); await hub.close(); throw error; }
  console.log(`Home Camera Hub: http://localhost:${server.address().port}`);
  return { hub, server, network, close: async () => { await network.close(); await hub.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}
