import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, scrypt, timingSafeEqual, X509Certificate, createPrivateKey } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, chmod, unlink } from 'node:fs/promises';
import { run } from '../process.js';
import { HubTrust } from './trust.js';

const derive = promisify(scrypt);
export const HTTPS_PORT = 8769;
const normalize = value => String(value || '').replace(/[-\s]/g, '').toLowerCase();

export function isLoopback(address = '') {
  return address === '::1' || address === '127.0.0.1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}
export function isPrivateAddress(address = '') {
  if (isLoopback(address)) return true;
  const ip = address.replace(/^::ffff:/, '');
  if (/^(fc|fd)[a-f0-9]{2}:/i.test(ip) || /^fe80:/i.test(ip)) return true;
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts.every(part => Number.isInteger(part) && part >= 0 && part <= 255) &&
    (parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31));
}
export function networkAddresses() {
  return [...new Set(Object.values(os.networkInterfaces()).flat().filter(item => item && item.family === 'IPv4' && !item.internal && isPrivateAddress(item.address)).map(item => item.address))];
}
export function networkNames() {
  const name = os.hostname().replace(/\.local$/i, '').toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ? [name, `${name}.local`] : [];
}

export class NetworkAccess {
  constructor(store, { addresses = networkAddresses, names = networkNames } = {}) {
    this.store = store;
    this.addresses = addresses;
    this.names = names;
    this.server = null;
    this.port = HTTPS_PORT;
    this.fingerprint = null;
    this.failures = new Map();
    this.revision = 0;
    this.certificatePath = path.join(path.dirname(store.secretPath), 'network', 'certificate.pem');
    this.keyPath = path.join(path.dirname(store.secretPath), 'network', 'private-key.pem');
    this.trust = new HubTrust(path.dirname(this.keyPath));
    this.preparingTrust = null;
  }
  async ensureCode() {
    if (!this.store.secrets.network?.accessCode || !this.store.secrets.network?.hash || !this.store.secrets.network?.salt) await this.rotate();
  }
  async rotate() {
    const raw = randomBytes(12).toString('hex');
    const accessCode = raw.match(/.{8}/g).join('-');
    const salt = randomBytes(16).toString('hex');
    const hash = (await derive(raw, salt, 32)).toString('hex');
    // Like provider credentials, the recovery code lives only in owner-readable
    // private state. Only a loopback management request may retrieve it.
    this.store.secrets.network = { accessCode, salt, hash, createdAt: new Date().toISOString() };
    await this.store.persist('secrets');
    this.revision++;
    this.failures.clear();
    return accessCode;
  }
  async verify(code, address) {
    const now = Date.now();
    for (const [key, value] of this.failures) if (value.expires < now) this.failures.delete(key);
    const record = this.failures.get(address);
    if (record?.count >= 5) throw Object.assign(new Error('Too many attempts. Try again in ten minutes.'), { status: 429 });
    const settings = this.store.secrets.network;
    if (!settings) return false;
    const value = normalize(code);
    let valid = false;
    if (/^[a-f0-9]{24}$/.test(value)) {
      const hash = await derive(value, settings.salt, 32);
      const expected = Buffer.from(settings.hash, 'hex');
      valid = hash.length === expected.length && timingSafeEqual(hash, expected);
    }
    if (valid) this.failures.delete(address);
    else {
      if (this.failures.size >= 1000) this.failures.delete(this.failures.keys().next().value);
      this.failures.set(address, { count: (record?.count || 0) + 1, expires: record?.expires || now + 600000 });
    }
    return valid;
  }
  async certificate() {
    await this.trust.load();
    const addresses = [...new Set(['127.0.0.1', ...this.addresses()])];
    const names = [...new Set(['localhost', ...this.names()])];
    try {
      const certificate = await readFile(this.certificatePath);
      const key = await readFile(this.keyPath);
      const parsed = new X509Certificate(certificate);
      if (parsed.checkPrivateKey(createPrivateKey(key)) && (!this.trust.root || this.trust.signs(parsed)) && Date.parse(parsed.validTo) > Date.now() + 7 * 86400000 && addresses.every(address => parsed.checkIP(address)) && names.every(name => parsed.checkHost(name))) {
        this.fingerprint = parsed.fingerprint256;
        return { cert: certificate, key };
      }
    } catch {}
    const directory = path.dirname(this.keyPath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const configuration = path.join(directory, 'certificate.cnf');
    const altNames = [...names.map((name, i) => `DNS.${i + 1} = ${name}`), ...addresses.map((address, i) => `IP.${i + 1} = ${address}`)].join('\n');
    await writeFile(configuration, `[req]\nprompt = no\ndistinguished_name = subject\nx509_extensions = extensions\n[subject]\nCN = Home Camera Hub\n[extensions]\nsubjectAltName = @names\nbasicConstraints = critical,CA:FALSE\nkeyUsage = critical,digitalSignature,keyEncipherment\nextendedKeyUsage = serverAuth\n[names]\n${altNames}\n`, { mode: 0o600 });
    try {
      if (this.trust.root) await this.trust.issue(await readFile(configuration, 'utf8'), this.certificatePath, this.keyPath);
      else await run('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:3072', '-sha256', '-nodes', '-keyout', this.keyPath,
        '-out', this.certificatePath, '-days', '397', '-config', configuration], { timeoutMs: 30000 });
      await chmod(this.keyPath, 0o600);
      await chmod(this.certificatePath, 0o600);
    } finally { await unlink(configuration).catch(() => {}); }
    const certificate = await readFile(this.certificatePath);
    this.fingerprint = new X509Certificate(certificate).fingerprint256;
    return { cert: certificate, key: await readFile(this.keyPath) };
  }
  async prepareTrust() {
    if (!this.server) throw new Error('Enable local network access first.');
    if (!this.preparingTrust) this.preparingTrust = (async () => {
      await this.trust.create();
      const credentials = await this.certificate();
      this.server.setSecureContext(credentials);
      return this.localStatus();
    })().finally(() => { this.preparingTrust = null; });
    return this.preparingTrust;
  }
  async start(handler, port = HTTPS_PORT) {
    if (this.server) return;
    await this.ensureCode();
    const credentials = await this.certificate();
    const server = https.createServer({ ...credentials, minVersion: 'TLSv1.2' }, handler);
    server.requestTimeout = 120000;
    try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '0.0.0.0', resolve); }); }
    catch (error) { server.close(); throw error; }
    this.server = server;
    this.port = server.address().port;
  }
  allowedHosts() { return ['localhost', '127.0.0.1', ...this.addresses(), ...this.names()].map(host => `${host}:${this.port}`); }
  publicStatus() {
    return { enabled: Boolean(this.server), httpsPort: this.port,
      urls: this.server ? this.addresses().map(address => `https://${address}:${this.port}`) : [],
      hostnameUrl: this.server && this.names()[1] ? `https://${this.names()[1]}:${this.port}` : null,
      certificateFingerprint: this.fingerprint, trustReady: Boolean(this.trust.root), rootFingerprint: this.trust.root?.fingerprint256 || null };
  }
  localStatus() { return { ...this.publicStatus(), accessCode: this.store.secrets.network?.accessCode || '' }; }
  async close() {
    if (!this.server) return;
    const server = this.server; this.server = null;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
