'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PRODUCT = 'DTIT_REPAIR_AI';
const TRIAL_MS = 15 * 24 * 60 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function verifyTrialToken(token, publicKey, fingerprint, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 16384) return { status: 'invalid_token' };
  if (!publicKey || !fingerprint) return { status: 'verification_not_configured' };
  try {
    const parts = token.split('.');
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return { status: 'invalid_token' };
    const payloadBytes = Buffer.from(parts[0], 'base64url');
    const signature = Buffer.from(parts[1], 'base64url');
    const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519' || !crypto.verify(null, payloadBytes, key, signature)) return { status: 'invalid_signature' };
    const claims = JSON.parse(payloadBytes.toString('utf8'));
    if (claims.product !== PRODUCT || claims.type !== 'trial' ||
        typeof claims.trial_id !== 'string' || !UUID_RE.test(claims.trial_id) ||
        claims.device_fingerprint !== fingerprint ||
        !Number.isSafeInteger(claims.started_at) || !Number.isSafeInteger(claims.expires_at) ||
        !Number.isSafeInteger(claims.issued_at) ||
        claims.expires_at !== claims.started_at + TRIAL_MS / 1000 ||
        claims.issued_at < claims.started_at ||
        claims.issued_at > Math.floor(now / 1000) + 300) return { status: 'invalid_claims' };
    const nowSeconds = Math.floor(now / 1000);
    if (claims.started_at > nowSeconds + 300) return { status: 'not_yet_valid' };
    if (nowSeconds >= claims.expires_at) return { status: 'trial_expired', claims };
    return { status: 'trial_active', claims };
  } catch {
    return { status: 'invalid_token' };
  }
}

function createTrialTokenStore({ app, safeStorage, publicKey, getFingerprint, now = () => Date.now(), statePath } = {}) {
  const filePath = statePath || path.join(app.getPath('userData'), 'licensing', 'server-trial-token.bin');

  function read() {
    try {
      if (!fs.existsSync(filePath)) return null;
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) return { invalid: true };
      return JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath)));
    } catch { return { invalid: true }; }
  }

  function write(value) {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) throw new Error('OS secure storage unavailable.');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temp = filePath + '.tmp';
    try {
      fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 });
      fs.renameSync(temp, filePath);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch {}
      throw error;
    }
  }

  function save(token) {
    const verified = verifyTrialToken(token, publicKey, getFingerprint(), now());
    if (verified.status !== 'trial_active') return verified;
    try { write({ version: 1, token, lastSeenAt: now() }); }
    catch { return { status: 'secure_storage_unavailable' }; }
    return verified;
  }

  function getStatus() {
    const stored = read();
    if (!stored) return { status: 'trial_not_registered', activationRequired: true };
    if (stored.invalid || stored.version !== 1 || typeof stored.token !== 'string' ||
        !Number.isSafeInteger(stored.lastSeenAt) || stored.lastSeenAt <= 0) {
      return { status: 'trial_state_invalid', activationRequired: true };
    }
    const current = now();
    if (current + CLOCK_TOLERANCE_MS < stored.lastSeenAt) {
      return { status: 'clock_rollback_detected', activationRequired: true };
    }
    const verified = verifyTrialToken(stored.token, publicKey, getFingerprint(), current);
    if (verified.status !== 'trial_active') return { ...verified, activationRequired: true };
    if (current > stored.lastSeenAt) {
      try { write({ ...stored, lastSeenAt: current }); }
      catch { return { status: 'secure_storage_unavailable', activationRequired: true }; }
    }
    const remainingMs = Math.max(0, verified.claims.expires_at * 1000 - current);
    return {
      status: 'trial_active',
      trialId: verified.claims.trial_id,
      startedAt: verified.claims.started_at * 1000,
      expiresAt: verified.claims.expires_at * 1000,
      remainingMs,
      remainingDays: Math.ceil(remainingMs / 86400000),
      trialDays: 15,
      activationRequired: false,
      serverValidated: true,
    };
  }

  return Object.freeze({ save, getStatus });
}

module.exports = { PRODUCT, TRIAL_MS, verifyTrialToken, createTrialTokenStore };
