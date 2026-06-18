const { app, BrowserWindow, ipcMain, dialog, Menu, Tray, nativeImage, shell } = require('electron');
const fs = require('fs');
const path = require('path');
let chokidar;
try { chokidar = require('chokidar'); } catch { chokidar = null; }

// ─── Single Instance Lock ──────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

// ─── GPU Resilience ──────────────────────────────────────────────────
// The GPU disk cache repeatedly fails with "Access is denied" on Windows
// when stale lock files survive a crash or are held by AV/indexing.
// appendSwitch alone doesn't fully work in packaged builds because the
// GPU process can spawn before main.js executes. We also proactively
// purge stale cache dirs on startup.
app.commandLine.appendSwitch('disable-gpu-cache');
app.commandLine.appendSwitch('disable-gpu-sandbox');

function cleanGpuCache() {
  try {
    const userData = app.getPath('userData');
    for (const dir of ['GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Cache', 'Code Cache']) {
      const p = path.join(userData, dir);
      if (fs.existsSync(p)) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    }
  } catch {}
}
cleanGpuCache();

// ─── Crash Safety ────────────────────────────────────────────────────
let gpuCrashCount = 0;
app.on('gpu-process-crashed', (event) => {
  gpuCrashCount++;
  console.error(`[VaultGraph4D] GPU process crashed (attempt ${gpuCrashCount})`);
  if (gpuCrashCount >= 2 && mainWindow && !mainWindow.isDestroyed()) {
    console.error('[VaultGraph4D] Repeated GPU crashes — falling back to software rendering');
    mainWindow.webContents.gpuInfo = {};
  }
});

process.on('uncaughtException', (err) => {
  console.error('[VaultGraph4D] Uncaught exception:', err);
});

// ─── State ───────────────────────────────────────────────────────────
let mainWindow = null;
let tray = null;
let vaults = {};
let graphCache = {};
const CACHE_TTL_MS = 5 * 60 * 1000;

// ─── Vault Discovery ─────────────────────────────────────────────────
function discoverVaults(rootDirs) {
  const found = {};
  for (const root of rootDirs) {
    if (!fs.existsSync(root)) continue;
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const vaultPath = path.join(root, entry.name);
      if (fs.existsSync(path.join(vaultPath, '.obsidian'))) {
        found[entry.name] = vaultPath;
      }
    }
  }
  return found;
}

function getDefaultVaultRoots() {
  const roots = [];
  // Windows drive letters
  for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('')) {
    const drive = `${letter}:\\`;
    if (fs.existsSync(drive)) roots.push(drive);
  }
  // Common vault locations
  const home = process.env.USERPROFILE || process.env.HOME || '';
  if (home) {
    roots.push(path.join(home, 'Documents'));
    roots.push(path.join(home, 'Desktop'));
  }
  return roots;
}

function loadVaults() {
  const roots = getDefaultVaultRoots();
  vaults = discoverVaults(roots);
  return vaults;
}

