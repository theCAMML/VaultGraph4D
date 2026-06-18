const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Vault operations
  getVaults: () => ipcRenderer.invoke('get-vaults'),
  getGraph: (vaultName) => ipcRenderer.invoke('get-graph', vaultName),
  refreshGraph: (vaultName) => ipcRenderer.invoke('refresh-graph', vaultName),
  getNote: (vaultName, notePath) => ipcRenderer.invoke('get-note', vaultName, notePath),
  saveNote: (vaultName, notePath, content) => ipcRenderer.invoke('save-note', vaultName, notePath, content),
  getBacklinks: (vaultName, notePath) => ipcRenderer.invoke('get-backlinks', vaultName, notePath),
  getStats: (vaultName) => ipcRenderer.invoke('get-stats', vaultName),
  addVault: () => ipcRenderer.invoke('add-vault'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // Window controls
  minimize: () => ipcRenderer.send('window-minimize'),
  maximize: () => ipcRenderer.send('window-maximize'),
  close: () => ipcRenderer.send('window-close'),

  // Events from main process
  onAddVaultPrompt: (cb) => { ipcRenderer.removeAllListeners('add-vault-prompt'); ipcRenderer.on('add-vault-prompt', cb); },
  onRefreshGraph: (cb) => { ipcRenderer.removeAllListeners('refresh-graph'); ipcRenderer.on('refresh-graph', cb); },
  onExportPng: (cb) => { ipcRenderer.removeAllListeners('export-png'); ipcRenderer.on('export-png', cb); },
  onExportJson: (cb) => { ipcRenderer.removeAllListeners('export-json'); ipcRenderer.on('export-json', cb); },
  onZoomIn: (cb) => { ipcRenderer.removeAllListeners('zoom-in'); ipcRenderer.on('zoom-in', cb); },
  onZoomOut: (cb) => { ipcRenderer.removeAllListeners('zoom-out'); ipcRenderer.on('zoom-out', cb); },
  onShowShortcuts: (cb) => { ipcRenderer.removeAllListeners('show-shortcuts'); ipcRenderer.on('show-shortcuts', cb); },

  // Platform info
  platform: process.platform,
  isElectron: true,

  // Debug logging
  log: (msg) => ipcRenderer.send('renderer-log', msg),
});