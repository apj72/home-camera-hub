import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

// Resolve from Ring itself so a nested, outdated copy cannot silently defeat
// the dependency override. All keys and notifications here are synthetic.
const require = createRequire(import.meta.url);
const ringRequire = createRequire(require.resolve('ring-client-api'));
const pushEntry = ringRequire.resolve('@eneris/push-receiver');
const pushRequire = createRequire(pushEntry);
const decrypt = pushRequire(path.join(path.dirname(pushEntry), 'utils', 'decrypt.js')).default;
const ece = pushRequire('http_ece');

for (const reorder of [false, true]) {
  test(`Ring push decrypts a valid message with multi-parameter headers${reorder ? ' in a different order' : ''}`, () => {
    const sender = createECDH('prime256v1');
    const receiver = createECDH('prime256v1');
    sender.generateKeys(); receiver.generateKeys();
    const salt = randomBytes(16).toString('base64');
    const authSecret = randomBytes(16).toString('base64');
    const payload = { android_config: { category: 'com.ring.motion' }, data: { event: { ding: { id: 'synthetic-event' } } } };
    const encrypted = ece.encrypt(Buffer.from(JSON.stringify(payload)), {
      version: 'aesgcm', privateKey: sender, dh: receiver.getPublicKey('base64'), salt, authSecret,
    });
    const dh = sender.getPublicKey('base64');
    const signature = randomBytes(65).toString('base64');
    const message = { rawData: encrypted, appData: [
      { key: 'crypto-key', value: reorder ? `p256ecdsa=${signature}; dh=${dh}` : `dh=${dh}; p256ecdsa=${signature}` },
      { key: 'encryption', value: reorder ? `rs=4096; salt=${salt}` : `salt=${salt}; rs=4096` },
    ] };
    assert.deepEqual(decrypt(message, { privateKey: receiver.getPrivateKey('base64'), authSecret }), payload);
  });
}
