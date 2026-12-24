#!/usr/bin/env node
/**
 * Build all desktop targets:
 *   1. macOS (universal: arm64 + x64)
 *   2. macOS Legacy (Electron 22, x64 — Catalina 10.15+)
 *   3. Windows (x64)
 *
 * The Vite frontend is built once and shared across all targets.
 *
 * Usage:
 *   node build-all.mjs              # build all targets
 *   node build-all.mjs --mac        # macOS only
 *   node build-all.mjs --legacy     # macOS legacy only
 *   node build-all.mjs --win        # Windows only
 *   node build-all.mjs --mac --win  # macOS + Windows
 */
import { execSync } from 'child_process';
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FRONTEND = path.join(ROOT, 'src', 'frontend');
const DESKTOP = __dirname;
const WEBAPP_DIR = path.join(DESKTOP, 'webapp');

// Read version from frontend package.json
const pkg = JSON.parse(readFileSync(path.join(FRONTEND, 'package.json'), 'utf8'));
const APP_VERSION = pkg.version;

// Electron 22.3.27 — last release supporting macOS 10.15 Catalina
const LEGACY_ELECTRON_VERSION = '22.3.27';

// Parse flags
const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const buildAll = !hasFlag('--mac') && !hasFlag('--legacy') && !hasFlag('--win');
const buildMac = buildAll || hasFlag('--mac');
const buildLegacy = buildAll || hasFlag('--legacy');
const buildWin = buildAll || hasFlag('--win');

function run(cmd, cwd = ROOT) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit' });
}

function elapsed(start) {
  const s = ((Date.now() - start) / 1000).toFixed(1);
  return `${s}s`;
}

/** Cross-platform zip: uses ditto on macOS (preserves resource forks for .app bundles),
 *  zip -r -y on Linux (-y preserves symlinks), Compress-Archive on Windows. */
function zipApp(sourcePath, zipPath) {
  const parentDir = path.dirname(sourcePath);
  const baseName = path.basename(sourcePath);
  if (process.platform === 'darwin') {
    execSync(
      `cd "${parentDir}" && ditto -c -k --sequesterRsrc --keepParent "${baseName}" "${zipPath}"`,
      { stdio: 'inherit' },
    );
  } else if (process.platform === 'win32') {
    execSync(
      `powershell -Command "Compress-Archive -Path '${sourcePath}' -DestinationPath '${zipPath}' -Force"`,
      { stdio: 'inherit' },
    );
  } else {
    // Linux: use zip -y to preserve symlinks (important for macOS .app bundles)
    execSync(
      `cd "${parentDir}" && zip -r -y -q "${zipPath}" "${baseName}"`,
      { stdio: 'inherit' },
    );
  }
}

// Common ignore patterns for @electron/packager
const IGNORE_PATTERNS = [
  /^\/out($|\/)/,
  /^\/out-legacy($|\/)/,
  /^\/out-win($|\/)/,
  /^\/build-.*\.mjs$/,
  /^\/node_modules\/@electron\/packager/,
  /^\/node_modules\/@electron\/universal/,
  /^\/node_modules\/electron($|\/)/,
];

// ═══════════════════════════════════════════════════════════════
// Step 1: Build frontend (once)
// ═══════════════════════════════════════════════════════════════
console.log(`\n${'═'.repeat(60)}`);
console.log(`  DTIT Repair AI v${APP_VERSION} — Desktop Build`);
console.log(`${'═'.repeat(60)}`);

const targets = [
  buildMac && 'macOS',
  buildLegacy && 'macOS Legacy',
  buildWin && 'Windows',
].filter(Boolean);
console.log(`  Targets: ${targets.join(', ')}`);

const t0 = Date.now();
console.log('\n=== Building frontend (Vite) ===');
run('npx vite build --base ./', FRONTEND);

console.log('\n=== Copying dist → desktop/webapp/ ===');
if (existsSync(WEBAPP_DIR)) rmSync(WEBAPP_DIR, { recursive: true });
mkdirSync(WEBAPP_DIR, { recursive: true });
cpSync(path.join(FRONTEND, 'dist'), WEBAPP_DIR, { recursive: true });

