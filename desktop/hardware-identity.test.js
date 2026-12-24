'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createHardwareIdentity } = require('./hardware-identity');

test('reports TPM support as Windows-only', () => {
  assert.equal(createHardwareIdentity({ platform: 'linux' }).getIdentity().code, 'TPM_PLATFORM_UNSUPPORTED');
});
test('validates TPM public-key fingerprint', () => {
  const publicKey = Buffer.from('mock-tpm-public-key');
  const fingerprint = crypto.createHash('sha256').update(publicKey).digest('hex');
  const hw = createHardwareIdentity({ platform: 'win32', runPowerShell: () => ({ status: 0, stdout: JSON.stringify({ status: 'ok', publicKey: publicKey.toString('base64'), fingerprint, assurance: 'tpm-backed-non-exportable' }) }) });
  assert.equal(hw.getIdentity().fingerprint, fingerprint);
});
test('rejects mismatched TPM fingerprint', () => {
  const hw = createHardwareIdentity({ platform: 'win32', runPowerShell: () => ({ status: 0, stdout: JSON.stringify({ status: 'ok', publicKey: Buffer.from('x').toString('base64'), fingerprint: 'bad' }) }) });
  assert.equal(hw.getIdentity().code, 'TPM_FINGERPRINT_MISMATCH');
});
test('rejects short challenge before invoking TPM', () => {
  let called = false;
  const hw = createHardwareIdentity({ platform: 'win32', runPowerShell: () => { called = true; return { status: 0, stdout: '{"status":"ok"}' }; } });
  assert.equal(hw.signChallenge('short').status, 'invalid_input');
  assert.equal(called, false);
});
test('passes valid challenge to TPM helper', () => {
  let env;
  const hw = createHardwareIdentity({ platform: 'win32', runPowerShell: (_script, e) => { env = e; return { status: 0, stdout: '{"status":"ok","signature":"c2ln"}' }; } });
  const challenge = Buffer.alloc(32, 7).toString('base64');
  assert.equal(hw.signChallenge(challenge).status, 'ok');
  assert.equal(env.DTIT_LICENSE_CHALLENGE, challenge);
});
