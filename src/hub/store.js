import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { stateDirectory, writePrivateJson } from '../config.js';
import { localIp, macAddress } from './device-network.js';
import { credentials } from '../credentials.js';

export function defaultInventory(ringConfig) {
  return [
    ...ringConfig.cameras.map(camera => ({ id: `ring-${camera.id}`, provider: 'ring', providerId: camera.id, name: camera.name, location: camera.name, enabled: camera.enabled })),
    { id: 'nest-1', provider: 'nest', name: 'Nest camera 1', location: 'Not positioned', enabled: false },
    { id: 'nest-2', provider: 'nest', name: 'Nest camera 2', location: 'Not positioned', enabled: false },
    { id: 'nest-3', provider: 'nest', name: 'Nest camera 3', location: 'Not positioned', enabled: false },
    { id: 'tapo-outdoor', provider: 'tapo', name: 'Tapo camera', location: 'Not positioned', enabled: false },
    ...(ringConfig.cameras.length < 3 ? [{ id: 'ring-unassigned', provider: 'ring', name: 'Ring camera', location: 'Not positioned', enabled: false }] : []),
  ];
}

export class HubStore {
  constructor(ringConfig, { directory = stateDirectory, privateDirectory = stateDirectory, credentialStore = credentials(privateDirectory) } = {}) {
    this.configPath = path.join(directory, 'hub.config.json');
    this.secretPath = path.join(privateDirectory, 'hub-secrets.json');
    this.eventPath = path.join(directory, '.cache', 'hub-events.json');
    this.config = { cameras: defaultInventory(ringConfig) };
    this.secrets = { tapo: {}, nest: {} };
    this.events = [];
    this.pending = Promise.resolve();
    this.credentialStore = credentialStore;
  }
  async load() {
    for (const [file, key] of [[this.configPath, 'config'], [this.eventPath, 'events']]) {
      try { this[key] = JSON.parse(await readFile(file, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw new Error(`Cannot read ${path.basename(file)}. Restore its valid JSON before starting.`); }
    }
    this.secrets = await this.credentialStore.read('hub') || { tapo: {}, nest: {} };
    if (!Array.isArray(this.config.cameras) || !Array.isArray(this.events)) throw new Error('Invalid camera hub configuration.');
    const ids = new Set();
    for (const camera of this.config.cameras) {
      if (!camera || typeof camera.id !== 'string' || !/^[a-zA-Z0-9-]+$/.test(camera.id) || ids.has(camera.id) || !['ring', 'nest', 'tapo'].includes(camera.provider)) throw new Error('Invalid or duplicate camera in hub.config.json.');
      ids.add(camera.id);
    }
    return this;
  }
  persist(kind = 'config') {
    const target = kind === 'secrets' ? this.secretPath : kind === 'events' ? this.eventPath : this.configPath;
    const value = JSON.parse(JSON.stringify(this[kind]));
    const operation = this.pending.then(() => kind === 'secrets' ? this.credentialStore.write('hub', value) : writePrivateJson(target, value));
    this.pending = operation.catch(() => {});
    return operation;
  }
  camera(id) {
    const camera = this.config.cameras.find(camera => camera.id === id);
    if (!camera) throw Object.assign(new Error('Camera not found.'), { status: 404 });
    return camera;
  }
  async updateCamera(id, update) {
    const camera = this.camera(id);
    // Validate before mutating any fields, so a rejected address cannot partly save settings.
    const network = {};
    for (const [key, normalize, message] of [['ipAddress', localIp, 'Enter a private local IPv4 address, or leave it blank.'], ['macAddress', macAddress, 'Enter a valid MAC address, or leave it blank.']]) {
      if (update[key] === undefined) continue;
      if (typeof update[key] !== 'string') throw new Error(message);
      network[key] = normalize(update[key]);
      if (update[key].trim() && !network[key]) throw new Error(message);
    }
    if (update.name !== undefined) {
      if (typeof update.name !== 'string' || !update.name.trim() || update.name.length > 80) throw new Error('Choose a camera name between 1 and 80 characters.');
      camera.name = update.name.trim();
    }
    if (update.location !== undefined) {
      if (typeof update.location !== 'string' || update.location.length > 80) throw new Error('Location must be no more than 80 characters.');
      camera.location = update.location.trim();
    }
    if (update.enabled !== undefined) {
      if (typeof update.enabled !== 'boolean') throw new Error('Enabled must be true or false.');
      camera.enabled = update.enabled;
    }
    if (update.providerId !== undefined) {
      if (typeof update.providerId !== 'string' || update.providerId.length > 300) throw new Error('Invalid provider device ID.');
      camera.providerId = update.providerId;
    }
    Object.assign(camera, network);
    await this.persist();
    return camera;
  }
  async event(cameraId, type, details = {}) {
    const event = { id: randomUUID(), cameraId, type, at: new Date().toISOString(), ...details };
    this.events.unshift(event);
    this.events = this.events.slice(0, 1500);
    await this.persist('events');
    return event;
  }
}