// ═══════════════════════════════════════════════════════════════
// Step 1.5: Cross-compile the Go backend sidecar (CGO_ENABLED=0, no
// update ldflags — the Docker self-update pipeline doesn't apply here).
// macOS ships a single lipo'd universal binary so @electron/universal's
// makeUniversalApp sees one identical resource in both arch passes.
// ═══════════════════════════════════════════════════════════════
const BACKEND = path.join(ROOT, 'src', 'backend');
const BIN_DIR = path.join(DESKTOP, 'bin');
if (existsSync(BIN_DIR)) rmSync(BIN_DIR, { recursive: true });
mkdirSync(BIN_DIR, { recursive: true });

function goBuild(goos, goarch, outFile) {
  mkdirSync(path.dirname(outFile), { recursive: true });
  console.log(`\n=== Cross-compiling backend ${goos}/${goarch} ===`);
  execSync(
    `go build -ldflags="-s -w -X boardripper/updater.Version=${APP_VERSION}" -o "${outFile}" .`,
    {
      cwd: BACKEND,
      stdio: 'inherit',
      env: { ...process.env, CGO_ENABLED: '0', GOOS: goos, GOARCH: goarch },
    },
  );
}

if (buildMac || buildLegacy) {
  const armTmp = path.join(BIN_DIR, '.darwin-arm64');
  const x64Tmp = path.join(BIN_DIR, '.darwin-x64');
  goBuild('darwin', 'arm64', armTmp);
  goBuild('darwin', 'amd64', x64Tmp);
  const fat = path.join(BIN_DIR, 'darwin', 'server');
  mkdirSync(path.dirname(fat), { recursive: true });
  console.log('\n=== lipo → universal darwin/server ===');
  execSync(`lipo -create "${armTmp}" "${x64Tmp}" -output "${fat}"`, { stdio: 'inherit' });
  rmSync(armTmp);
  rmSync(x64Tmp);
}
if (buildWin) {
  goBuild('windows', 'amd64', path.join(BIN_DIR, 'win32', 'server.exe'));
}

// Dedicated Windows LAN License Server and offline key provisioning utility.
if (buildWin) {
  const licenseServer = path.join(BIN_DIR, 'win32', 'license-server.exe');
  const keygen = path.join(BIN_DIR, 'win32', 'license-keygen.exe');
  for (const [name, outFile] of [['license-server', licenseServer], ['license-keygen', keygen], ['license-certgen', path.join(BIN_DIR, 'win32', 'license-certgen.exe')]]) {
    console.log(`\\n=== Cross-compiling ${name} windows/amd64 ===`);
    mkdirSync(path.dirname(outFile), { recursive: true });
    execSync(`go build -ldflags="-s -w" -o "${outFile}" ./cmd/${name}`, {
      cwd: BACKEND,
      stdio: 'inherit',
      env: { ...process.env, CGO_ENABLED: '0', GOOS: 'windows', GOARCH: 'amd64' },
    });
  }
}

console.log('\n=== Copying Board Database → desktop/bin/boards.db ===');
cpSync(path.join(ROOT, 'Board Database', 'boards.db'), path.join(BIN_DIR, 'boards.db'));

// ═══════════════════════════════════════════════════════════════
// Update identity: build-info.json tells the app its release version
// (app.getVersion() reads desktop/package.json, which says 1.0.0), which zip it came from
// (macOS universal and legacy are both `darwin`) and which minisign keys
// sign its update feed — the PUBKEY / PUBKEYS the Docker build gets from
// release.sh, else the maintainer's release.pub. No key ⇒ the app never
// checks for updates. BOARDRIPPER_UPDATE_FEEDS (comma-separated) replaces
// the feed sources, for testing a packaged build against a local feed.
// ═══════════════════════════════════════════════════════════════
const BUILD_INFO = path.join(DESKTOP, 'build-info.json');
function trustedKeys() {
  const keys = [process.env.PUBKEY, ...(process.env.PUBKEYS || '').split(',')]
    .map(k => (k || '').trim()).filter(Boolean);
  if (keys.length) return keys;
  const pub = path.join(os.homedir(), '.config', 'boardripper', 'release.pub');
  if (existsSync(pub)) {
    const line = readFileSync(pub, 'utf8').split(/\r?\n/).find(l => l.trim() && !l.startsWith('untrusted'));
    if (line) return [line.trim()];
  }
  return [];
}
const PUB_KEYS = trustedKeys();
const FEEDS = (process.env.BOARDRIPPER_UPDATE_FEEDS || '').split(',').map(s => s.trim()).filter(Boolean);
if (PUB_KEYS.length === 0) {
  console.warn('\n!!! No update signing key (PUBKEY env or ~/.config/boardripper/release.pub): these builds will never check for updates.\n');
}
function writeBuildInfo(build) {
  writeFileSync(BUILD_INFO, JSON.stringify({ build, version: APP_VERSION, pubKeys: PUB_KEYS, ...(FEEDS.length ? { feeds: FEEDS } : {}) }, null, 2));
}

