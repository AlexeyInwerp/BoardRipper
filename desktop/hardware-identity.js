'use strict';
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const KEY_NAME = 'DTITRepairAI-License-DeviceKey-v1';

function buildScript(operation) {
  const identity = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "$provider = [System.Security.Cryptography.CngProvider]::new('Microsoft Platform Crypto Provider')",
    "try { $key = [System.Security.Cryptography.CngKey]::Open('__KEY__', $provider) } catch {",
    '$params = [System.Security.Cryptography.CngKeyCreationParameters]::new()',
    '$params.Provider = $provider',
    '$params.KeyUsage = [System.Security.Cryptography.CngKeyUsages]::Signing',
    '$params.ExportPolicy = [System.Security.Cryptography.CngExportPolicies]::None',
    '$params.KeyCreationOptions = [System.Security.Cryptography.CngKeyCreationOptions]::None',
    "$key = [System.Security.Cryptography.CngKey]::Create([System.Security.Cryptography.CngAlgorithm]::ECDsaP256, '__KEY__', $params)",
    '}',
    '$public = $key.Export([System.Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)',
    '$sha = [System.Security.Cryptography.SHA256]::Create()',
    '$fingerprint = [Convert]::ToHexString($sha.ComputeHash($public)).ToLowerInvariant()',
    "[ordered]@{ status='ok'; provider='Microsoft Platform Crypto Provider'; publicKey=[Convert]::ToBase64String($public); fingerprint=$fingerprint; assurance='tpm-backed-non-exportable' } | ConvertTo-Json -Compress",
    '} catch {',
    "[ordered]@{ status='unavailable'; code='TPM_KEY_UNAVAILABLE'; message=$_.Exception.Message } | ConvertTo-Json -Compress; exit 3",
    '}'
  ].join('\n');
  const sign = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    '$challenge = $env:DTIT_LICENSE_CHALLENGE',
    "if ([string]::IsNullOrWhiteSpace($challenge)) { throw 'Missing activation challenge.' }",
    '$data = [Convert]::FromBase64String($challenge)',
    "if ($data.Length -lt 16 -or $data.Length -gt 4096) { throw 'Activation challenge length is invalid.' }",
    "$provider = [System.Security.Cryptography.CngProvider]::new('Microsoft Platform Crypto Provider')",
    " $key = [System.Security.Cryptography.CngKey]::Open('__KEY__', $provider)",
    '$ecdsa = [System.Security.Cryptography.ECDsaCng]::new($key)',
    '$signature = $ecdsa.SignData($data, [System.Security.Cryptography.HashAlgorithmName]::SHA256)',
    "[ordered]@{ status='ok'; signature=[Convert]::ToBase64String($signature) } | ConvertTo-Json -Compress",
    '} catch {',
    "[ordered]@{ status='unavailable'; code='TPM_SIGN_FAILED'; message=$_.Exception.Message } | ConvertTo-Json -Compress; exit 3",
    '}'
  ].join('\n');
  return (operation === 'identity' ? identity : sign).replaceAll('__KEY__', KEY_NAME);
}

function createHardwareIdentity({ platform = process.platform, runPowerShell } = {}) {
  const run = runPowerShell || ((script, env = {}) => spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')
  ], { encoding: 'utf8', windowsHide: true, timeout: 15000, env: { ...process.env, ...env } }));

  function execute(operation, env) {
    if (platform !== 'win32') return { status: 'unavailable', code: 'TPM_PLATFORM_UNSUPPORTED', message: 'TPM-backed licensing is currently supported on Windows only.' };
    const result = run(buildScript(operation), env);
    if (result.error || result.status !== 0) {
      try { return JSON.parse((result.stdout || '').trim()); }
      catch { return { status: 'unavailable', code: 'TPM_HELPER_FAILED', message: result.error?.message || result.stderr || 'TPM provider is unavailable.' }; }
    }
    try { return JSON.parse(result.stdout.trim()); }
    catch { return { status: 'unavailable', code: 'TPM_RESPONSE_INVALID', message: 'TPM provider returned an invalid response.' }; }
  }

  return Object.freeze({
    getIdentity() {
      const result = execute('identity');
      if (result.status !== 'ok') return result;
      const fingerprint = crypto.createHash('sha256').update(Buffer.from(result.publicKey, 'base64')).digest('hex');
      if (fingerprint !== result.fingerprint) return { status: 'unavailable', code: 'TPM_FINGERPRINT_MISMATCH', message: 'TPM public-key fingerprint validation failed.' };
      return result;
    },
    signChallenge(challengeBase64) {
      if (typeof challengeBase64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(challengeBase64)) return { status: 'invalid_input', code: 'INVALID_CHALLENGE', message: 'Challenge must be base64 encoded.' };
      const bytes = Buffer.from(challengeBase64, 'base64');
      if (bytes.length < 16 || bytes.length > 4096) return { status: 'invalid_input', code: 'INVALID_CHALLENGE_LENGTH', message: 'Challenge must contain 16 to 4096 bytes.' };
      return execute('sign', { DTIT_LICENSE_CHALLENGE: challengeBase64 });
    }
  });
}
module.exports = { createHardwareIdentity, KEY_NAME };
