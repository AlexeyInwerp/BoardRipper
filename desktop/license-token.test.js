'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyLicenseToken, createLicenseTokenStore, OFFLINE_GRACE_MS } = require('./license-token');

function fixture() {
  const pair = crypto.generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const fingerprint = 'a'.repeat(64);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtit-license-'));
  let now = 1_800_000_000_000;
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const claims = { type:'license', product:'DTIT_REPAIR_AI', license_id:'lic-1', plan:'professional', features:['board_viewer','pdf_viewer','databank','worklists','schematic_ai','mcp'],
    device_fingerprint:fingerprint, issued_at:Math.floor(now/1000), expires_at:Math.floor((now+30*86400000)/1000),
    offline_grace_until:Math.floor((now+OFFLINE_GRACE_MS)/1000) };
  const bytes = Buffer.from(JSON.stringify(claims));
  const token = bytes.toString('base64url') + '.' + crypto.sign(null, bytes, pair.privateKey).toString('base64url');
  const store = createLicenseTokenStore({ app:{getPath:()=>dir}, safeStorage, publicKey, getFingerprint:()=>fingerprint, now:()=>now });
  return { pair, publicKey, fingerprint, claims, token, store, dir, getNow:()=>now, setNow:v=>now=v, cleanup:()=>fs.rmSync(dir,{recursive:true,force:true}) };
}

test('accepts valid signed license for matching product and device', () => {
  const f=fixture(); try { assert.equal(verifyLicenseToken(f.token,f.publicKey,f.fingerprint,f.getNow()).status,'license_active'); } finally { f.cleanup(); }
});
test('rejects modified payload/signature', () => {
  const f=fixture(); try { assert.equal(verifyLicenseToken(f.token+'x',f.publicKey,f.fingerprint).status,'invalid_signature'); } finally { f.cleanup(); }
});
test('rejects a different device', () => {
  const f=fixture(); try { assert.equal(verifyLicenseToken(f.token,f.publicKey,'b'.repeat(64)).status,'wrong_device'); } finally { f.cleanup(); }
});
test('rejects a different signing key', () => {
  const f=fixture(); const other=crypto.generateKeyPairSync('ed25519').publicKey.export({format:'der',type:'spki'}).toString('base64');
  try { assert.equal(verifyLicenseToken(f.token,other,f.fingerprint).status,'invalid_signature'); } finally { f.cleanup(); }
});
test('persists verified tokens encrypted and permits bounded offline grace', () => {
  const f=fixture(); try {
    assert.equal(f.store.save(f.token).status,'license_active');
    f.setNow(1_800_000_000_000+6*86400000);
    assert.equal(f.store.getStatus().status,'license_active');
    f.setNow(1_800_000_000_000+8*86400000);
    assert.equal(f.store.getStatus().status,'offline_grace_expired');
  } finally { f.cleanup(); }
});
test('rejects clock rollback after token persistence', () => {
  const f=fixture(); try {
    f.store.save(f.token); f.setNow(1_799_999_000_000);
    assert.equal(f.store.getStatus().status,'clock_rollback_detected');
  } finally { f.cleanup(); }
});

test('fails closed when encrypted local license state is unreadable', () => {
  const f = fixture(); try {
    f.store.save(f.token);
    fs.writeFileSync(path.join(f.dir, 'licensing', 'license-token.bin'), 'corrupt');
    assert.equal(f.store.getStatus().status, 'local_license_state_invalid');
  } finally { f.cleanup(); }
});

test('enforces the earlier signed offline-grace deadline', () => {
  const f = fixture(); try {
    const shortClaims = { ...f.claims, offline_grace_until: Math.floor((1_800_000_000_000 + 86400000) / 1000) };
    const bytes = Buffer.from(JSON.stringify(shortClaims));
    const shortToken = bytes.toString('base64url') + '.' + crypto.sign(null, bytes, f.pair.privateKey).toString('base64url');
    assert.equal(f.store.save(shortToken).status, 'license_active');
    f.setNow(1_800_000_000_000 + 2 * 86400000);
    assert.equal(f.store.getStatus().status, 'offline_grace_expired');
  } finally { f.cleanup(); }
});

test('rejects licenses with missing feature claims', () => {
  const f = fixture(); try {
    const { features, ...claims } = f.claims;
    const bytes = Buffer.from(JSON.stringify(claims));
    const token = bytes.toString('base64url') + '.' + crypto.sign(null, bytes, f.pair.privateKey).toString('base64url');
    assert.equal(verifyLicenseToken(token, f.publicKey, f.fingerprint, f.getNow()).status, 'invalid_claims');
  } finally { f.cleanup(); }
});

test('rejects unknown or duplicate feature claims', () => {
  const f = fixture(); try {
    for (const features of [['unknown_feature'], ['mcp','mcp']]) {
      const bytes = Buffer.from(JSON.stringify({ ...f.claims, features }));
      const token = bytes.toString('base64url') + '.' + crypto.sign(null, bytes, f.pair.privateKey).toString('base64url');
      assert.equal(verifyLicenseToken(token, f.publicKey, f.fingerprint, f.getNow()).status, 'invalid_claims');
    }
  } finally { f.cleanup(); }
});

test('offline-issued license remains valid beyond online grace while unexpired', () => {
  const f = fixture(); try {
    const offlineClaims = { ...f.claims, activation_mode: 'offline', expires_at: Math.floor((1_800_000_000_000 + 30 * 86400000) / 1000), offline_grace_until: Math.floor((1_800_000_000_000 + 30 * 86400000) / 1000) };
    const bytes = Buffer.from(JSON.stringify(offlineClaims));
    const token = bytes.toString('base64url') + '.' + crypto.sign(null, bytes, f.pair.privateKey).toString('base64url');
    assert.equal(f.store.save(token).status, 'license_active');
    f.setNow(1_800_000_000_000 + 10 * 86400000);
    assert.equal(f.store.getStatus().status, 'license_active');
    f.setNow(1_800_000_000_000 + 31 * 86400000);
    assert.equal(f.store.getStatus().status, 'license_expired');
  } finally { f.cleanup(); }
});
