const { app, BrowserWindow, dialog, ipcMain, Menu, shell, net, safeStorage } = require('electron');
const path = require('path');
const os = require('os');
const { registerWorklistIpc } = require('./worklist-files');
const { createUpdater, DEFAULT_FEEDS } = require('./updater');
const { createTrialTokenStore } = require('./trial-token');
const { createHardwareIdentity } = require('./hardware-identity');
const { createInstallationIdentity } = require('./installation-identity');
const { createLicenseTokenStore } = require('./license-token');
const { loadLicenseConfig, validateServerUrl } = require('./license-config');
const { importOfflineLicense } = require('./offline-license');
const licenseConfig = loadLicenseConfig({ appPath: __dirname, isPackaged: app.isPackaged });
const hardwareIdentity = createHardwareIdentity(); // retained for legacy TPM diagnostics
const installationIdentity = createInstallationIdentity({ app, safeStorage });
const licenseTokenStore = createLicenseTokenStore({
  app, safeStorage,
  publicKey: licenseConfig.publicKey,
  getFingerprint: () => installationIdentity.getIdentity().fingerprint || '',
});
const trialTokenStore = createTrialTokenStore({
  app, safeStorage,
  publicKey: licenseConfig.publicKey,
  getFingerprint: () => installationIdentity.getIdentity().fingerprint || '',
});
const fs = require('fs');
const {
  pickFreePort,
  isPortFree,
  resolveBoardDbPath,
  startBackend,
  waitForHealth,
  enableMcpConfig,
  stopBackend,
} = require('./backend-sidecar');

// The running backend sidecar, or null. { proc, port }.
let currentBackend = null;
// A sidecar spawned but not yet healthy (currentBackend is only set once
// health passes). Tracked so a quit / disable during the startup wait can
// still kill it instead of orphaning the process.
let startingProc = null;
// True while we deliberately kill the backend (user disabled MCP, a
// crash-retry is about to replace it, or the app is quitting) so the 'exit'
// listener can tell an intentional stop from a crash and the startup path can
// skip its failure dialog. Reset at the top of startBackendAndLoad().
let stoppingDeliberately = false;
// Consecutive mid-session crash retries (see handleUnexpectedExit).
let crashRetries = 0;

// ── GPU compatibility settings for Windows ──
// Keep Chromium's renderer and GPU sandbox enabled. If a machine has a GPU
// startup issue, the renderer crash handler below retries with GPU disabled;
// do not globally disable Chromium's security sandbox as a workaround.
// Fallback to software rendering if GPU is unavailable
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
app.disableHardwareAcceleration && void 0; // keep HW accel on, but add ANGLE fallback
app.commandLine.appendSwitch('use-angle', 'default');

// ── Crash logging ──
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {}
const LOG_FILE = path.join(LOG_DIR, 'dtit-repair-ai.log');

function log(level, msg) {
  const line = `[${new Date().toISOString()}] [${level}] ${msg}\n`;
  try { fs.appendFileSync(LOG_FILE, line); } catch {}
  if (level === 'ERROR') console.error(line.trim());
  else console.log(line.trim());
}

function logFatal(context, err) {
  const msg = `${context}: ${err?.stack || err?.message || err}`;
  log('FATAL', msg);
  try {
    dialog.showErrorBox(
      `DTIT Repair AI — Fatal Error`,
      `${context}\n\n${err?.stack || err?.message || String(err)}\n\nLog file: ${LOG_FILE}`,
    );
  } catch {}
}

process.on('uncaughtException', (err) => {
  logFatal('Uncaught exception in main process', err);
});

process.on('unhandledRejection', (reason) => {
  logFatal('Unhandled rejection in main process', reason);
});

log('INFO', '═══ DTIT Repair AI starting ═══');
log('INFO', `Electron ${process.versions.electron}, Chrome ${process.versions.chrome}, Node ${process.versions.node}`);
log('INFO', `Platform: ${process.platform} ${process.arch}`);
log('INFO', `App path: ${app.getAppPath()}`);
log('INFO', `User data: ${app.getPath('userData')}`);
log('INFO', `__dirname: ${__dirname}`);

// Serve the Vite build output from the bundled 'webapp' folder
const WEBAPP_DIR = path.join(__dirname, 'webapp');
log('INFO', `WEBAPP_DIR: ${WEBAPP_DIR}`);
log('INFO', `WEBAPP_DIR exists: ${fs.existsSync(WEBAPP_DIR)}`);
if (fs.existsSync(WEBAPP_DIR)) {
  try {
    const files = fs.readdirSync(WEBAPP_DIR);
    log('INFO', `WEBAPP_DIR contents: ${files.join(', ')}`);
    log('INFO', `index.html exists: ${files.includes('index.html')}`);
  } catch (e) {
    log('ERROR', `Failed to read WEBAPP_DIR: ${e.message}`);
  }
}

// ── Library folder persistence ──
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
  } catch { return {}; }
}

