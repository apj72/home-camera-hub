import test from 'node:test';
import assert from 'node:assert/strict';
import { localIp, macAddress, parseArp, deviceNetwork, onvifMac } from '../src/hub/device-network.js';

test('DHCP fields accept private IPv4 and normalize unicast MACs without interpreting arbitrary IDs', () => {
  assert.equal(localIp(' 192.168.50.20 '), '192.168.50.20');
  for (const value of ['8.8.8.8', '127.0.0.1', '192.168.50.999', 'camera.local']) assert.equal(localIp(value), '');
  for (const value of ['aabbccddee00', 'AA-BB-CC-DD-EE-00', 'aa:bb:cc:dd:ee:0']) assert.equal(macAddress(value), 'AA:BB:CC:DD:EE:00');
  for (const value of ['123456789', 'invalid', 'FF:FF:FF:FF:FF:FF', '00:00:00:00:00:00', '01:00:5E:00:00:01']) assert.equal(macAddress(value), '');
});

test('neighbour cache only matches known camera addresses, and ambiguous matches stay unknown', () => {
  const entries = parseArp('? (192.168.50.20) at aa:bb:cc:dd:ee:0 on en0 ifscope [ethernet]\n? (192.168.50.21) at (incomplete) on en0\n? (192.168.50.25) at 2:3:4:5:6:7 on en0');
  assert.equal(entries.length, 2);
  const ring = { provider: 'ring' }, device = { data: { device_id: 'aabbccddee00' } };
  const network = deviceNetwork(ring, device, null, null, entries);
  assert.equal(network.macAddress, 'AA:BB:CC:DD:EE:00');
  assert.equal(network.ipAddress, '192.168.50.20');
  assert.equal(network.ipSource, 'LAN neighbour cache');
  assert.equal(deviceNetwork(ring, { data: { id: '1234' } }, null, null, entries).macAddress, '');
  assert.equal(deviceNetwork(ring, device, null, null, [...entries, { ip: '192.168.50.22', mac: network.macAddress }]).ipAddress, '');
  assert.equal(deviceNetwork({ provider: 'nest' }, null, null, null, entries).ipAddress, '');
});

test('saved addresses override detected values and known Tapo IP can resolve its MAC', () => {
  const network = deviceNetwork({ provider: 'nest', ipAddress: '192.168.50.30', macAddress: 'aa:bb:cc:dd:ee:02' });
  assert.equal(network.ipSource, 'Saved manually');
  assert.equal(network.savedMac, 'AA:BB:CC:DD:EE:02');
  const tapo = deviceNetwork({ provider: 'tapo' }, null, null, { host: '192.168.50.31', password: 'secret' }, [{ ip: '192.168.50.31', mac: 'AA:BB:CC:DD:EE:04' }]);
  assert.equal(tapo.macAddress, 'AA:BB:CC:DD:EE:04');
  assert.ok(!JSON.stringify(tapo).includes('secret'));
});

test('ONVIF selects the interface using the camera connection IP', () => {
  const interfaces = [{ enabled: true, info: { hwAddress: 'AA:BB:CC:DD:EE:02' }, IPv4: { config: { fromDHCP: { address: '192.168.50.31' } } } },
    { enabled: true, info: { hwAddress: 'AA:BB:CC:DD:EE:04' }, IPv4: { config: { manual: [{ address: '192.168.50.32' }] } } }];
  assert.equal(onvifMac(interfaces, '192.168.50.32'), 'AA:BB:CC:DD:EE:04');
  assert.equal(onvifMac(interfaces, '192.168.50.99'), '');
});
