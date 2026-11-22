const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  confirmAction: (payload) => ipcRenderer.invoke('dialog:confirmAction', payload),
  focusInput: () => ipcRenderer.invoke('window:focusInput'),

  // Open system file-picker dialog
  openFile: (filters) => ipcRenderer.invoke('dialog:openFile', filters),
  listScanners: () => ipcRenderer.invoke('scanner:list'),
  scanDocument: (options) => ipcRenderer.invoke('scanner:scan', options),

  // Open a file in an available desktop editor/viewer
  openInWord: (absPath) => ipcRenderer.invoke('shell:openFile', absPath),
  printDocument: (payload) => ipcRenderer.invoke('document:print', payload),

  // Open a folder in Explorer / Finder
  openFolder: (absFolderPath) => ipcRenderer.invoke('shell:openFolder', absFolderPath),

  saveClientFile: (payload) => ipcRenderer.invoke('client-file:save', payload),
  getClientFile: (payload) => ipcRenderer.invoke('client-file:get', payload),
  readClientFile: (absPath) => ipcRenderer.invoke('client-file:read', absPath),
  updateClientFileMeta: (payload) => ipcRenderer.invoke('client-file:updateMeta', payload),
  backupClientFile: (payload) => ipcRenderer.invoke('client-file:backup', payload),
  openClientTaskFolder: (taskId) => ipcRenderer.invoke('client-file:openTaskFolder', taskId),

  // Watch a translation file for external saves, returns { ok, error }
  watchFile: (taskId, absPath) => ipcRenderer.invoke('file:watch', taskId, absPath),

  // Stop watching
  unwatchFile: (taskId) => ipcRenderer.invoke('file:unwatch', taskId),

  // Listen for file-changed events pushed from main
  onFileChanged: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('file:changed', handler);
    // Return a cleanup function
    return () => ipcRenderer.removeListener('file:changed', handler);
  },

  getActivationInfo: () => ipcRenderer.invoke('activation:get-info'),
  validateActivationKey: (key) => ipcRenderer.invoke('activation:validate-key', key),
  getRuntimeInfo: () => ipcRenderer.invoke('app:get-runtime-info'),
  setInstallMode: (mode) => ipcRenderer.invoke('install-mode:set', mode),
  logRenderer: (level, scope, payload) => ipcRenderer.send('renderer:log', { level, scope, payload }),
});
