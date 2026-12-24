const { contextBridge, ipcRenderer } = require('electron');
const centralClientMode = process.argv.includes('--dtit-central-client');
const disabledLocalBridge = () => Promise.reject(new Error('Local filesystem access is disabled in Central Client mode.'));

contextBridge.exposeInMainWorld('electronAPI', {
  centralClientMode,
  central: {
    getUrl: () => ipcRenderer.invoke('central:get-url'),
    testUrl: (url) => ipcRenderer.invoke('central:test-url', url),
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
    setServerUrl: (url) => ipcRenderer.invoke('licensing:set-server-url', url),
    testServer: (url) => ipcRenderer.invoke('licensing:test-server', url),
  },
  onOpenHelp: (callback) => {
    const listener = (_event, section) => callback(section);
    ipcRenderer.on('app:open-help', listener);
    return () => ipcRenderer.removeListener('app:open-help', listener);
  },
  showOpenDialog: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('show-open-dialog'),
  readFile: centralClientMode ? disabledLocalBridge : (filePath) => ipcRenderer.invoke('read-file', filePath),
  onOpenFiles: centralClientMode ? (() => () => {}) : (callback) => {
    ipcRenderer.on('open-files', (_event, filePaths) => callback(filePaths));
  },
  getLibraryPath: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('get-library-path'),
  setLibraryPath: centralClientMode ? disabledLocalBridge : (folderPath) => ipcRenderer.invoke('set-library-path', folderPath),
  selectLibraryFolder: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('select-library-folder'),
  scanLibrary: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('scan-library'),
  readLibraryFile: centralClientMode ? disabledLocalBridge : (relativePath) => ipcRenderer.invoke('read-library-file', relativePath),
  showItemInFolder: centralClientMode ? disabledLocalBridge : (relativePath) => ipcRenderer.invoke('show-item-in-folder', relativePath),
  platform: () => ipcRenderer.invoke('platform'),
  getMcpEnabled: centralClientMode ? disabledLocalBridge : () => ipcRenderer.invoke('get-mcp-enabled'),
  setMcpEnabled: centralClientMode ? disabledLocalBridge : (on) => ipcRenderer.invoke('set-mcp-enabled', on),
  worklists: centralClientMode ? undefined : {
    list: (since) => ipcRenderer.invoke('worklist:list', since),
    get: (id) => ipcRenderer.invoke('worklist:get', id),
    put: (doc) => ipcRenderer.invoke('worklist:put', doc),
    delete: (id, rev) => ipcRenderer.invoke('worklist:delete', id, rev),
  },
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