function saveSettings(settings) {
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

const BOARD_EXTENSIONS = new Set(['.bvr', '.bv', '.brd', '.bdv', '.fz', '.cae', '.cad', '.pcb', '.xzz', '.tvw']);
const PDF_EXTENSIONS = new Set(['.pdf']);

function scanDirectory(dirPath) {
  const results = [];
  let nextId = 1;

  function walk(dir, relPath) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return; }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      const rel = relPath ? relPath + '/' + entry.name : entry.name;

      if (entry.isDirectory()) {
        walk(fullPath, rel);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        let fileType = null;
        if (BOARD_EXTENSIONS.has(ext)) fileType = 'board';
        else if (PDF_EXTENSIONS.has(ext)) fileType = 'pdf';

        if (fileType) {
          let stats;
          try { stats = fs.statSync(fullPath); } catch { continue; }
          results.push({
            id: nextId++,
            path: rel,
            fullPath,
            filename: entry.name,
            extension: ext,
            file_type: fileType,
            size: stats.size,
            mod_time: Math.floor(stats.mtimeMs / 1000),
            scan_time: Math.floor(Date.now() / 1000),
            board_number: extractBoardNumber(entry.name),
            manufacturer: '',
            model: '',
            format_id: '',
            part_count: null,
            net_count: null,
            donor_pool: false,
            has_preview: false,
          });
        }
      }
    }
  }

  walk(dirPath, '');
  return results;
}

function extractBoardNumber(filename) {
  const m = filename.match(/(\d{3}-\d{5})/);
  return m ? m[1] : '';
}

function buildFolderTree(files, rootName) {
  const root = { name: rootName, path: '', children: [], files: [] };
  const dirs = new Map();
  dirs.set('', root);

  function ensureDir(dirPath) {
    if (dirs.has(dirPath)) return dirs.get(dirPath);
    const parent = path.dirname(dirPath);
    const parentNode = parent === '.' ? root : ensureDir(parent);
    const node = { name: path.basename(dirPath), path: dirPath, children: [], files: [] };
    parentNode.children.push(node);
    dirs.set(dirPath, node);
    return node;
  }

  for (const file of files) {
    const dir = path.dirname(file.path);
    const node = dir === '.' ? root : ensureDir(dir);
    node.files.push(file);
  }

  return root;
}

let mainWindow;

function createWindow() {
  log('INFO', 'Creating BrowserWindow...');
  const centralClientMode = Boolean(loadSettings().centralServerUrl);
  const preloadPath = path.join(__dirname, 'preload.js');
  log('INFO', `Preload path: ${preloadPath}`);
  log('INFO', `Preload exists: ${fs.existsSync(preloadPath)}`);

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    title: 'DTIT Repair AI',
    // Canonical DTIT Repair AI Windows icon (multi-size ICO).
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: centralClientMode ? ['--dtit-central-client'] : [],
    },
  });

  // 2-Window Mode: Dockview pops out the PDF group via window.open(). Override
  // child BrowserWindow options so the detached window has a sensible title,
  // no menu bar, the DTIT Repair AI icon, and the same preload as the main window.
  // Without this handler, Electron's default child window has the application
  // menu and a "DTIT Repair AI" title (inherited from the loaded page title).
  const childIconPath = path.join(__dirname, 'icon.ico');
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    log('INFO', `Popout requested: ${url}`);
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 900,
        height: 1200,
        minWidth: 400,
        minHeight: 400,
        title: 'DTIT Repair AI PDF',
        autoHideMenuBar: true,
        icon: fs.existsSync(childIconPath) ? childIconPath : undefined,
        webPreferences: {
          preload: preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
    };
  });

  // Log renderer crashes — retry once with GPU disabled on launch failure
  let retried = false;
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    log('ERROR', `Renderer process gone: reason=${details.reason}, exitCode=${details.exitCode}`);
    if (details.reason === 'launch-failed' && !retried) {
      retried = true;
      log('INFO', 'Retrying with GPU disabled...');
      app.commandLine.appendSwitch('disable-gpu');
      if (currentBackend) {
        mainWindow.loadURL(`http://127.0.0.1:${currentBackend.port}/`);
      } else {
        mainWindow.loadFile(path.join(WEBAPP_DIR, 'index.html'));
      }
    } else {
      logFatal('Renderer process gone', new Error(`reason: ${details.reason}, exitCode: ${details.exitCode}`));
    }
  });

  mainWindow.webContents.on('crashed', (_event, killed) => {
    logFatal('Renderer crashed', new Error(`killed: ${killed}`));
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    log('ERROR', `Failed to load: ${errorDescription} (code ${errorCode}) URL: ${validatedURL}`);
    dialog.showErrorBox(
      'DTIT Repair AI — Load Failed',
      `Failed to load the app.\n\n${errorDescription} (code ${errorCode})\nURL: ${validatedURL}\n\nLog: ${LOG_FILE}`,
    );
  });

  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    const levels = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
    log(levels[level] || 'INFO', `[renderer] ${message} (${sourceId}:${line})`);
  });

  boot();
  scheduleUpdateChecks();

  // Build a platform-aware native menu
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: () => checkForUpdatesFromMenu() },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Board…',
          accelerator: 'CmdOrCtrl+O',
          click: () => openFileDialog(),
        },
        { label: 'Edit Server Address…', click: () => mainWindow?.webContents.send('app:open-central-connection') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'User Guide', accelerator: 'F1', click: () => mainWindow?.webContents.send('app:open-help', 'start') },
        { label: 'Keyboard Shortcuts', click: () => mainWindow?.webContents.send('app:open-help', 'shortcuts') },
        { type: 'separator' },
        { label: 'Check for Updates…', click: () => checkForUpdatesFromMenu() },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function loadStaticFile() {
  const indexPath = path.join(WEBAPP_DIR, 'index.html');
  log('INFO', `Loading: ${indexPath}`);
  return mainWindow.loadFile(indexPath).then(() => {
    log('INFO', 'index.html loaded successfully');
  }).catch((err) => {
    logFatal('Failed to load index.html', err);
  });
}

