'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 1;
const DOMAIN = 'DTIT_INSTALLATION_V1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fingerprintFor(installationId, publicKeyDer) {
  if (typeof installationId !== 'string' || !UUID_RE.test(installationId)) throw new Error('invalid_installation_id');
  return crypto.createHash('sha256')
    .update(DOMAIN + '\n' + installationId.toLowerCase() + '\n' + Buffer.from(publicKeyDer).toString('base64url'))
    .digest('hex');
}

function createInstallationIdentity({ app, safeStorage, statePath, cryptoProvider = crypto } = {}) {
  const filePath = statePath || path.join(app.getPath('userData'), 'licensing', 'installation-identity.bin');

  function readRecord() {
    if (!fs.existsSync(filePath)) return null;
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
      return { error: 'installation_identity_unavailable' };
    }
    try {
      const value = JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath)));
      if (value.version !== VERSION || !UUID_RE.test(value.installationId) ||
          typeof value.privateKey !== 'string' || typeof value.publicKey !== 'string') {
        return { error: 'installation_identity_corrupt' };
      }
      const privateKey = cryptoProvider.createPrivateKey(value.privateKey);
      const publicKey = cryptoProvider.createPublicKey({ key: Buffer.from(value.publicKey, 'base64'), format: 'der', type: 'spki' });
      if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
          publicKey.asymmetricKeyType !== 'ec' || publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        return { error: 'installation_identity_corrupt' };
      }
      const derived = cryptoProvider.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
      if (!Buffer.from(derived).equals(Buffer.from(publicKey.export({ format: 'der', type: 'spki' })))) {
        return { error: 'installation_identity_corrupt' };
      }
      return { version: VERSION, installationId: value.installationId.toLowerCase(), privateKey: value.privateKey, publicKey: value.publicKey };
    } catch {
      return { error: 'installation_identity_corrupt' };
    }
  }

  function createRecord() {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return { error: 'installation_identity_unavailable' };
    try {
      const pair = cryptoProvider.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const record = {
        version: VERSION,
        installationId: cryptoProvider.randomUUID().toLowerCase(),
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      };
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const temp = filePath + '.tmp';
      fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(record)), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, filePath);
      return record;
    } catch {
      return { error: 'installation_identity_unavailable' };
    }
  }

  function load() {
    const existing = readRecord();
    if (existing?.error) return existing; // Never silently rotate a damaged identity.
    return existing || createRecord();
  }

  function getIdentity() {
    const record = load();
    if (record.error) return { status: 'unavailable', code: record.error };
    try {
      const der = Buffer.from(record.publicKey, 'base64');
      const key = cryptoProvider.createPublicKey({ key: der, format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        return { status: 'unavailable', code: 'installation_identity_corrupt' };
      }
      return {
        status: 'ok',
        provider: 'software-p256',
        assurance: 'software-key',
        installationId: record.installationId,
        publicKey: record.publicKey,
        fingerprint: fingerprintFor(record.installationId, der),
      };
    } catch { return { status: 'unavailable', code: 'installation_identity_corrupt' }; }
  }

  function signChallenge(challengeBase64) {
    if (typeof challengeBase64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(challengeBase64)) {
      return { status: 'invalid_input', code: 'INVALID_CHALLENGE' };
    }
    const challenge = Buffer.from(challengeBase64, 'base64');
    if (challenge.length !== 32 || challenge.toString('base64') !== challengeBase64) {
      return { status: 'invalid_input', code: 'INVALID_CHALLENGE_LENGTH' };
    }
    const record = load();
    if (record.error) return { status: 'unavailable', code: record.error };
    try {
      const signature = cryptoProvider.sign('sha256', challenge, record.privateKey);
      return { status: 'ok', signature: signature.toString('base64') };
    } catch { return { status: 'unavailable', code: 'device_proof_failed' }; }
  }

  return Object.freeze({ getIdentity, signChallenge });
}

module.exports = { createInstallationIdentity, fingerprintFor, UUID_RE };
