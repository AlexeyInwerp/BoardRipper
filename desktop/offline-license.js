'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { verifyLicenseToken } = require('./license-token');

const MAX_LICENSE_BYTES = 16 * 1024;

function readOfflineLicense(input) {
  let raw;
  if (Buffer.isBuffer(input)) raw = input;
  else if (typeof input === 'string') raw = Buffer.from(input, 'utf8');
  else throw new Error('invalid_license_file');
  if (raw.length === 0 || raw.length > MAX_LICENSE_BYTES) throw new Error('invalid_license_file_size');
  const text = raw.toString('utf8').replace(/^\uFEFF/, '').trim();
  let token = text;
  if (text.startsWith('{')) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error('invalid_license_json'); }
    if (parsed.format !== 'DTIT-OFFLINE-LICENSE' || parsed.version !== 1 || typeof parsed.token !== 'string') {
      throw new Error('unsupported_license_file');
    }
    token = parsed.token;
  }
  if (typeof token !== 'string' || token.length > MAX_LICENSE_BYTES || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('invalid_license_token');
  }
  return token;
}

function importOfflineLicense({ input, publicKey, fingerprint, saveToken, now = Date.now() }) {
  let token;
  try { token = readOfflineLicense(input); }
  catch (error) { return { status: 'invalid_file', code: error.message }; }
  const verified = verifyLicenseToken(token, publicKey, fingerprint, now);
  if (verified.status !== 'license_active') return { status: verified.status, claims: verified.claims };
  if (typeof saveToken !== 'function') return { status: 'storage_unavailable' };
  const saved = saveToken(token);
  if (saved.status !== 'license_active') return { status: saved.status };
  return { status: 'activated', claims: verified.claims };
}

function exportLicenseFile(token, destination) {
  const envelope = { format: 'DTIT-OFFLINE-LICENSE', version: 1, token };
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temp = destination + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, destination);
  return destination;
}

module.exports = { MAX_LICENSE_BYTES, readOfflineLicense, importOfflineLicense, exportLicenseFile };