/** Resolve the loopback port for the sidecar. Prefer the persisted port so an
 *  external MCP client's saved connect URL survives restarts; fall back to a
 *  fresh free port (and persist it) if the preferred one is taken. */
async function resolvePort() {
  const settings = loadSettings();
  if (settings.mcpPort && await isPortFree(settings.mcpPort)) {
    return settings.mcpPort;
  }
  const port = await pickFreePort();
  const s = loadSettings();
  s.mcpPort = port;
  saveSettings(s);
  return port;
}

/** Spawn the backend, wait for health, seed mcp_enabled, then load the window
 *  from it. On startup failure: kill, revert mcpEnabled to false so the next
 *  launch doesn't retry a broken setup, and fall back to loadStaticFile().
 *  Returns true on success. A later unexpected exit (genuine crash) is handled
 *  by the 'exit' listener -> handleUnexpectedExit(), not this function. */
async function startBackendAndLoad() {
  stoppingDeliberately = false;
  const settings = loadSettings();
  const port = await resolvePort();
  log('INFO', `Starting backend sidecar on port ${port}...`);
  const proc = startBackend({
    dataDir: app.getPath('userData'),
    libraryDir: settings.libraryPath || '',
    staticDir: WEBAPP_DIR,
    boardDbPath: resolveBoardDbPath(),
    port,
    features: getFeatureAccess().features,
  });
  startingProc = proc;
  proc.stdout.on('data', d => log('INFO', `[backend] ${d.toString().trim()}`));
  proc.stderr.on('data', d => log('ERROR', `[backend] ${d.toString().trim()}`));
  let exitedDuringStartup = false;
  proc.on('exit', (code, signal) => {
    log('ERROR', `Backend sidecar exited: code=${code} signal=${signal}`);
    if (startingProc === proc) startingProc = null;
    const wasCurrent = currentBackend && currentBackend.proc === proc;
    if (wasCurrent) currentBackend = null;
    if (!wasCurrent) { exitedDuringStartup = true; return; } // handled below
    if (stoppingDeliberately) return; // user-initiated, not a crash
    void handleUnexpectedExit();
  });

  const healthy = await waitForHealth(port);
  if (stoppingDeliberately) {
    // Torn down during startup (user disabled MCP, or the app is quitting).
    // Not a failure — don't disable MCP or pop a dialog.
    stopBackend(proc);
    startingProc = null;
    return false;
  }
  if (!healthy || exitedDuringStartup) {
    log('ERROR', 'Backend sidecar failed to become healthy — disabling MCP');
    stopBackend(proc);
    startingProc = null;
    const s = loadSettings();
    s.mcpEnabled = false;
    saveSettings(s);
    dialog.showErrorBox(
      'DTIT Repair AI — MCP server failed to start',
      `The local server did not become healthy in time. MCP has been disabled.\n\nLog: ${LOG_FILE}`,
    );
    return false;
  }

  // The local backend is a core standalone runtime. MCP remains opt-in
  // through Settings and is not enabled as a side effect of starting it.
  currentBackend = { proc, port };
  startingProc = null;
  crashRetries = 0;
  log('INFO', `Backend sidecar healthy, loading http://127.0.0.1:${port}/`);
  // Tolerate a load failure (e.g. the backend died in the narrow window
  // between the health check and here) rather than letting the rejection
  // bubble to the fatal-error handler; the did-fail-load handler already
  // surfaces a dialog, and a crash 'exit' will drive handleUnexpectedExit.
  try {
    await mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  } catch (err) {
    log('ERROR', `loadURL failed: ${err?.message || err}`);
  }
  return true;
}

/** A previously-healthy backend died mid-session. Retry with backoff (1s, 3s,
 *  9s); if exhausted, disable MCP and fall back to the static file so the app
 *  stays usable. */
async function handleUnexpectedExit() {
  if (crashRetries >= 3) {
    logFatal('Backend sidecar crashed repeatedly', new Error('Exceeded restart retries'));
    const s = loadSettings();
    s.mcpEnabled = false;
    saveSettings(s);
    await loadStaticFile();
    return;
  }
  crashRetries += 1;
  const delayMs = 1000 * 3 ** (crashRetries - 1); // 1s, 3s, 9s
  log('INFO', `Backend sidecar crashed — retrying in ${delayMs}ms (attempt ${crashRetries}/3)`);
  await new Promise(r => setTimeout(r, delayMs));
  // The user may have disabled MCP during the backoff (the stale page still
  // shows the toggle); don't resurrect a backend they just turned off.
  if (!loadSettings().mcpEnabled) {
    log('INFO', 'MCP disabled during crash backoff — not restarting backend');
    return;
  }
  await startBackendAndLoad();
}

function stopCurrentBackend() {
  // Mark deliberate teardown up front so an in-flight startBackendAndLoad
  // (still awaiting health) sees it and skips its failure dialog.
  stoppingDeliberately = true;
  if (startingProc) {
    stopBackend(startingProc);
    startingProc = null;
  }
  if (currentBackend) {
    stopBackend(currentBackend.proc);
    currentBackend = null;
  }
}

/** Startup entry point. Central URL explicitly selects LAN client mode;
 *  otherwise the Windows desktop always starts its loopback-only standalone API.
 *  MCP remains an optional feature and does not control backend availability. */
