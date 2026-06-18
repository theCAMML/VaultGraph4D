// === VaultGraph4D — Web Server Mode ===
// Serves the 3D city visualizer in a browser
// Usage: node server.js [--port 8400]

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.argv.find(a => a === '--port' || a === '-p') ? process.argv[process.argv.indexOf(a => a === '--port' || a === '-p') + 1] : process.env.PORT) || 8400;

// ─── Markdown parsing (shared with main.js) ───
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

// ─── Vault Discovery ───
function discoverVaults() {
  const roots = [];
  // Common locations
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (home) {
    roots.push(home);
    roots.push(path.join(home, 'Documents'));
    roots.push(path.join(home, 'Desktop'));
  }
  // Windows drive roots
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('')) {
    const drive = `${letter}:\\`;
    if (fs.existsSync(drive)) roots.push(drive);
  }

  const vaults = {};
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const vaultPath = path.join(root, entry.name);
      if (fs.existsSync(path.join(vaultPath, '.obsidian'))) {
        vaults[entry.name] = vaultPath;
      }
    }
  }
  return vaults;
}

// ─── Graph Builder ───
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

// ─── Cache ───
const graphCache = {};
const CACHE_TTL_MS = 5 * 60 * 1000;
const vaults = discoverVaults();

function getCachedGraph(vaultName) {
  const cached = graphCache[vaultName];
  if (cached && (Date.now() - cached.builtAt < CACHE_TTL_MS)) return cached;
  const vaultPath = vaults[vaultName];
  if (!vaultPath || !fs.existsSync(vaultPath)) return null;
  graphCache[vaultName] = buildGraph(vaultPath);
  return graphCache[vaultName];
}

// ─── HTTP Server ───
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // API routes
  if (url.pathname === '/api/vaults') {
    const result = {};
    for (const [name, p] of Object.entries(vaults)) {
      result[name] = { path: p, exists: fs.existsSync(p) };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return;
  }

  if (url.pathname === '/api/graph') {
    const vaultName = url.searchParams.get('vault') || Object.keys(vaults)[0] || '';
    const graph = getCachedGraph(vaultName);
    if (!graph) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Vault not found: ${vaultName}` }));
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ...graph, vault: vaultName }));
    }
    return;
  }

  if (url.pathname === '/api/note') {
    const vaultName = url.searchParams.get('vault');
    const notePath = url.searchParams.get('path');
    const vaultPath = vaults[vaultName];
    if (!vaultPath || !notePath) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'vault and path required' }));
      return;
    }
    const fullPath = path.resolve(vaultPath, notePath);
    if (!fullPath.startsWith(path.resolve(vaultPath))) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid path' }));
      return;
    }
    try {
      const raw = fs.readFileSync(fullPath, 'utf-8');
      const { data, content } = parseFrontmatter(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ frontmatter: data, content, path: notePath }));
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'note not found' }));
    }
    return;
  }

  // Static file serving
  let filePath = path.join(PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
    } else {
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(data);
    }
  });
});

server.listen(PORT, () => {
  console.log(`🏙  VaultGraph4D server running at http://localhost:${PORT}`);
  const vaultNames = Object.keys(vaults);
  if (vaultNames.length) {
    console.log(`   Found ${vaultNames.length} vault(s): ${vaultNames.join(', ')}`);
  } else {
    console.log('   No Obsidian vaults found. Place vaults in your home directory or Documents folder.');
  }
});