// ─── Markdown Parsing (same logic as server.js) ──────────────────────
function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return { data: {}, content };
  const data = {};
  const lines = match[1].split(/\r?\n/);
  let currentArray = null;
  for (const line of lines) {
    const arrMatch = line.match(/^(\w+):\s*$/);
    const kvMatch = line.match(/^(\w+):\s*(.*)$/);
    const listItem = line.match(/^\s+-\s+(.*)$/);
    if (listItem && currentArray) {
      currentArray.push(listItem[1].trim().replace(/^["']|["']$/g, ''));
    } else if (arrMatch) {
      currentArray = [];
      data[arrMatch[1]] = currentArray;
    } else if (kvMatch) {
      currentArray = null;
      let value = kvMatch[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (value.startsWith('[') && value.endsWith(']')) {
        value = value.slice(1, -1).split(',').map(s => s.trim().replace(/^["']|["']$/g, ''));
      }
      data[kvMatch[1]] = value;
    }
  }
  return { data, content: content.slice(match[0].length) };
}

function extractWikilinks(content) {
  const links = new Set();
  const regex = /\[\[([^\]]+)\]\]/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    let target = match[1];
    if (target.includes('|')) target = target.split('|')[0];
    if (target.includes('/')) target = target.split('/').pop();
    if (target.endsWith('.md')) target = target.slice(0, -3);
    links.add(target.trim());
  }
  return [...links];
}

function extractTags(content) {
  const tags = new Set();
  const regex = /(?:^|\s)#([a-zA-Z][\w/-]*)/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    tags.add(match[1]);
  }
  return [...tags];
}

function getTopFolder(relPath) {
  const parts = relPath.split(/[\\/]/);
  return parts.length > 1 ? parts[0] : 'root';
}

// ─── Graph Builder ───────────────────────────────────────────────────
function buildGraph(vaultPath) {
  const nodes = [];
  const links = [];
  const nameToIds = new Map();
  const idToNode = new Map();

  function scanDir(dir, relPath) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      const rel = relPath ? path.join(relPath, entry.name) : entry.name;
      if (entry.isDirectory()) {
        scanDir(fullPath, rel);
      } else if (entry.name.endsWith('.md')) {
        try {
          const raw = fs.readFileSync(fullPath, 'utf-8');
          const { data: fm, content: body } = parseFrontmatter(raw);
          const stat = fs.statSync(fullPath);
          const basename = entry.name.replace(/\.md$/, '');
          const id = rel.replace(/\\/g, '/');
          let date = null;
          if (fm.created) date = new Date(fm.created);
          else if (fm.date) date = new Date(fm.date);
          else if (fm.created_at) date = new Date(fm.created_at);
          else date = stat.mtime;
          if (isNaN(date.getTime())) date = stat.mtime;
          let tags = fm.tags || extractTags(body);
          if (!Array.isArray(tags)) tags = [tags].filter(Boolean);
          const node = {
            id, name: basename, folder: getTopFolder(rel), path: id,
            date: date.toISOString(), timestamp: date.getTime(),
            tags, wikilinks: extractWikilinks(body),
            degree: 0, size: body.length
          };
          nodes.push(node);
          idToNode.set(id, node);
          const key = basename.toLowerCase();
          if (!nameToIds.has(key)) nameToIds.set(key, []);
          nameToIds.get(key).push(id);
        } catch {}
      }
    }
  }

  scanDir(vaultPath, '');

  const linkSet = new Set();
  for (const node of nodes) {
    for (const targetName of node.wikilinks) {
      const matches = nameToIds.get(targetName.toLowerCase());
      if (matches && matches.length > 0) {
        const targetId = matches[0];
        if (targetId !== node.id) {
          const key = `${node.id}\u2192${targetId}`;
          if (!linkSet.has(key)) {
            linkSet.add(key);
            links.push({ source: node.id, target: targetId });
            node.degree++;
            const targetNode = idToNode.get(targetId);
            if (targetNode) targetNode.degree++;
          }
        }
      }
    }
  }

  const folders = [...new Set(nodes.map(n => n.folder))].sort();
  const dates = nodes.map(n => n.timestamp).filter(Boolean);
  return {
    nodes, links, folders,
    dateRange: dates.length > 0 ? { min: Math.min(...dates), max: Math.max(...dates) } : null,
    builtAt: Date.now()
  };
}

function getCachedGraph(vaultName) {
  const cached = graphCache[vaultName];
  if (cached && (Date.now() - cached.builtAt < CACHE_TTL_MS)) {
    return cached;
  }
  const vaultPath = vaults[vaultName];
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  graphCache[vaultName] = buildGraph(vaultPath);
  return graphCache[vaultName];
}

// ─── Stats ───────────────────────────────────────────────────────────
function getStats(vaultName) {
  const graph = getCachedGraph(vaultName);
  if (!graph) return {};
  const { nodes, links, folders } = graph;
  const byMonth = {};
  for (const n of nodes) {
    if (n.timestamp) {
      const d = new Date(n.timestamp);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      byMonth[key] = (byMonth[key] || 0) + 1;
    }
  }
  const topHubs = [...nodes].sort((a, b) => b.degree - a.degree).slice(0, 20).map(n => ({
    name: n.name, folder: n.folder, degree: n.degree, id: n.id
  }));
  const orphans = nodes.filter(n => n.degree === 0).map(n => ({ id: n.id, name: n.name, folder: n.folder }));
  const folderStats = folders.map(f => ({
    folder: f,
    count: nodes.filter(n => n.folder === f).length,
    links: nodes.filter(n => n.folder === f).reduce((s, n) => s + n.degree, 0)
  })).sort((a, b) => b.count - a.count);
  const tagCounts = {};
  for (const n of nodes) {
    if (n.tags) for (const t of n.tags) { tagCounts[t] = (tagCounts[t] || 0) + 1; }
  }
  const topTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([tag, count]) => ({ tag, count }));
  const avgLinks = nodes.length > 0 ? (links.length / nodes.length).toFixed(2) : 0;
  return {
    totalNotes: nodes.length, totalLinks: links.length, totalFolders: folders.length,
    totalOrphans: orphans.length, avgLinksPerNote: avgLinks,
    byMonth, topHubs, orphans, folderStats, topTags
  };
}

// ─── Window Control IPC (from titlebar) ──────────────────────────────
ipcMain.on('window-minimize', () => { if (mainWindow) mainWindow.minimize(); });
ipcMain.on('window-maximize', () => { if (mainWindow) { mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize(); } });
ipcMain.on('window-close', () => { if (mainWindow) mainWindow.close(); });

