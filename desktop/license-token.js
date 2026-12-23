'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PRODUCT = 'DTIT_REPAIR_AI';
const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const KNOWN_FEATURES = new Set(['board_viewer', 'pdf_viewer', 'databank', 'worklists', 'schematic_ai', 'mcp']);

function decodePart(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Malformed license token.');
  return Buffer.from(value, 'base64url');
}

function verifyLicenseToken(token, publicKey, fingerprint, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 16384) return { status: 'invalid_token' };
  if (!publicKey || !fingerprint) return { status: 'verification_not_configured' };
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return { status: 'invalid_token' };
    const payloadBytes = decodePart(parts[0]);
    const signature = decodePart(parts[1]);
    const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519' || !crypto.verify(null, payloadBytes, key, signature)) return { status: 'invalid_signature' };
    const claims = JSON.parse(payloadBytes.toString('utf8'));
    if (claims.product !== PRODUCT || claims.type !== 'license') return { status: 'wrong_product' };
    if (claims.device_fingerprint !== fingerprint) return { status: 'wrong_device' };
    if (!claims.license_id || !claims.plan || (claims.activation_mode !== undefined && !['online', 'offline'].includes(claims.activation_mode)) || !Array.isArray(claims.features) || claims.features.some(feature => typeof feature !== 'string' || !KNOWN_FEATURES.has(feature)) || new Set(claims.features).size !== claims.features.length || !Number.isSafeInteger(claims.issued_at) ||
        !Number.isSafeInteger(claims.expires_at) || !Number.isSafeInteger(claims.offline_grace_until) ||
        claims.expires_at <= claims.issued_at || claims.offline_grace_until < claims.issued_at) return { status: 'invalid_claims' };
    const nowSeconds = Math.floor(now / 1000);
    if (claims.issued_at > nowSeconds + 300) return { status: 'not_yet_valid' };
    if (nowSeconds >= claims.expires_at) return { status: 'license_expired', claims };
    return { status: 'license_active', claims };
  } catch {
    return { status: 'invalid_token' };
  }
}

function createLicenseTokenStore({ app, safeStorage, publicKey, getFingerprint, now = () => Date.now(), statePath }) {
  const filePath = statePath || path.join(app.getPath('userData'), 'licensing', 'license-token.bin');
  function read() {
    try {
      if (!fs.existsSync(filePath)) return null;
      if (!safeStorage.isEncryptionAvailable()) return { __invalidLocalState: true };
      return JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath)));
    } catch { return { __invalidLocalState: true }; }
  }
  function write(value) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS secure storage unavailable.');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temp = filePath + '.tmp';
    fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 });
    fs.renameSync(temp, filePath);
  }
  function save(token) {
    const result = verifyLicenseToken(token, publicKey, getFingerprint(), now());
    if (result.status !== 'license_active') return result;
    write({ version: 1, token, activationMode: result.claims.activation_mode || 'online', lastOnlineAt: now(), lastSeenAt: now() });
    return result;
  }
  function getStatus() {
    const stored = read();
    if (stored?.__invalidLocalState) return { status: 'local_license_state_invalid' };
    if (!stored) return { status: 'no_license' };
    if (stored.version !== 1 || typeof stored.token !== 'string' ||
        !Number.isSafeInteger(stored.lastOnlineAt) || !Number.isSafeInteger(stored.lastSeenAt) ||
        stored.lastOnlineAt <= 0 || stored.lastSeenAt < stored.lastOnlineAt) {
      return { status: 'local_license_state_invalid' };
    }
    const current = now();
    if (current + CLOCK_TOLERANCE_MS < stored.lastSeenAt) return { status: 'clock_rollback_detected' };
    const verified = verifyLicenseToken(stored.token, publicKey, getFingerprint(), current);
    if (verified.status === 'license_expired') return verified;
    if (verified.status !== 'license_active') return verified;
    const isOfflineIssued = verified.claims.activation_mode === 'offline' || stored.activationMode === 'offline';
    const claimGraceUntil = verified.claims.offline_grace_until * 1000;
    const localGraceUntil = stored.lastOnlineAt + OFFLINE_GRACE_MS;
    const offlineGraceUntil = isOfflineIssued ? claimGraceUntil : Math.min(claimGraceUntil, localGraceUntil);
    if ((!isOfflineIssued && stored.lastOnlineAt < verified.claims.issued_at * 1000 - CLOCK_TOLERANCE_MS) ||
        stored.lastOnlineAt > current + CLOCK_TOLERANCE_MS) {
      return { status: 'local_license_state_invalid' };
    }
    if (!isOfflineIssued && current >= offlineGraceUntil) return { status: 'offline_grace_expired', claims: verified.claims };
    if (current > stored.lastSeenAt) write({ ...stored, lastSeenAt: current });
    return { status: 'license_active', claims: verified.claims, offlineGraceUntil };
  }
  function getToken() {
    const stored = read();
    if (!stored || stored.__invalidLocalState || typeof stored.token !== 'string') return null;
    const status = getStatus();
    return status.status === 'license_active' ? stored.token : null;
  }
  return Object.freeze({ save, getStatus, getToken });
}

module.exports = { PRODUCT, OFFLINE_GRACE_MS, KNOWN_FEATURES, verifyLicenseToken, createLicenseTokenStore };