async function boot() {
  const settings = loadSettings();
  const trialRegistration = await registerTrialWithServer();
  log('INFO', 'Trial registration result: ' + trialRegistration.status);
  if (settings.centralServerUrl) {
    log('INFO', 'Central client mode: connecting to ' + settings.centralServerUrl);
    try { await mainWindow.loadURL(settings.centralServerUrl); }
    catch (err) { log('ERROR', 'Central server load failed: ' + (err?.message || err)); }
    return; // Never silently fall back to local sidecar or local data.
  }
  log('INFO', 'Standalone mode: starting local loopback backend automatically.');
  const ok = await startBackendAndLoad();
  if (ok) return;
  log('ERROR', 'Standalone backend unavailable; loading static recovery shell.');
  await loadStaticFile();
}

async function openFileDialog() {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Board File',
    filters: [
      {
        name: 'Board Files',
        extensions: ['bvr', 'bv', 'brd', 'fz', 'cae', 'cad', 'pcb', 'xzz'],
      },
      { name: 'PDF', extensions: ['pdf'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile', 'multiSelections'],
  });
  if (canceled || filePaths.length === 0) return;
  mainWindow.webContents.send('open-files', filePaths);
}

// IPC: renderer can also request the open dialog
ipcMain.handle('show-open-dialog', () => openFileDialog());

ipcMain.handle('central:get-url', () => loadSettings().centralServerUrl || '');
ipcMain.handle('central:test-url', async (_event, rawUrl) => {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) return { ok: false, message: 'Invalid server URL.' };
  let parsed;
  try { parsed = new URL(rawUrl.trim()); } catch { return { ok: false, message: 'Enter a valid HTTPS URL.' }; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash || parsed.search) {
    return { ok: false, message: 'Central Server URL must use HTTPS and cannot contain credentials, query parameters or fragments.' };
  }
  try {
    const healthUrl = new URL('/api/health', parsed).toString();
    const response = await net.fetch(healthUrl, { method: 'GET' });
    if (!response.ok) return { ok: false, message: 'Server responded with HTTP ' + response.status + '.' };
    const body = await response.json().catch(() => null);
    if (!body || body.status !== 'ok') return { ok: false, message: 'The address responded, but it is not a healthy DTIT Central Server.' };
    return { ok: true, message: 'DTIT Central Server is reachable and its HTTPS certificate is trusted.' };
  } catch (error) {
    const message = String(error?.message || error);
    return { ok: false, message: message.includes('CERT') || message.includes('certificate')
      ? 'TLS certificate is not trusted or does not match this hostname. Install the verified server certificate on this PC.'
      : 'Cannot reach the server. Check the hostname, LAN connection, firewall and port 8787.' };
  }
});
ipcMain.handle('central:provision', async (_event, payload) => {
  const settings = loadSettings();
  if (!settings.centralServerUrl) throw new Error('No Central Server is configured.');
  const targetBase = new URL(settings.centralServerUrl);
  const current = new URL(mainWindow?.webContents.getURL() || 'file:///');
  if (current.origin !== targetBase.origin) throw new Error('Provisioning is only allowed from the configured Central Server window.');
  const licenseToken = licenseTokenStore.getToken();
  if (!licenseToken) throw new Error('This Windows Client has no active signed DTIT product license.');
  const target = new URL('/api/central/setup', targetBase).toString();
  const response = await net.fetch(target, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, license_token: licenseToken }),
  });
  return { status: response.status, body: await response.text() };
});

ipcMain.handle('central:set-url', (_event, rawUrl) => {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) throw new Error('Invalid server URL');
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) {
    throw new Error('Central Server URL must be HTTPS and cannot contain credentials or a fragment');
  }
  const settings = loadSettings();
  settings.centralServerUrl = parsed.toString().replace(/\/+$/, '');
  saveSettings(settings);
  app.relaunch();
  app.exit(0);
  return true;
});
ipcMain.handle('central:disconnect', () => {
  const settings = loadSettings();
  delete settings.centralServerUrl;
  saveSettings(settings);
  app.relaunch();
  app.exit(0);
  return true;
});

// Reveal a library file in the OS file browser. Path is interpreted
// relative to the persisted library folder. Guards: relative path must
// resolve inside libraryDir (no traversal); file must exist.
ipcMain.handle('show-item-in-folder', (_event, relativePath) => {
  if (typeof relativePath !== 'string' || !relativePath) return false;
  const libraryDir = loadSettings().libraryPath;
  if (!libraryDir) return false;
  const root = path.resolve(libraryDir);
  const abs = path.resolve(root, relativePath);
  // Containment check: abs must equal root or live under it (root + sep).
  if (abs !== root && !abs.startsWith(root + path.sep)) return false;
  if (!fs.existsSync(abs)) return false;
  shell.showItemInFolder(abs);
  return true;
});

// Return process.platform — used by the renderer for label formatting.
ipcMain.handle('platform', () => process.platform);

// Licensing L1: encrypted local trial status. Activation and server validation
// are added in later licensing phases; this endpoint never grants a paid license.
function getFeatureAccess() {
  const paid = licenseTokenStore.getStatus();
  if (paid.status === 'license_active' && Array.isArray(paid.claims.features)) {
    return { status: 'licensed', plan: paid.claims.plan, features: paid.claims.features };
  }
  const trial = trialTokenStore.getStatus();
  if (trial.status === 'trial_active') {
    return { status: 'trial', plan: 'trial', features: ['board_viewer', 'pdf_viewer', 'databank', 'worklists', 'schematic_ai'] };
  }
  return { status: paid.status === 'no_license' ? trial.status : paid.status, plan: null, features: [] };
}

