'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validatePublicKey, validateServerUrl, loadLicenseConfig } = require('./license-config');

test('accepts only Ed25519 SPKI public keys', () => {
  const pair = crypto.generateKeyPairSync('ed25519');
  const key = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.equal(validatePublicKey(key), key);
  assert.equal(validatePublicKey('not-a-key'), '');
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.equal(validatePublicKey(rsa), '');
});

test('requires HTTPS except loopback development endpoints', () => {
  assert.equal(validateServerUrl('https://license.example.com/'), 'https://license.example.com');
  assert.equal(validateServerUrl('http://127.0.0.1:8788'), 'http://127.0.0.1:8788');
  assert.equal(validateServerUrl('http://license.example.com'), '');
});

test('packaged configuration ignores environment overrides', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtit-license-config-'));
  const pair = crypto.generateKeyPairSync('ed25519');
  const key = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  try {
    fs.writeFileSync(path.join(dir, 'licensing-public-config.json'), JSON.stringify({ publicKey: key, serverUrl: 'https://license.example.com' }));
    const config = loadLicenseConfig({ appPath: dir, isPackaged: true, env: { DTIT_LICENSE_PUBLIC_KEY: 'bad', DTIT_LICENSE_SERVER_URL: 'http://evil.example' } });
    assert.equal(config.configured, true);
    assert.equal(config.publicKey, key);
    assert.equal(config.serverUrl, 'https://license.example.com');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
