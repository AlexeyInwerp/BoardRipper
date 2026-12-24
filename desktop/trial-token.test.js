'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyTrialToken, createTrialTokenStore, TRIAL_MS } = require('./trial-token');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtit-trial-token-'));
  const pair = crypto.generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const fingerprint = 'a'.repeat(64);
  let current = Date.UTC(2026, 0, 1);
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value).reverse(),
    decryptString: value => Buffer.from(value).reverse().toString(),
  };
  function token(overrides = {}) {
    const started = Math.floor(current / 1000);
    const claims = {
      type: 'trial', product: 'DTIT_REPAIR_AI',
      trial_id: '123e4567-e89b-42d3-a456-426614174000',
      device_fingerprint: fingerprint,
      started_at: started, expires_at: started + TRIAL_MS / 1000,
      issued_at: started,
      ...overrides,
    };
    const payload = Buffer.from(JSON.stringify(claims));
    return payload.toString('base64url') + '.' + crypto.sign(null, payload, pair.privateKey).toString('base64url');
  }
  const store = createTrialTokenStore({
    app: { getPath: () => dir }, safeStorage, publicKey, getFingerprint: () => fingerprint, now: () => current,
  });
  return { dir, pair, publicKey, fingerprint, safeStorage, token, store, setNow: value => { current = value; }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('accepts a valid server-signed trial bound to this installation', () => {
  const f = fixture(); try {
    assert.equal(verifyTrialToken(f.token(), f.publicKey, f.fingerprint, Date.UTC(2026, 0, 1)).status, 'trial_active');
  } finally { f.cleanup(); }
});

test('rejects a token bound to another installation', () => {
  const f = fixture(); try {
    assert.equal(verifyTrialToken(f.token(), f.publicKey, 'b'.repeat(64)).status, 'invalid_claims');
  } finally { f.cleanup(); }
});

test('rejects a modified signature', () => {
  const f = fixture(); try {
    const parts = f.token().split('.');
    const changed = parts[0] + '.' + Buffer.from('bad-signature').toString('base64url');
    assert.equal(verifyTrialToken(changed, f.publicKey, f.fingerprint).status, 'invalid_signature');
  } finally { f.cleanup(); }
});

test('rejects malformed and non-15-day claims', () => {
  const f = fixture(); try {
    assert.equal(verifyTrialToken('bad', f.publicKey, f.fingerprint).status, 'invalid_token');
    assert.equal(verifyTrialToken(f.token({ expires_at: 1 }), f.publicKey, f.fingerprint).status, 'invalid_claims');
  } finally { f.cleanup(); }
});

test('rejects expired trials', () => {
  const f = fixture(); try {
    const t = f.token();
    f.setNow(Date.UTC(2026, 0, 20));
    assert.equal(verifyTrialToken(t, f.publicKey, f.fingerprint, Date.UTC(2026, 0, 20)).status, 'trial_expired');
  } finally { f.cleanup(); }
});

test('stores and reloads a verified token using secure storage', () => {
  const f = fixture(); try {
    assert.equal(f.store.save(f.token()).status, 'trial_active');
    assert.equal(f.store.getStatus().status, 'trial_active');
    assert.equal(f.store.getStatus().serverValidated, true);
  } finally { f.cleanup(); }
});

test('does not store an invalid token', () => {
  const f = fixture(); try {
    assert.equal(f.store.save('invalid').status, 'invalid_token');
    assert.equal(f.store.getStatus().status, 'trial_not_registered');
  } finally { f.cleanup(); }
});

test('fails closed when secure storage is unavailable', () => {
  const f = fixture(); try {
    const unavailable = createTrialTokenStore({
      app: { getPath: () => f.dir },
      safeStorage: { isEncryptionAvailable: () => false },
      publicKey: f.publicKey, getFingerprint: () => f.fingerprint, now: () => Date.UTC(2026, 0, 1),
    });
    assert.equal(unavailable.save(f.token()).status, 'secure_storage_unavailable');
    assert.equal(unavailable.getStatus().status, 'trial_not_registered');
  } finally { f.cleanup(); }
});

test('detects local clock rollback', () => {
  const f = fixture(); try {
    f.store.save(f.token());
    f.setNow(Date.UTC(2025, 11, 31));
    assert.equal(f.store.getStatus().status, 'clock_rollback_detected');
  } finally { f.cleanup(); }
});
