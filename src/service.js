import path from 'node:path';
import os from 'node:os';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { projectDirectory, stateDirectory } from './config.js';
import { run } from './process.js';
import { setTimeout as delay } from 'node:timers/promises';

const label = 'local.home-camera-hub';
export const servicePath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
const logDirectory = path.join(stateDirectory, 'logs');
const escapeXml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');

export function makePlist(directory = projectDirectory) {
  const args = ['/usr/bin/caffeinate', '-i', '/bin/bash', path.join(directory, 'scripts', 'run.sh'), 'start'];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map(arg => `<string>${escapeXml(arg)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${escapeXml(directory)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string><key>RING_RECORDER_STATE_DIR</key><string>${escapeXml(stateDirectory)}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>Umask</key><integer>63</integer>
<key>ThrottleInterval</key><integer>60</integer>
<key>StandardOutPath</key><string>${escapeXml(path.join(logDirectory, 'service.log'))}</string>
<key>StandardErrorPath</key><string>${escapeXml(path.join(logDirectory, 'service-error.log'))}</string>
</dict></plist>\n`;
}

export async function service(action) {
  if (process.platform !== 'darwin') throw new Error('Automatic startup is supported on macOS only.');
  const domain = `gui/${process.getuid()}`;
  if (action === 'print') { console.log(makePlist()); return; }
  if (action === 'status') {
    try { console.log(await run('/bin/launchctl', ['print', `${domain}/${label}`])); }
    catch { console.log('Background service is not loaded.'); }
    return;
  }
  if (action === 'install') {
    await mkdir(path.dirname(servicePath), { recursive: true });
    await mkdir(logDirectory, { recursive: true, mode: 0o700 });
    await writeFile(servicePath, makePlist(), { mode: 0o600 });
    // bootout is allowed to fail when the service has never been installed.
    await run('/bin/launchctl', ['bootout', `${domain}/${label}`]).catch(() => {});
    // launchd can briefly retain an unloaded job after bootout returns.
    // Retry that handover instead of treating a transient EIO as an install failure.
    let loaded = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try { await run('/bin/launchctl', ['bootstrap', domain, servicePath]); loaded = true; break; }
      catch (error) { if (attempt === 3) throw error; await delay(500 * (attempt + 1)); }
    }
    if (!loaded) throw new Error('macOS could not load the recorder service.');
    console.log('Background recorder installed. It starts when you log in and keeps the Mac awake while allowing its screen to sleep.');
    console.log(`Logs: ${logDirectory}`);
    return;
  }
  if (action === 'uninstall') {
    await run('/bin/launchctl', ['bootout', `${domain}/${label}`]).catch(() => {});
    await unlink(servicePath).catch(error => { if (error.code !== 'ENOENT') throw error; });
    console.log('Background recorder removed. Recordings and private Ring login were kept.');
    return;
  }
  throw new Error('Use npm run service -- print|install|status|uninstall');
}
