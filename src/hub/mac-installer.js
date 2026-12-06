import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import { projectDirectory } from '../config.js';
import { isPrivateAddress, isLoopback } from './network.js';
import { run } from '../process.js';

export function installerAddress(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || !url.port || url.search || url.hash || url.pathname !== '/' ||
      !((isPrivateAddress(url.hostname) && !isLoopback(url.hostname)) || /^[a-z0-9][a-z0-9-]*\.local$/.test(url.hostname)))
    throw new Error('The Mac installer requires a private HTTPS hub address.');
  return url.origin;
}

// The archive is generated on the actual server. No provider secrets, private
// TLS keys, access code or deployment-specific files enter the source release.
export async function macTrustInstaller(network) {
  if (!network.server || !network.trust.root) throw new Error('Prepare trusted device access on the server Mac first.');
  const status = network.publicStatus();
  const address = installerAddress(status.urls[0] || status.hostnameUrl);
  const root = network.trust.root;
  const leaf = await readFile(network.certificatePath);
  if (!network.trust.signs(new X509Certificate(leaf))) throw new Error('The hub certificate is not signed by the prepared root. Prepare trusted access again.');
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'camera-hub-mac-trust-'));
  try {
    const folder = path.join(temporary, 'Camera Hub Mac Setup');
    await mkdir(folder);
    await writeFile(path.join(folder, 'Trust Camera Hub.command'), await readFile(path.join(projectDirectory, 'scripts/trust-mac.sh')), { mode: 0o755 });
    await writeFile(path.join(folder, 'hub-root.pem'), root.toString());
    await writeFile(path.join(folder, 'hub-server.pem'), leaf);
    await writeFile(path.join(folder, 'hub-url.txt'), address + '\n');
    await writeFile(path.join(folder, 'root-fingerprint.txt'), root.fingerprint256 + '\n');
    await writeFile(path.join(folder, 'Read me.txt'), `Home Camera Hub — Mac browser trust\n\n1. Copy this complete folder to the Mac you use to view the hub.\n2. Double-click Trust Camera Hub.command. Approve macOS certificate authorization if requested.\n3. Quit and reopen your browser, then open ${address}\n\nThe installer needs no Node.js, Homebrew or configuration profile. It checks the public certificate and HTTPS connection before adding SSL trust for this hub hostname to your current Mac account. It skips changes when macOS already trusts the hub. It never opens or modifies your browser.\n\nCompare the root fingerprint with Network access on the server Mac:\n${root.fingerprint256}\n\nA downloaded command is not notarized. If macOS blocks it, review the script and use System Settings → Privacy & Security → Open Anyway for this installer only. Do not disable Gatekeeper globally.\n\nTerminal options, from this folder:\n/bin/bash './Trust Camera Hub.command' --check\n/bin/bash './Trust Camera Hub.command' --remove\n\n--check validates without changing Keychain/trust. --remove removes this certificate's user trust settings (and any other user trust settings for the same root); it leaves the public certificate in Keychain.\n\nThis folder contains only public certificates, the hub URL, fingerprint and installer. Keep it out of public Git because the address identifies your deployment. No private keys, passwords or camera tokens are included.\n`);
    const archive = path.join(temporary, 'Camera-Hub-Mac-Setup.zip');
    await run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--keepParent', folder, archive], { timeoutMs: 30000 });
    return await readFile(archive);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