const LICENSE_CONFIG_PATH = path.join(DESKTOP, 'licensing-public-config.json');
function writeLicenseConfig() {
  const publicKey = (process.env.DTIT_LICENSE_PUBLIC_KEY || '').trim();
  const serverUrl = (process.env.DTIT_LICENSE_SERVER_URL || '').trim();
  if (!publicKey) {
    rmSync(LICENSE_CONFIG_PATH, { force: true });
    console.warn('No DTIT license public key supplied; offline and online license verification will be unavailable.');
    return;
  }
  let parsedKey;
  try { parsedKey = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }); }
  catch { throw new Error('DTIT_LICENSE_PUBLIC_KEY must be a base64 DER/SPKI public key.'); }
  if (parsedKey.asymmetricKeyType !== 'ed25519') throw new Error('DTIT_LICENSE_PUBLIC_KEY must be Ed25519.');
  let parsedUrl = null;
  if (serverUrl) {
    try { parsedUrl = new URL(serverUrl); } catch { throw new Error('DTIT_LICENSE_SERVER_URL is invalid.'); }
    if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsedUrl.hostname))) {
      throw new Error('DTIT_LICENSE_SERVER_URL must use HTTPS except for loopback development.');
    }
  }
  writeFileSync(LICENSE_CONFIG_PATH, JSON.stringify({ publicKey, ...(parsedUrl ? { serverUrl: parsedUrl.toString().replace(/\/$/, '') } : {}) }, null, 2));
  console.log(parsedUrl ? 'Embedded public-only DTIT license trust configuration (online + offline).' : 'Embedded public-only DTIT license trust configuration (offline mode).');
}
writeLicenseConfig();

const packager = (await import('@electron/packager')).default;
const results = [];

// ═══════════════════════════════════════════════════════════════
// Step 2: macOS (universal)
// ═══════════════════════════════════════════════════════════════
if (buildMac) {
  const t1 = Date.now();
  const OUT_DIR = path.join(DESKTOP, 'out');
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true });

  console.log('\n=== Packaging macOS universal (arm64 + x64) ===');

  const commonOpts = {
    dir: DESKTOP,
    name: 'DTIT Repair AI',
    platform: 'darwin',
    out: OUT_DIR,
    overwrite: true,
    icon: existsSync(path.join(DESKTOP, 'icon.icns'))
      ? path.join(DESKTOP, 'icon.icns')
      : undefined,
    appBundleId: 'com.dtit.repairai',
    appVersion: APP_VERSION,
    ignore: [...IGNORE_PATTERNS, /^\/bin\/win32($|\/)/],
  };

  writeBuildInfo('darwin-universal');
  console.log('  --- arm64 ---');
  const [arm64Path] = await packager({ ...commonOpts, arch: 'arm64' });
  console.log('  --- x64 ---');
  const [x64Path] = await packager({ ...commonOpts, arch: 'x64' });

  const { makeUniversalApp } = await import('@electron/universal');
  const universalDir = path.join(OUT_DIR, 'DTIT Repair AI-darwin-universal');
  mkdirSync(universalDir, { recursive: true });
  const universalAppPath = path.join(universalDir, 'DTIT Repair AI.app');

  console.log('  --- Merging into universal binary ---');
  await makeUniversalApp({
    x64AppPath: path.join(x64Path, 'DTIT Repair AI.app'),
    arm64AppPath: path.join(arm64Path, 'DTIT Repair AI.app'),
    outAppPath: universalAppPath,
    force: true,
  });

  rmSync(arm64Path, { recursive: true });
  rmSync(x64Path, { recursive: true });

  const zipName = `DTIT-Repair-AI-macOS-universal-v${APP_VERSION}.zip`;
  const zipPath = path.join(OUT_DIR, zipName);
  console.log(`  --- Creating ${zipName} ---`);
  zipApp(universalAppPath, zipPath);

  results.push({ target: 'macOS universal', path: zipPath, time: elapsed(t1) });
}