// ─── IPC Handlers ────────────────────────────────────────────────────
ipcMain.handle('get-vaults', async () => {
  loadVaults();
  const result = {};
  for (const [name, p] of Object.entries(vaults)) {
    result[name] = { path: p, exists: fs.existsSync(p) };
  }
  return result;
});

ipcMain.handle('get-graph', async (_event, vaultName) => {
  const graph = getCachedGraph(vaultName || Object.keys(vaults)[0] || '');
  if (!graph) return { error: `Vault not found: ${vaultName}` };
  return { ...graph, vault: vaultName };
});

ipcMain.handle('refresh-graph', async (_event, vaultName) => {
  if (vaultName) {
    delete graphCache[vaultName];
    const graph = getCachedGraph(vaultName);
    if (!graph) return { error: `Vault not found: ${vaultName}` };
    return { ok: true, notes: graph.nodes.length, links: graph.links.length };
  }
  for (const name of Object.keys(vaults)) {
    delete graphCache[name];
    getCachedGraph(name);
  }
  return { ok: true };
});

ipcMain.handle('get-note', async (_event, vaultName, notePath) => {
  const vaultPath = vaults[vaultName];
  if (!vaultPath || !notePath) return { error: 'vault and path required' };
  const fullPath = path.resolve(vaultPath, notePath);
  if (!fullPath.startsWith(path.resolve(vaultPath))) return { error: 'invalid path' };
  try {
    const raw = fs.readFileSync(fullPath, 'utf-8');
    const { data, content } = parseFrontmatter(raw);
    return { frontmatter: data, content, path: notePath };
  } catch { return { error: 'note not found' }; }
});

ipcMain.handle('save-note', async (_event, vaultName, notePath, content) => {
  const vaultPath = vaults[vaultName];
  if (!vaultPath || !notePath || content === undefined) return { error: 'vault, path, content required' };
  const fullPath = path.resolve(vaultPath, notePath);
  if (!fullPath.startsWith(path.resolve(vaultPath))) return { error: 'invalid path' };
  try {
    fs.writeFileSync(fullPath, content, 'utf-8');
    delete graphCache[vaultName];
    return { ok: true };
  } catch (e) { return { error: e.message }; }
});

ipcMain.handle('get-backlinks', async (_event, vaultName, notePath) => {
  const graph = getCachedGraph(vaultName);
  if (!graph || !notePath) return { backlinks: [] };
  const normalizedPath = notePath.replace(/\\/g, '/');
  const backlinks = [];
  const idToNode = new Map(graph.nodes.map(n => [n.id, n]));
  for (const link of graph.links) {
    const srcId = typeof link.source === 'object' ? link.source.id : link.source;
    const tgtId = typeof link.target === 'object' ? link.target.id : link.target;
    if (tgtId === normalizedPath || srcId === normalizedPath) {
      const otherId = tgtId === normalizedPath ? srcId : tgtId;
      const otherNode = idToNode.get(otherId);
      if (otherNode && otherId !== normalizedPath) {
        backlinks.push({
          id: otherNode.id, name: otherNode.name, folder: otherNode.folder,
          degree: otherNode.degree, direction: tgtId === normalizedPath ? 'incoming' : 'outgoing'
        });
      }
    }
  }
  return { backlinks };
});

ipcMain.handle('get-stats', async (_event, vaultName) => {
  return getStats(vaultName || Object.keys(vaults)[0] || '');
});

ipcMain.handle('add-vault', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Obsidian Vault Folder',
    properties: ['openDirectory'],
    buttonLabel: 'Add Vault'
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const vaultPath = result.filePaths[0];
  const vaultName = path.basename(vaultPath);
  if (!fs.existsSync(path.join(vaultPath, '.obsidian'))) {
    return { error: 'Not an Obsidian vault (no .obsidian folder found)' };
  }
  vaults[vaultName] = vaultPath;
  return { name: vaultName, path: vaultPath };
});

ipcMain.handle('open-external', async (_event, url) => {
  shell.openExternal(url);
});

// ─── Renderer Log ───────────────────────────────────────────────────
const logPath = path.join(app.getPath('userData'), 'renderer.log');
ipcMain.on('renderer-log', (_event, msg) => {
  const ts = new Date().toISOString();
  fs.appendFileSync(logPath, `[${ts}] ${msg}\n`);
});

// ─── Window Management ───────────────────────────────────────────────
function getWindowState() {
  const statePath = path.join(app.getPath('userData'), 'window-state.json');
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf-8'));
  } catch { return { width: 1400, height: 900 }; }
}