ipcMain.handle('licensing:get-trial-status', () => {
  const paid = licenseTokenStore.getStatus();
  if (paid.status === 'license_active') {
    return { ...paid, plan: paid.claims.plan, features: paid.claims.features, trialDays: 0, remainingDays: Math.max(0, Math.ceil((paid.claims.expires_at * 1000 - Date.now()) / 86400000)), expiresAt: paid.claims.expires_at * 1000, features: paid.claims.features, activationMode: paid.claims.activation_mode || 'online' };
  }
  const trial = trialTokenStore.getStatus();
  return { ...trial, features: trial.status === 'trial_active' ? ['board_viewer', 'pdf_viewer', 'databank', 'worklists', 'schematic_ai'] : [], licenseStatus: paid.status === 'no_license' ? undefined : paid.status };
});
ipcMain.handle('licensing:get-feature-access', () => getFeatureAccess());

ipcMain.handle('licensing:get-license-status', () => licenseTokenStore.getStatus());
function getLicenseServerUrl() {
  const settings = loadSettings();
  return validateServerUrl(settings.licenseServerUrl) || licenseConfig.serverUrl;
}

// L3 trial registration: only a server-signed, installation-bound token grants
// trial entitlements. A local first-run timestamp alone is never sufficient.
async function registerTrialWithServer() {
  if (licenseTokenStore.getStatus().status === 'license_active') return { status: 'licensed' };
  if (!licenseConfig.publicKey) return { status: 'verification_not_configured' };
  const serverUrl = getLicenseServerUrl();
  if (!serverUrl) return { status: 'server_not_configured' };
  let base;
  try { base = new URL(serverUrl); } catch { return { status: 'server_configuration_invalid' }; }
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
    return { status: 'insecure_server_url' };
  }
  const identity = installationIdentity.getIdentity();
  if (identity.status !== 'ok') return { status: 'device_identity_unavailable' };
  try {
    const response = await net.fetch(new URL('/v1/trial/register', base).toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        installation_id: identity.installationId,
        public_key: identity.publicKey,
        fingerprint: identity.fingerprint,
      }),
    });
    let payload;
    try { payload = await response.json(); } catch { return { status: 'invalid_server_response' }; }
    if (!response.ok || typeof payload.token !== 'string') {
      return { status: 'registration_rejected', code: payload.error || ('http_' + response.status) };
    }
    const saved = trialTokenStore.save(payload.token);
    if (saved.status !== 'trial_active') return { status: 'signed_trial_rejected', code: saved.status };
    log('INFO', 'Server-signed trial validated; existing=' + Boolean(payload.existing));
    return { status: 'trial_active', existing: Boolean(payload.existing) };
  } catch (error) {
    const detail = String(error?.message || error);
    log('WARN', 'Trial server registration unavailable: ' + detail);
    return { status: /CERT|certificate|trust|authority/i.test(detail) ? 'tls_untrusted' : 'network_error' };
  }
}
ipcMain.handle('licensing:get-configuration', () => ({
  offlineAvailable: licenseConfig.offlineConfigured,
  onlineAvailable: licenseConfig.configured,
  serverUrl: getLicenseServerUrl(),
}));
ipcMain.handle('licensing:set-server-url', (_event, rawUrl) => {
  const serverUrl = validateServerUrl(rawUrl);
  if (!serverUrl || new URL(serverUrl).protocol !== 'https:') throw new Error('Enter a valid HTTPS server URL, for example https://DTIT-SERVER:8788.');
  const settings = loadSettings();
  settings.licenseServerUrl = serverUrl;
  saveSettings(settings);
  return { saved: true, serverUrl };
});
ipcMain.handle('licensing:test-server', async (_event, rawUrl) => {
  const serverUrl = validateServerUrl(rawUrl);
  if (!serverUrl || new URL(serverUrl).protocol !== 'https:') return { ok: false, message: 'Enter a valid HTTPS URL.' };
  try {
    const response = await net.fetch(new URL('/health', serverUrl).toString(), { method: 'GET' });
    if (!response.ok) return { ok: false, message: 'Server responded with HTTP ' + response.status + '.' };
    return { ok: true, message: 'License Server is reachable.' };
  } catch (error) {
    const detail = String(error?.message || error);
    const certificateFailure = /CERT|certificate|trust|authority/i.test(detail);
    return {
      ok: false,
      message: certificateFailure
        ? 'TLS certificate is not trusted or does not match this hostname. Open Start Menu > DTIT AI REPAIR > Trust DTIT License Server Certificate, verify the SHA-256 fingerprint with the Server PC, then test again.'
        : 'Could not reach the License Server. Check that it is running, the hostname resolves, and TCP port 8788 is allowed on the private LAN.',
    };
  }
});
ipcMain.handle('licensing:import-offline-license', async () => {
  if (!licenseConfig.offlineConfigured) {
    return { status: 'verification_not_configured', message: 'This build has no DTIT license verification public key. Install a correctly configured build.' };
  }
  const identity = installationIdentity.getIdentity();
  if (identity.status !== 'ok') {
    return { status: 'device_identity_unavailable', message: 'The installation identity is unavailable. Do not delete the identity file.' };
  }
  const selected = await dialog.showOpenDialog(mainWindow, {
    title: 'Import DTIT Offline License',
    buttonLabel: 'Import License',
    properties: ['openFile'],
    filters: [{ name: 'DTIT Offline License', extensions: ['dtitlic', 'json', 'txt'] }],
  });
  if (selected.canceled || !selected.filePaths?.length) return { status: 'cancelled' };
  let input;
  try {
    const stats = fs.statSync(selected.filePaths[0]);
    if (!stats.isFile() || stats.size < 1 || stats.size > 16 * 1024) {
      return { status: 'invalid_file', message: 'License file must be a regular file no larger than 16 KB.' };
    }
    input = fs.readFileSync(selected.filePaths[0]);
  } catch {
    return { status: 'file_read_failed', message: 'Could not read the selected license file.' };
  }
  const result = importOfflineLicense({
    input,
    publicKey: licenseConfig.publicKey,
    fingerprint: identity.fingerprint,
    saveToken: token => licenseTokenStore.save(token),
  });
  if (result.status !== 'activated') {
    return { ...result, message: 'Offline license rejected: ' + result.status + '.' };
  }
  if (currentBackend) {
    stopCurrentBackend();
    await new Promise(resolve => setTimeout(resolve, 400));
    const restarted = await startBackendAndLoad();
    if (!restarted) return { status: 'activated_backend_restart_failed', message: 'License is active, but the local backend could not restart. Restart the application.' };
  }
  return { status: 'activated', message: 'Offline license signature, product, expiry, features and installation fingerprint verified.' };
});

