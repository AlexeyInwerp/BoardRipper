const { contextBridge, ipcRenderer } = require('electron');
const centralClientMode = process.argv.includes('--dtit-central-client');
const disabledLocalBridge = () => Promise.reject(new Error('Local filesystem access is disabled in Central Client mode.'));

contextBridge.exposeInMainWorld('electronAPI', {
  centralClientMode,
  central: {
    getUrl: () => ipcRenderer.invoke('central:get-url'),
    setUrl: (url) => ipcRenderer.invoke('central:set-url', url),
    provision: (payload) => ipcRenderer.invoke('central:provision', payload),
    disconnect: () => ipcRenderer.invoke('central:disconnect'),
    onOpenConnection: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('app:open-central-connection', listener);
      return () => ipcRenderer.removeListener('app:open-central-connection', listener);
    },
  },
  licensing: {
    getTrialStatus: () => ipcRenderer.invoke('licensing:get-trial-status'),
    getFeatureAccess: () => ipcRenderer.invoke('licensing:get-feature-access'),

    getHardwareIdentity: () => ipcRenderer.invoke('licensing:get-hardware-identity'),
    signChallenge: (challengeBase64) => ipcRenderer.invoke('licensing:sign-challenge', challengeBase64),
    activateLicense: (activationKey) => ipcRenderer.invoke('licensing:activate-license', activationKey),
    importOfflineLicense: () => ipcRenderer.invoke('licensing:import-offline-license'),
    getConfiguration: () => ipcRenderer.invoke('licensing:get-configuration'),
  },
  // Open the in-app Help Center from the native application menu.
  onOpenHelp: (callback) => {
    const listener = (_event, section) => callback(section);
    ipcRenderer.on('app:open-help', listener);
    return () => ipcRenderer.removeListener('app:open-help', listener);
  },

  // Request native open-file dialog
  showOpenDialog: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('show-open-dialog'),

  // Read a file from an absolute path → { name, size, lastModified, buffer }
  readFile: centralClientMode ? disabledLocalBridge : (filePath) => ipcRenderer.invoke('read-file', filePath),

  // Listen for files opened via the native menu (Cmd+O) or drag-to-dock
  onOpenFiles: centralClientMode ? (() => () => {}) : (callback) => {
    ipcRenderer.on('open-files', (_event, filePaths) => callback(filePaths));
  },

  // ── Library folder ──

  // Get the persisted library folder path (or null)
  getLibraryPath: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('get-library-path'),

  // Set the library folder path
  setLibraryPath: centralClientMode ? disabledLocalBridge : (folderPath) => ipcRenderer.invoke('set-library-path', folderPath),

  // Open a native folder picker and persist the selection → returns path or null
  selectLibraryFolder: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('select-library-folder'),

  // Scan the library folder → { files, tree, duration_ms } or { error }
  scanLibrary: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('scan-library'),

  // Read a file from the library by relative path → { name, size, lastModified, buffer }
  readLibraryFile: centralClientMode ? disabledLocalBridge : (relativePath) => ipcRenderer.invoke('read-library-file', relativePath),

  // Reveal a library file in the OS file browser (Finder / Explorer /
  // default file manager) with the file highlighted. relativePath is
  // relative to the persisted library folder.
  showItemInFolder: centralClientMode ? disabledLocalBridge : (relativePath) => ipcRenderer.invoke('show-item-in-folder', relativePath),

  // Return process.platform from the main process. Used by the renderer
  // to format platform-conditional labels like "Show in Finder" vs
  // "Show in Explorer".
  platform: () => ipcRenderer.invoke('platform'),

  // MCP server sidecar toggle — persisted in Electron settings.json; gates
  // whether the Go backend child process is spawned at all. setMcpEnabled
  // resolves to whether MCP is enabled after the call (false if an enable
  // failed to become healthy).
  getMcpEnabled: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('get-mcp-enabled'),
  setMcpEnabled: centralClientMode ? disabledLocalBridge : (on) => ipcRenderer.invoke('set-mcp-enabled', on),

  // Worklist documents in <userData>/worklists/ (worklist-files.js). Used by
  // the renderer only while no backend answers.
  worklists: centralClientMode ? undefined : {
    list: (since) => ipcRenderer.invoke('worklist:list', since),
    get: (id) => ipcRenderer.invoke('worklist:get', id),
    put: (doc) => ipcRenderer.invoke('worklist:put', doc),
    delete: (id, rev) => ipcRenderer.invoke('worklist:delete', id, rev),
  },

  // Self-update (updater.js). onState returns an unsubscribe function.
  updates: {
    getState: () => ipcRenderer.invoke('update:get-state'),
    check: () => ipcRenderer.invoke('update:check'),
    skip: () => ipcRenderer.invoke('update:skip'),
    install: () => ipcRenderer.invoke('update:install'),
    restart: () => ipcRenderer.invoke('update:restart'),
    openNotes: () => ipcRenderer.invoke('update:open-notes'),
    reveal: () => ipcRenderer.invoke('update:reveal'),
    onState: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('update:state', listener);
      return () => ipcRenderer.removeListener('update:state', listener);
    },
  },
});
