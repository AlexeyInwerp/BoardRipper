'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function validatePublicKey(value) {
  if (typeof value !== 'string' || value.length > 1024) return '';
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519' ? value : '';
  } catch { return ''; }
}

function validateServerUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value.trim());
    if ((url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      && !url.username && !url.password && !url.hash) {
      return url.toString().replace(/\/+$/, '');
    }
  } catch {}
  return '';
}

function loadLicenseConfig({ appPath, env = process.env, isPackaged = false } = {}) {
  let fileConfig = {};
  try {
    fileConfig = JSON.parse(fs.readFileSync(path.join(appPath, 'licensing-public-config.json'), 'utf8'));
  } catch {}
  const publicKey = validatePublicKey(isPackaged ? fileConfig.publicKey : (env.DTIT_LICENSE_PUBLIC_KEY || fileConfig.publicKey));
  const serverUrl = validateServerUrl(isPackaged ? fileConfig.serverUrl : (env.DTIT_LICENSE_SERVER_URL || fileConfig.serverUrl));
  return Object.freeze({ publicKey, serverUrl, configured: !!publicKey, offlineConfigured: !!publicKey });
}

module.exports = { validatePublicKey, validateServerUrl, loadLicenseConfig };