// Backward-compatible IPC name; the payload is the software Installation ID identity, not TPM data.
ipcMain.handle('licensing:get-hardware-identity', () => installationIdentity.getIdentity());
ipcMain.handle('licensing:get-installation-identity', () => installationIdentity.getIdentity());
ipcMain.handle('licensing:sign-challenge', (_event, challenge) => installationIdentity.signChallenge(challenge));

ipcMain.handle('licensing:activate-license', async (_event, activationKey) => {
  if (typeof activationKey !== 'string' || !/^[A-Z0-9-]{12,80}$/.test(activationKey.trim().toUpperCase())) return { status: 'invalid_input', message: 'Enter a valid activation key.' };
  const serverUrl = getLicenseServerUrl();
  if (!serverUrl) return { status: 'server_not_configured', message: 'The licensing server has not been configured for this build. Contact your DTIT administrator.' };
  let base;
  try { base = new URL(serverUrl); } catch { return { status: 'server_configuration_invalid', message: 'The licensing server URL is invalid.' }; }
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) return { status: 'insecure_server_url', message: 'License activation requires HTTPS.' };
  const identity = installationIdentity.getIdentity();
  if (identity.status !== 'ok') return { status: 'device_identity_unavailable', message: 'The installation identity is unavailable. Check Windows secure storage and do not delete the licensing identity file.' };
  try {
    const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    const challengeResponse = await net.fetch(new URL('/v1/license/challenge', base).toString(), { method: 'POST', headers, body: JSON.stringify({ installation_id: identity.installationId, public_key: identity.publicKey, fingerprint: identity.fingerprint }) });
    const challenge = await challengeResponse.json();
    if (!challengeResponse.ok || typeof challenge.challenge_id !== 'string' || typeof challenge.challenge !== 'string') return { status: 'challenge_failed', message: challenge.error || 'The licensing server could not issue a device challenge.' };
    const proof = installationIdentity.signChallenge(challenge.challenge);
    if (proof.status !== 'ok' || typeof proof.signature !== 'string') return { status: 'device_proof_failed', message: proof.message || proof.code || 'The installation key could not sign the activation challenge.' };
    const response = await net.fetch(new URL('/v1/license/activate', base).toString(), { method: 'POST', headers, body: JSON.stringify({ activation_key: activationKey.trim().toUpperCase(), installation_id: identity.installationId, public_key: identity.publicKey, fingerprint: identity.fingerprint, challenge_id: challenge.challenge_id, challenge: challenge.challenge, signature: proof.signature }) });
    const payload = await response.json();
    if (!response.ok) return { status: 'rejected', message: payload.message || payload.error || 'The licensing server rejected this activation.' };
    if (typeof payload.token !== 'string') return { status: 'verification_failed', message: 'Server response did not contain a signed license token.' };
    const verified = licenseTokenStore.save(payload.token);
    if (verified.status !== 'license_active') return { status: 'verification_failed', message: 'Signed license rejected: ' + verified.status + '.' };
    // The sidecar snapshots entitlements at process start. Restart it after
    // successful activation so backend API permissions immediately match the
    // newly verified signed license claims.
    if (currentBackend) {
      stopCurrentBackend();
      await new Promise(resolve => setTimeout(resolve, 400));
      const restarted = await startBackendAndLoad();
      if (!restarted) return { status: 'activated_backend_restart_failed', message: 'License is active, but the local backend could not restart with the new permissions. Restart the application.' };
    }
    return { status: 'activated', message: 'Installation-key challenge, license signature, installation binding and feature entitlements verified.' };
  } catch { return { status: 'network_error', message: 'Could not contact the licensing server. Check your internet connection.' }; }
});

// Worklists: <userData>/worklists/<id>.json — the same directory and format
// the backend sidecar serves (its DATA_DIR is userData), so worklists are the
// same with MCP on or off. The renderer only calls these when no backend
// answers. See worklist-files.js.
registerWorklistIpc(ipcMain, path.join(app.getPath('userData'), 'worklists'));

// MCP server sidecar toggle. Persisted in settings.json; gates whether the Go
// backend child process is spawned. Enabling spawns + health-checks + reloads
// the window from the backend origin; disabling kills it + reloads the static
// file. Returns whether MCP is enabled after the call (false if a requested
// enable failed to become healthy).
ipcMain.handle('get-mcp-enabled', () => !!loadSettings().mcpEnabled);

