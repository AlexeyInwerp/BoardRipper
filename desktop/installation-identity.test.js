'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInstallationIdentity, fingerprintFor } = require('./installation-identity');

function fixture(encryption = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtit-install-id-'));
  const safeStorage = {
    isEncryptionAvailable: () => encryption,
    encryptString: value => Buffer.from(value).reverse(),
    decryptString: value => Buffer.from(value).reverse().toString(),
  };
  return { dir, safeStorage, identity: createInstallationIdentity({ app: { getPath: () => dir }, safeStorage }), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('creates a UUIDv4 and P-256 identity without TPM', () => {
  const f = fixture(); try {
    const id = f.identity.getIdentity();
    assert.equal(id.status, 'ok');
    assert.match(id.installationId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const key = crypto.createPublicKey({ key: Buffer.from(id.publicKey, 'base64'), format: 'der', type: 'spki' });
    assert.equal(key.asymmetricKeyType, 'ec');
    assert.equal(key.asymmetricKeyDetails.namedCurve, 'prime256v1');
    assert.equal(id.provider, 'software-p256');
  } finally { f.cleanup(); }
});

test('persists the same identity across instances', () => {
  const f = fixture(); try {
    const first = f.identity.getIdentity();
    const second = createInstallationIdentity({ app: { getPath: () => f.dir }, safeStorage: f.safeStorage }).getIdentity();
    assert.equal(second.installationId, first.installationId);
    assert.equal(second.fingerprint, first.fingerprint);
    assert.equal(second.publicKey, first.publicKey);
  } finally { f.cleanup(); }
});

test('fresh installations receive distinct identities', () => {
  const a = fixture(), b = fixture(); try {
    assert.notEqual(a.identity.getIdentity().fingerprint, b.identity.getIdentity().fingerprint);
  } finally { a.cleanup(); b.cleanup(); }
});

test('signs server challenge using persisted software key', () => {
  const f = fixture(); try {
    const identity = f.identity.getIdentity();
    const challenge = crypto.randomBytes(32);
    const proof = f.identity.signChallenge(challenge.toString('base64'));
    const pub = crypto.createPublicKey({ key: Buffer.from(identity.publicKey, 'base64'), format: 'der', type: 'spki' });
    assert.equal(proof.status, 'ok');
    assert.equal(crypto.verify('sha256', challenge, pub, Buffer.from(proof.signature, 'base64')), true);
  } finally { f.cleanup(); }
});

test('rejects malformed challenge', () => {
  const f = fixture(); try {
    assert.equal(f.identity.signChallenge('short').status, 'invalid_input');
  } finally { f.cleanup(); }
});

test('fails closed when safeStorage is unavailable', () => {
  const f = fixture(false); try {
    assert.equal(f.identity.getIdentity().code, 'installation_identity_unavailable');
  } finally { f.cleanup(); }
});

test('does not silently regenerate a corrupt identity', () => {
  const f = fixture(); try {
    f.identity.getIdentity();
    fs.writeFileSync(path.join(f.dir, 'licensing', 'installation-identity.bin'), 'corrupt');
    const next = createInstallationIdentity({ app: { getPath: () => f.dir }, safeStorage: f.safeStorage }).getIdentity();
    assert.equal(next.code, 'installation_identity_corrupt');
  } finally { f.cleanup(); }
});

test('fingerprint binds installation UUID and public key', () => {
  const f = fixture(); try {
    const a = f.identity.getIdentity();
    assert.notEqual(a.fingerprint, fingerprintFor('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Buffer.from(a.publicKey, 'base64')));
  } finally { f.cleanup(); }
});