function saveWindowState(win) {
  const statePath = path.join(app.getPath('userData'), 'window-state.json');
  try {
    const bounds = win.getBounds();
    const isMax = win.isMaximized();
    fs.writeFileSync(statePath, JSON.stringify({ ...bounds, isMaximized: isMax }), 'utf-8');
  } catch {}
}

function createWindow() {
  const state = getWindowState();

  mainWindow = new BrowserWindow({
    width: state.width || 1400,
    height: state.height || 900,
    x: state.x,
    y: state.y,
    minWidth: 900,
    minHeight: 600,
    title: 'VaultGraph4D',
    backgroundColor: '#020208',
    icon: getIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    frame: false,    // Custom titlebar for the sleek look
    titleBarStyle: 'hidden',
    show: false,     // Show when ready (prevents flash)
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));


  // Open DevTools on error for debugging
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[VaultGraph4D] Renderer crashed:', details);
  });

  mainWindow.once('ready-to-show', () => {
    if (state.isMaximized) {
      mainWindow.maximize();
    }
    mainWindow.show();
  });

  // Save window state on move/resize
  let saveTimeout;
  mainWindow.on('resize', () => { clearTimeout(saveTimeout); saveTimeout = setTimeout(() => saveWindowState(mainWindow), 500); });
  mainWindow.on('move', () => { clearTimeout(saveTimeout); saveTimeout = setTimeout(() => saveWindowState(mainWindow), 500); });

  mainWindow.on('close', (e) => {
    saveWindowState(mainWindow);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function getIcon() {
  const icoPath = path.join(__dirname, 'assets', 'icon.ico');
  if (fs.existsSync(icoPath)) return nativeImage.createFromPath(icoPath);
  const pngPath = path.join(__dirname, 'assets', 'icon.png');
  if (fs.existsSync(pngPath)) return nativeImage.createFromPath(pngPath);
  // Generate a minimal icon programmatically
  return nativeImage.createEmpty();
}

// ─── Tray ────────────────────────────────────────────────────────────
function createTray() {
  const icon = getIcon();
  tray = new Tray(icon.isEmpty() ? nativeImage.createFromBuffer(createTrayIconBuffer()) : icon);
  const contextMenu = Menu.buildFromTemplate([
    { label: '⚡ VaultGraph4D', type: 'normal', enabled: false },
    { type: 'separator' },
    { label: 'Show', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } else createWindow(); } },
    { label: 'Quit', click: () => { app.quit(); } }
  ]);
  tray.setToolTip('VaultGraph4D');
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } else createWindow(); });
}

function createTrayIconBuffer() {
  // Create a tiny 16x16 PNG with a teal dot
  const { createCanvas } = require('canvas');
  if (createCanvas) {
    const c = createCanvas(16, 16);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#64ffda';
    ctx.beginPath();
    ctx.arc(8, 8, 6, 0, Math.PI * 2);
    ctx.fill();
    return c.toBuffer('image/png');
  }
  // Fallback: 1x1 pixel
  return Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
}

// ─── Menu ────────────────────────────────────────────────────────────
function createMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Add Vault...', accelerator: 'CmdOrCtrl+O', click: () => { mainWindow.webContents.send('add-vault-prompt'); } },
        { type: 'separator' },
        { label: 'Refresh Graph', accelerator: 'CmdOrCtrl+R', click: () => { mainWindow.webContents.send('refresh-graph'); } },
        { type: 'separator' },
        { label: 'Export PNG', accelerator: 'CmdOrCtrl+Shift+E', click: () => { mainWindow.webContents.send('export-png'); } },
        { label: 'Export JSON', accelerator: 'CmdOrCtrl+Shift+J', click: () => { mainWindow.webContents.send('export-json'); } },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Full Screen', accelerator: 'F11', click: () => { mainWindow.setFullScreen(!mainWindow.isFullScreen()); } },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => { mainWindow.webContents.send('zoom-in'); } },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => { mainWindow.webContents.send('zoom-out'); } },
        { type: 'separator' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Keyboard Shortcuts', accelerator: 'CmdOrCtrl+/', click: () => { mainWindow.webContents.send('show-shortcuts'); } },
        { type: 'separator' },
        { label: 'About VaultGraph4D', click: () => { dialog.showMessageBox(mainWindow, { type: 'info', title: 'About', message: 'VaultGraph4D v2.0', detail: '3D Visual Knowledge Graph for Obsidian Vaults\nBuilt with Electron + Three.js' }); } }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ─── App Lifecycle ───────────────────────────────────────────────────
app.whenReady().then(() => {
  loadVaults();
  createWindow();
  createMenu();
  createTray();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // Keep running in tray on Windows
  // App stays alive via tray — user must explicitly Quit from tray
});