// ═══════════════════════════════════════════════════════════════
// Step 3: macOS Legacy (Electron 22, x64)
// ═══════════════════════════════════════════════════════════════
if (buildLegacy) {
  const t2 = Date.now();
  const OUT_DIR = path.join(DESKTOP, 'out-legacy');
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true });

  console.log(`\n=== Packaging macOS legacy (Electron ${LEGACY_ELECTRON_VERSION}, x64) ===`);
  writeBuildInfo('darwin-x64-legacy');

  const [appPath] = await packager({
    dir: DESKTOP,
    name: 'DTIT Repair AI Legacy',
    platform: 'darwin',
    arch: 'x64',
    electronVersion: LEGACY_ELECTRON_VERSION,
    out: OUT_DIR,
    overwrite: true,
    icon: existsSync(path.join(DESKTOP, 'icon.icns'))
      ? path.join(DESKTOP, 'icon.icns')
      : undefined,
    appBundleId: 'com.dtit.repairai',
    appVersion: APP_VERSION,
    // Ship the fat darwin/server (macOS runs its x64 slice on legacy).
    ignore: [...IGNORE_PATTERNS, /^\/bin\/win32($|\/)/],
  });

  const zipName = `DTIT-Repair-AI-Legacy-macOS-x64-v${APP_VERSION}.zip`;
  const zipPath = path.join(OUT_DIR, zipName);
  console.log(`  --- Creating ${zipName} ---`);
  zipApp(path.join(appPath, 'DTIT Repair AI Legacy.app'), zipPath);

  results.push({ target: 'macOS legacy (x64)', path: zipPath, time: elapsed(t2) });
}

// ═══════════════════════════════════════════════════════════════
// Step 4: Windows (x64)
// ═══════════════════════════════════════════════════════════════
if (buildWin) {
  const t3 = Date.now();
  const OUT_DIR = path.join(DESKTOP, 'out-win');
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true });

  console.log('\n=== Packaging Windows (x64) ===');
  writeBuildInfo('win32-x64');

  const [appPath] = await packager({
    dir: DESKTOP,
    name: 'DTIT Repair AI',
    platform: 'win32',
    arch: 'x64',
    out: OUT_DIR,
    overwrite: true,
    icon: existsSync(path.join(DESKTOP, 'icon.ico'))
      ? path.join(DESKTOP, 'icon.ico')
      : undefined,
    appVersion: APP_VERSION,
    win32metadata: {
      ProductName: 'DTIT Repair AI',
      CompanyName: 'DTIT Repair AI',
      FileDescription: 'PCB Boardview File Viewer',
    },
    ignore: [...IGNORE_PATTERNS, /^\/bin\/darwin($|\/)/],
  });

  const zipName = `DTIT-Repair-AI-Windows-x64-v${APP_VERSION}.zip`;
  const zipPath = path.join(OUT_DIR, zipName);
  console.log(`  --- Creating ${zipName} ---`);
  zipApp(appPath, zipPath);

  results.push({ target: 'Windows (x64)', path: zipPath, time: elapsed(t3) });
}

if (existsSync(LICENSE_CONFIG_PATH)) {
  cpSync(LICENSE_CONFIG_PATH, path.join(BIN_DIR, 'licensing-public-config.json'));
}
rmSync(BUILD_INFO, { force: true });
rmSync(LICENSE_CONFIG_PATH, { force: true });

// ═══════════════════════════════════════════════════════════════
// Summary
// ═══════════════════════════════════════════════════════════════
console.log(`\n${'═'.repeat(60)}`);
console.log(`  Build complete — DTIT Repair AI v${APP_VERSION}  (${elapsed(t0)} total)`);
console.log(`${'═'.repeat(60)}`);
for (const r of results) {
  console.log(`  ✅  ${r.target.padEnd(22)} ${r.time.padStart(7)}  →  ${r.path}`);
}
console.log();
