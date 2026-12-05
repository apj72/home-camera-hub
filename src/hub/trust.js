import path from 'node:path';
import { readFile, writeFile, mkdir, mkdtemp, rename, rm, chmod } from 'node:fs/promises';
import { X509Certificate, createPrivateKey, createHash, randomBytes } from 'node:crypto';
import { run } from '../process.js';

// This authority is opt-in. Existing installations retain their original TLS
// certificate until the owner prepares iPhone access through local management.
export class HubTrust {
  constructor(directory) {
    this.directory = directory;
    this.certificatePath = path.join(directory, 'root-ca.pem');
    this.keyPath = path.join(directory, 'root-private-key.pem');
    this.root = null;
  }
  async load() {
    let certificate, key;
    try { certificate = await readFile(this.certificatePath); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { key = await readFile(this.keyPath); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!certificate && !key) { this.root = null; return null; }
    if (!certificate || !key) throw new Error('The hub trust certificate or private key is missing. Restore the network folder from your private backup.');
    const parsed = new X509Certificate(certificate);
    if (!parsed.ca || !parsed.checkPrivateKey(createPrivateKey(key)) || !parsed.verify(parsed.publicKey) || Date.parse(parsed.validTo) < Date.now() + 400 * 86400000)
      throw new Error('The hub trust certificate needs attention. Restore a valid network folder from your private backup.');
    this.root = parsed;
    return parsed;
  }
  async create() {
    if (await this.load()) return;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = await mkdtemp(path.join(this.directory, '.trust-'));
    try {
      const config = path.join(temporary, 'root.cnf');
      await writeFile(config, '[req]\nprompt = no\ndistinguished_name = subject\nx509_extensions = extensions\n[subject]\nCN = Home Camera Hub Local CA\n[extensions]\nbasicConstraints = critical,CA:TRUE,pathlen:0\nkeyUsage = critical,keyCertSign,cRLSign\nsubjectKeyIdentifier = hash\n', { mode: 0o600 });
      await run('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:3072', '-sha256', '-nodes', '-days', '3650', '-config', config,
        '-keyout', path.join(temporary, 'key.pem'), '-out', path.join(temporary, 'root.pem')], { timeoutMs: 30000 });
      for (const [name, destination] of [['key.pem', this.keyPath], ['root.pem', this.certificatePath]]) {
        await chmod(path.join(temporary, name), 0o600); await rename(path.join(temporary, name), destination);
      }
      await this.load();
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
  signs(certificate) { return Boolean(this.root && certificate.checkIssued(this.root) && certificate.verify(this.root.publicKey)); }
  async issue(configuration, certificatePath, keyPath) {
    if (!this.root) throw new Error('Prepare iPhone access on the server Mac first.');
    const temporary = await mkdtemp(path.join(this.directory, '.certificate-'));
    try {
      const config = path.join(temporary, 'leaf.cnf'), key = path.join(temporary, 'key.pem'), request = path.join(temporary, 'request.pem'), cert = path.join(temporary, 'certificate.pem');
      await writeFile(config, configuration, { mode: 0o600 });
      await run('/usr/bin/openssl', ['req', '-new', '-newkey', 'rsa:3072', '-nodes', '-sha256', '-config', config, '-keyout', key, '-out', request], { timeoutMs: 30000 });
      await run('/usr/bin/openssl', ['x509', '-req', '-in', request, '-CA', this.certificatePath, '-CAkey', this.keyPath, '-set_serial', `0x${randomBytes(16).toString('hex')}`,
        '-days', '397', '-sha256', '-extfile', config, '-extensions', 'extensions', '-out', cert], { timeoutMs: 30000 });
      for (const [source, destination] of [[key, keyPath], [cert, certificatePath]]) { await chmod(source, 0o600); await rename(source, destination); }
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
  profile() {
    if (!this.root) throw new Error('Prepare iPhone access on the server Mac first.');
    const id = createHash('sha256').update(this.root.raw).digest('hex');
    const uuid = value => `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20, 32)}`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PayloadType</key><string>Configuration</string><key>PayloadVersion</key><integer>1</integer>
<key>PayloadIdentifier</key><string>local.home-camera-hub.trust.${id}</string>
<key>PayloadUUID</key><string>${uuid(id)}</string><key>PayloadDisplayName</key><string>Home Camera Hub</string>
<key>PayloadDescription</key><string>Trust the HTTPS certificate of your home camera hub. Compare the root fingerprint with the server Mac before enabling full trust.</string>
<key>PayloadContent</key><array><dict><key>PayloadType</key><string>com.apple.security.root</string>
<key>PayloadVersion</key><integer>1</integer><key>PayloadIdentifier</key><string>local.home-camera-hub.root.${id}</string>
<key>PayloadUUID</key><string>${uuid(id.slice(32))}</string><key>PayloadDisplayName</key><string>Home Camera Hub Local CA</string>
<key>PayloadCertificateFileName</key><string>Home Camera Hub.cer</string><key>PayloadContent</key><data>${this.root.raw.toString('base64')}</data>
</dict></array></dict></plist>`;
  }
}
