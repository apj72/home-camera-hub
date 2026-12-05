import { isIPv4 } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export function localIp(value) {
  if (typeof value !== 'string' || !isIPv4(value.trim())) return '';
  const ip = value.trim(), parts = ip.split('.').map(Number);
  return parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 192 && parts[1] === 168) ? ip : '';
}
export function macAddress(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  let hex;
  if (/^[a-f\d]{12}$/i.test(text)) hex = text;
  else if (/^[a-f\d]{1,2}(:[a-f\d]{1,2}){5}$/i.test(text)) hex = text.split(':').map(part => part.padStart(2, '0')).join('');
  else if (/^[a-f\d]{2}(-[a-f\d]{2}){5}$/i.test(text)) hex = text.replaceAll('-', '');
  else return '';
  if (/^0{12}$|^f{12}$/i.test(hex) || (parseInt(hex.slice(0, 2), 16) & 1)) return '';
  return hex.toUpperCase().match(/../g).join(':');
}
export function parseArp(text) {
  return text.split('\n').flatMap(line => {
    const match = /\(([\d.]+)\) at ([\da-f:]+)\b/i.exec(line);
    const ip = localIp(match?.[1]), mac = macAddress(match?.[2]);
    return ip && mac ? [{ ip, mac }] : [];
  });
}

// Read the existing neighbour cache only; never scan the network or wake cameras.
export class NeighbourCache {
  constructor() { this.entries = []; this.expires = 0; this.pending = null; }
  async read() {
    if (process.platform !== 'darwin') return [];
    if (Date.now() < this.expires) return this.entries;
    if (!this.pending) this.pending = exec('/usr/sbin/arp', ['-an'], { timeout: 2000, maxBuffer: 1024 * 1024 })
      .then(({ stdout }) => { this.entries = parseArp(stdout); })
      .catch(() => { this.entries = []; })
      .finally(() => { this.expires = Date.now() + 60000; this.pending = null; });
    await this.pending;
    return this.entries;
  }
}

export function deviceNetwork(camera, device, check, tapo, neighbours = []) {
  const data = device?.data || {};
  const reportedMac = macAddress(data.mac_address || data.macaddress || data.device_id || check?.macAddress);
  const reportedIp = localIp(tapo?.host || data.local_ip || data.health?.local_ip);
  const savedIp = localIp(camera.ipAddress), savedMac = macAddress(camera.macAddress);
  const mac = savedMac || reportedMac;
  const matches = neighbours.filter(entry => mac ? entry.mac === mac : (savedIp || reportedIp) && entry.ip === (savedIp || reportedIp));
  const neighbour = matches.length === 1 ? matches[0] : null;
  const ipAddress = savedIp || reportedIp || neighbour?.ip || '';
  const macValue = mac || neighbour?.mac || '';
  return { ipAddress, macAddress: macValue,
    ipSource: savedIp ? 'Saved manually' : reportedIp ? (camera.provider === 'tapo' ? 'Tapo connection' : 'Ring') : neighbour ? 'LAN neighbour cache' : '',
    macSource: savedMac ? 'Saved manually' : reportedMac ? (camera.provider === 'tapo' ? 'ONVIF' : 'Ring') : neighbour ? 'LAN neighbour cache' : '',
    savedIp, savedMac };
}

export function onvifMac(interfaces, host) {
  const enabled = (Array.isArray(interfaces) ? interfaces : []).filter(item => item.enabled !== false);
  const match = enabled.find(item => [item.IPv4, item.ipv4].some(config => [config?.config?.manual, config?.config?.fromDHCP].flat().some(address => address?.address === host)));
  return macAddress((match || (enabled.length === 1 ? enabled[0] : null))?.info?.hwAddress);
}