ipcMain.handle('set-mcp-enabled', async (_event, on) => {
  const settings = loadSettings();
  settings.mcpEnabled = !!on;
  saveSettings(settings);
  if (on) {
    // Idempotent: if a backend is already running (or mid-startup), don't
    // spawn a second one on a redundant enable.
    if (currentBackend || startingProc) return true;
    return await startBackendAndLoad(); // true on success, false if unhealthy
  }
  stopCurrentBackend();
  await loadStaticFile();
  return false;
});

// IPC: read a file from disk and return its ArrayBuffer + metadata
ipcMain.handle('read-file', async (_event, filePath) => {
  const stats = fs.statSync(filePath);
  const buffer = fs.readFileSync(filePath);
  return {
    name: path.basename(filePath),
    size: stats.size,
    lastModified: stats.mtimeMs,
    buffer: buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength,
    ),
  };
});

// ── Library folder IPC ──

ipcMain.handle('get-library-path', () => {
  const settings = loadSettings();
  return settings.libraryPath || null;
});

ipcMain.handle('set-library-path', async (_event, folderPath) => {
  const settings = loadSettings();
  settings.libraryPath = folderPath;
  saveSettings(settings);
  return true;
});

ipcMain.handle('select-library-folder', async () => {
  const settings = loadSettings();
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Library Folder',
    defaultPath: settings.libraryPath || undefined,
    properties: ['openDirectory'],
  });
  if (canceled || filePaths.length === 0) return null;
  const folderPath = filePaths[0];
  settings.libraryPath = folderPath;
  saveSettings(settings);
  return folderPath;
});

ipcMain.handle('scan-library', async () => {
  const settings = loadSettings();
  const libraryPath = settings.libraryPath;
  if (!libraryPath || !fs.existsSync(libraryPath)) {
    return { files: [], tree: null, error: 'No library folder configured' };
  }
  const t0 = Date.now();
  const files = scanDirectory(libraryPath);
  const tree = buildFolderTree(files, path.basename(libraryPath));
  return {
    files,
    tree,
    duration_ms: Date.now() - t0,
  };
});

ipcMain.handle('read-library-file', async (_event, relativePath) => {
  const settings = loadSettings();
  const libraryPath = settings.libraryPath;
  if (!libraryPath) throw new Error('No library folder configured');
  const fullPath = path.join(libraryPath, relativePath);
  // Security: ensure the resolved path is within the library folder
  const resolved = path.resolve(fullPath);
  const resolvedLib = path.resolve(libraryPath);
  // Case-insensitive comparison on Windows
  const a = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const b = process.platform === 'win32' ? resolvedLib.toLowerCase() : resolvedLib;
  if (!a.startsWith(b)) {
    throw new Error('Path traversal detected');
  }
  const stats = fs.statSync(resolved);
  const buffer = fs.readFileSync(resolved);
  return {
    name: path.basename(resolved),
    size: stats.size,
    lastModified: stats.mtimeMs,
    buffer: buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength,
    ),
  };
});

// ── Self-update (updater.js; plan docs/plans/2026-10-29-desktop-update-path.md) ──
//
// build-info.json is written by build-all.mjs: which zip this app came from
// and the minisign keys it trusts. A packaged app takes no override; a dev
// run (`electron .`) reads BOARDRIPPER_UPDATE_* from the environment, which
// is what tests/electron-update.spec.ts uses.
function readBuildInfo() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8')); }
  catch { return {}; }
}
const buildInfo = readBuildInfo();
const devEnv = app.isPackaged ? {} : process.env;
const splitList = (v) => String(v).split(',').map(x => x.trim()).filter(Boolean);
// app.getVersion() reads desktop/package.json (1.0.0, never bumped), so the
// release version comes from build-info.json.
const UPDATE_VERSION = devEnv.BOARDRIPPER_APP_VERSION || buildInfo.version || app.getVersion();

/** GET over Electron's net stack (system proxy, follows redirects). The body
 *  is capped at maxBytes; with `file` it streams there instead of memory. */
function netRequest(url, { maxBytes, timeoutMs, file, onProgress }) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { try { req.abort(); } catch {} reject(err); } else resolve(value);
    };
    const req = net.request({ url, redirect: 'follow' });
    req.setHeader('User-Agent', `DTIT-Repair-AI-Desktop/${UPDATE_VERSION}`);
    req.setHeader('Cache-Control', 'no-cache');
    const timer = setTimeout(() => finish(new Error('timed out')), timeoutMs);
    req.on('response', (res) => {
      if (res.statusCode !== 200) return finish(new Error(`HTTP ${res.statusCode}`));
      const out = file ? fs.createWriteStream(file) : null;
      const chunks = [];
      let received = 0;
      let lastProgress = 0;
      res.on('data', (chunk) => {
        if (done) return;
        received += chunk.length;
        if (received > maxBytes) { out?.destroy(); return finish(new Error(`larger than ${maxBytes} bytes`)); }
        if (out) out.write(chunk); else chunks.push(chunk);
        const now = Date.now();
        if (onProgress && now - lastProgress > 200) { lastProgress = now; onProgress(received); }
      });
      res.on('end', () => {
        if (done) return;
        if (!out) return finish(null, Buffer.concat(chunks));
        out.end(() => { onProgress?.(received); finish(null); });
      });
      res.on('error', (err) => { out?.destroy(); finish(err); });
    });
    req.on('error', (err) => finish(err));
    req.end();
  });
}

