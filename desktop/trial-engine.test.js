'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createTrialEngine, TRIAL_DAYS, DAY_MS } = require('./trial-engine');

function fixture(start = 1_800_000_000_000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtit-trial-'));
  let current = start;
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, 'utf8'),
    decryptString: (data) => data.toString('utf8'),
  };
  const engine = createTrialEngine({
    app: { getPath: () => dir },
    safeStorage,
    now: () => current,
  });
  return { dir, engine, setNow: (value) => { current = value; }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('starts one 15-day trial and persists its identity', () => {
  const f = fixture();
  try {
    const first = f.engine.getStatus();
    const second = f.engine.getStatus();
    assert.equal(first.status, 'trial_active');
    assert.equal(first.remainingDays, 15);
    assert.equal(first.expiresAt - first.startedAt, TRIAL_DAYS * DAY_MS);
    assert.equal(first.trialId, second.trialId);
  } finally { f.cleanup(); }
});

test('counts down and expires at the 15-day boundary', () => {
  const f = fixture();
  try {
    const first = f.engine.getStatus();
    f.setNow(first.startedAt + 14 * DAY_MS);
    assert.equal(f.engine.getStatus().remainingDays, 1);
    f.setNow(first.expiresAt);
    assert.equal(f.engine.getStatus().status, 'trial_expired');
    assert.equal(f.engine.getStatus().activationRequired, true);
  } finally { f.cleanup(); }
});

test('detects a system clock rollback', () => {
  const f = fixture();
  try {
    f.engine.getStatus();
    f.setNow(1_799_000_000_000);
    assert.equal(f.engine.getStatus().status, 'clock_rollback_detected');
  } finally { f.cleanup(); }
});

test('does not silently restart a corrupt trial file', () => {
  const f = fixture();
  try {
    f.engine.getStatus();
    fs.writeFileSync(path.join(f.dir, 'licensing', 'trial-state.bin'), 'tampered');
    assert.equal(f.engine.getStatus().status, 'trial_state_invalid');
  } finally { f.cleanup(); }
});

test('fails closed when OS secure storage is unavailable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtit-trial-'));
  try {
    const engine = createTrialEngine({
      app: { getPath: () => dir },
      safeStorage: { isEncryptionAvailable: () => false },
      now: () => 1_800_000_000_000,
    });
    assert.equal(engine.getStatus().status, 'secure_storage_unavailable');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rejects a structurally invalid trial record instead of restarting it', () => {
  const f = fixture();
  try {
    f.engine.getStatus();
    const statePath = path.join(f.dir, 'licensing', 'trial-state.bin');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    state.trialId = 'not-a-uuid';
    fs.writeFileSync(statePath, JSON.stringify(state));
    assert.equal(f.engine.getStatus().status, 'trial_state_invalid');
  } finally { f.cleanup(); }
});

test('requires online validation when persisted trial start time is ahead of system time', () => {
  const f = fixture();
  try {
    const first = f.engine.getStatus();
    const statePath = path.join(f.dir, 'licensing', 'trial-state.bin');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    state.startedAt += 10 * 60 * 1000;
    state.expiresAt += 10 * 60 * 1000;
    state.lastSeenAt += 10 * 60 * 1000;
    fs.writeFileSync(statePath, JSON.stringify(state));
    assert.equal(f.engine.getStatus().status, 'clock_rollback_detected');
    assert.equal(first.status, 'trial_active');
  } finally { f.cleanup(); }
});
