'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TRIAL_DAYS = 15;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1000;
const STATE_VERSION = 1;

/**
 * Local first-run trial state for the Electron desktop client.
 *
 * The state is encrypted with Electron safeStorage (Windows DPAPI on Windows).
 * This is an L1 local persistence layer, not the final anti-tamper authority:
 * L3 server registration is required to prevent a deleted profile/reinstall
 * from obtaining a fresh trial on the same machine.
 */
function createTrialEngine({ app, safeStorage, now = () => Date.now(), statePath }) {
  const filePath = statePath || path.join(app.getPath('userData'), 'licensing', 'trial-state.bin');

  function readState() {
    if (!fs.existsSync(filePath)) return { kind: 'missing' };
    try {
      if (!safeStorage.isEncryptionAvailable()) return { kind: 'unavailable' };
      const encrypted = fs.readFileSync(filePath);
      const plain = safeStorage.decryptString(encrypted);
      const state = JSON.parse(plain);
      if (!isValidState(state)) return { kind: 'corrupt' };
      return { kind: 'valid', state };
    } catch {
      return { kind: 'corrupt' };
    }
  }

  function writeState(state) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('OS-backed secure storage is unavailable; trial state cannot be protected.');
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const encrypted = safeStorage.encryptString(JSON.stringify(state));
    const tempPath = filePath + '.tmp';
    try {
      fs.writeFileSync(tempPath, encrypted, { mode: 0o600 });
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      try { fs.rmSync(tempPath, { force: true }); } catch {}
      throw error;
    }
  }

  function isValidState(s) {
    return !!s && s.version === STATE_VERSION &&
      typeof s.trialId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(s.trialId) &&
      Number.isSafeInteger(s.startedAt) && Number.isSafeInteger(s.expiresAt) &&
      Number.isSafeInteger(s.lastSeenAt) && s.startedAt > 0 &&
      s.expiresAt === s.startedAt + TRIAL_DAYS * DAY_MS &&
      s.lastSeenAt >= s.startedAt;
  }

  function publicStatus(status, state, reason) {
    const current = now();
    const remainingMs = state ? Math.max(0, state.expiresAt - current) : 0;
    return {
      status,
      trialDays: TRIAL_DAYS,
      trialId: state?.trialId || null,
      startedAt: state?.startedAt || null,
      expiresAt: state?.expiresAt || null,
      remainingMs,
      remainingDays: Math.ceil(remainingMs / DAY_MS),
      reason: reason || null,
      activationRequired: status !== 'trial_active',
    };
  }

  function getStatus() {
    const result = readState();
    if (result.kind === 'unavailable') {
      return publicStatus('secure_storage_unavailable', null, 'OS secure storage is unavailable.');
    }
    if (result.kind === 'corrupt') {
      return publicStatus('trial_state_invalid', null, 'Trial data is unreadable or has been modified. Activation is required.');
    }
    if (result.kind === 'missing') {
      const startedAt = now();
      const state = {
        version: STATE_VERSION,
        trialId: crypto.randomUUID(),
        startedAt,
        expiresAt: startedAt + TRIAL_DAYS * DAY_MS,
        lastSeenAt: startedAt,
      };
      try {
        writeState(state);
      } catch (error) {
        return publicStatus('secure_storage_unavailable', null, error.message);
      }
      return publicStatus('trial_active', state);
    }

    const state = result.state;
    const current = now();
    if (current + CLOCK_ROLLBACK_TOLERANCE_MS < state.lastSeenAt ||
        state.startedAt > current + CLOCK_ROLLBACK_TOLERANCE_MS) {
      return publicStatus('clock_rollback_detected', state, 'System clock moved backwards or trial timestamps are ahead of system time. Online validation or activation is required.');
    }
    if (current >= state.expiresAt) {
      return publicStatus('trial_expired', state, 'The 15-day free trial has expired.');
    }

    if (current > state.lastSeenAt) {
      try {
        writeState({ ...state, lastSeenAt: current });
      } catch (error) {
        return publicStatus('secure_storage_unavailable', state, error.message);
      }
    }
    return publicStatus('trial_active', { ...state, lastSeenAt: Math.max(current, state.lastSeenAt) });
  }

  return Object.freeze({ getStatus });
}

module.exports = { createTrialEngine, TRIAL_DAYS, DAY_MS, CLOCK_ROLLBACK_TOLERANCE_MS };