const updater = createUpdater({
  currentVersion: UPDATE_VERSION,
  build: devEnv.BOARDRIPPER_UPDATE_BUILD || buildInfo.build
    || (process.platform === 'win32' ? 'win32-x64' : process.platform === 'darwin' ? 'darwin-universal' : `${process.platform}-${process.arch}`),
  pubKeys: devEnv.BOARDRIPPER_UPDATE_PUBKEY ? splitList(devEnv.BOARDRIPPER_UPDATE_PUBKEY) : (buildInfo.pubKeys || []),
  feeds: devEnv.BOARDRIPPER_UPDATE_FEEDS ? splitList(devEnv.BOARDRIPPER_UPDATE_FEEDS)
    : (buildInfo.feeds && buildInfo.feeds.length ? buildInfo.feeds : DEFAULT_FEEDS),
  request: netRequest,
  loadSettings,
  saveSettings,
  log,
  userData: app.getPath('userData'),
  logDir: LOG_DIR,
  tmpDir: os.tmpdir(),
  execPath: process.execPath,
  platform: process.platform,
  isPackaged: app.isPackaged,
  pid: process.pid,
  revealFile: (p) => { if (!devEnv.BOARDRIPPER_UPDATE_NO_REVEAL) shell.showItemInFolder(p); },
  onState: (state) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('update:state', state);
    }
  },
});
if (!updater.getState().enabled) log('INFO', 'Update checks off: this build trusts no signing key');
updater.cleanupOnLaunch();

const UPDATE_FIRST_CHECK_MS = 10_000;
const UPDATE_INTERVAL_MS = 6 * 60 * 60_000;
const UPDATE_FOCUS_STALE_MS = 60 * 60_000;
let relaunchAfterQuit = false;
let updateChecksScheduled = false;

function scheduleUpdateChecks() {
  if (updateChecksScheduled || !updater.getState().enabled) return;
  updateChecksScheduled = true;
  setTimeout(() => updater.check(), UPDATE_FIRST_CHECK_MS);
  setInterval(() => updater.check(), UPDATE_INTERVAL_MS).unref?.();
  mainWindow.on('focus', () => {
    if (Date.now() - updater.getState().checkedAt > UPDATE_FOCUS_STALE_MS) updater.check();
  });
}

function restartToUpdate() {
  relaunchAfterQuit = true;
  app.quit();
}

async function offerRestart() {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    message: 'The update is ready',
    detail: 'DTIT Repair AI installs it when it quits. Restart now?',
    buttons: ['Restart Now', 'Later'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) restartToUpdate();
}

/** The menu item: a check the user asked for, answered in a dialog. */
async function checkForUpdatesFromMenu() {
  if (!updater.getState().enabled) {
    await dialog.showMessageBox(mainWindow, { type: 'info', message: 'Updates are not available in this build', detail: 'It was built without a trusted signing key.' });
    return;
  }
  let st = updater.getState();
  if (st.phase === 'ready') return offerRestart();
  if (st.phase === 'downloading' || st.phase === 'staging') {
    await dialog.showMessageBox(mainWindow, { type: 'info', message: 'An update is downloading', detail: 'Its progress shows on the version badge in the toolbar.' });
    return;
  }
  st = await updater.check({ manual: true });
  if (st.phase === 'error') {
    await dialog.showMessageBox(mainWindow, { type: 'warning', message: 'Could not check for updates', detail: st.error || '' });
    return;
  }
  if (st.phase !== 'available') {
    await dialog.showMessageBox(mainWindow, { type: 'info', message: 'DTIT Repair AI is up to date', detail: `You are running ${st.current}.` });
    return;
  }
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    message: `DTIT Repair AI ${st.latest.version} is available`,
    detail: `You are running ${st.current}.`,
    buttons: ['Download and Install', 'Release Notes', 'Later'],
    defaultId: 0,
    cancelId: 2,
  });
  if (response === 1) openNotes();
  if (response !== 0) return;
  st = await updater.install();
  if (st.phase === 'ready') return offerRestart();
  if (st.phase === 'error') {
    await dialog.showMessageBox(mainWindow, { type: 'warning', message: 'The update failed', detail: st.error || '' });
  } else if (st.phase === 'manual') {
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      message: 'The update was downloaded',
      detail: `It cannot be installed automatically because ${st.manualReason}. The verified zip is shown in ${process.platform === 'darwin' ? 'Finder' : 'Explorer'}.`,
    });
  }
}

function openNotes() {
  const url = updater.getState().latest?.notes_url;
  if (typeof url === 'string' && /^https:\/\//.test(url)) shell.openExternal(url);
}

ipcMain.handle('update:get-state', () => updater.getState());
ipcMain.handle('update:check', () => updater.check({ manual: true }));
ipcMain.handle('update:skip', () => { updater.skip(); return updater.getState(); });
ipcMain.handle('update:install', () => updater.install());
ipcMain.handle('update:restart', () => { if (updater.hasStaged()) restartToUpdate(); return false; });
ipcMain.handle('update:open-notes', () => openNotes());
ipcMain.handle('update:reveal', () => {
  const p = updater.getState().manualPath;
  if (p && fs.existsSync(p)) shell.showItemInFolder(p);
});

app.on('will-quit', () => {
  updater.applyOnQuit({ relaunch: relaunchAfterQuit });
});

app.whenReady().then(() => {
  log('INFO', 'App ready');
  try {
    createWindow();
  } catch (err) {
    logFatal('Failed to create window', err);
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  stopCurrentBackend();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
