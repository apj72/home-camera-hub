import { Cam } from 'onvif/compatibility';
import { onvifMac } from './device-network.js';

export function eventType(event) {
  const json = JSON.stringify(event);
  const active = /"(?:Value|value)"\s*:\s*(?:true|"true"|"1")/i.test(json) || /"(?:IsMotion|State|LogicalState)"\s*:\s*(?:true|"true"|"1")/i.test(json);
  if (!active || !/Motion|Human|Person|People|CellMotion|FieldDetector/i.test(json)) return null;
  return /Human|Person|People/i.test(json) ? 'person' : 'motion';
}

export class TapoOnvif {
  constructor() { this.connections = new Map(); }
  async connect(id, credentials, onEvent) {
    await this.disconnect(id);
    const cam = await new Promise((resolve, reject) => {
      const instance = new Cam({ hostname: credentials.host, port: credentials.onvifPort || 2020, username: credentials.username, password: credentials.password,
        timeout: 10000, preserveAddress: true }, error => error ? reject(new Error('ONVIF connection failed. Check the Camera Account and port 2020.')) : resolve(instance));
    });
    const state = { cam, connected: true, eventsReady: false, error: null };
    this.connections.set(id, state);
    cam.on('error', () => { state.error = 'Tapo event connection needs attention.'; state.eventsReady = false; });
    cam.on('event', event => {
      state.eventsReady = true;
      const type = eventType(event);
      if (type) void onEvent(type).catch(() => { state.error = 'An event could not be recorded.'; });
    });
    const interfaces = await new Promise(resolve => cam.getNetworkInterfaces((error, data) => resolve(error ? [] : data)));
    return { connected: true, ptz: Boolean(cam.capabilities?.PTZ || cam.capabilities?.ptz), eventsReady: state.eventsReady, macAddress: onvifMac(interfaces, credentials.host) };
  }
  async move(id, direction) {
    const connection = this.connections.get(id);
    if (!connection) throw new Error('Connect and test this camera’s ONVIF service first.');
    const vectors = { left: [-0.35, 0], right: [0.35, 0], up: [0, 0.35], down: [0, -0.35] };
    if (direction === 'stop') return new Promise((resolve, reject) => connection.cam.stop(error => error ? reject(new Error('Camera movement could not be stopped.')) : resolve()));
    if (!vectors[direction]) throw new Error('Choose left, right, up, down or stop.');
    const [x, y] = vectors[direction];
    await new Promise((resolve, reject) => connection.cam.continuousMove({ x, y, zoom: 0, timeout: 0.4 }, error => error ? reject(new Error('Camera did not accept the pan/tilt command.')) : resolve()));
    setTimeout(() => connection.cam.stop(() => {}), 500);
  }
  async disconnect(id) {
    const state = this.connections.get(id);
    if (!state) return;
    this.connections.delete(id);
    await new Promise(resolve => { const timer = setTimeout(resolve, 2000); state.cam.close(() => { clearTimeout(timer); resolve(); }); });
  }
  async close() { await Promise.all([...this.connections.keys()].map(id => this.disconnect(id))); }
}
