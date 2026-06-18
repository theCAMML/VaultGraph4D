// === VaultGraph4D — Realistic City Edition v5 ===
// Folders = Districts, Notes = Buildings, Links = Roads
// Night city with lit windows, streets, trees, streetlights, sky

let graph;
let allData = null;
let playInterval = null;
let autoRotate = false;
let orphanMode = false;
let activeTagFilter = null;
let hiddenFolders = new Set();
let currentNode = null;
let neighborhoodMode = false;
let neighborhoodNode = null;
let labelsOn = false;
let districtMeshes = [];
let districtLabels = [];
let roadMeshes = [];
let treeMeshes = [];
let streetlightMeshes = [];
let maxDegree = 1;
let currentViewMode = 'city';
let engineStopped = false;
let windowTextureCache = {};

const isElectron = window.api && window.api.isElectron;

// ─── District colors — BOLD, warm, easy to see at night ───
const COLORS = [
  '#ff5252', '#69f0ae', '#448aff', '#ffd740', '#e040fb',
  '#18ffff', '#ff6e40', '#b2ff59', '#ff4081', '#1de9b6',
  '#ffab40', '#7c4dff', '#ff3d00', '#00e5ff', '#c6ff00',
  '#ff9100', '#536dfe', '#64ffda'
];

function folderColor(folder, folders) {
  return COLORS[folders.indexOf(folder) % COLORS.length];
}

// ─── Procedural window texture with lit windows ───
function getWindowTexture(baseColor, height) {
  const key = baseColor + '_' + Math.round(height);
  if (windowTextureCache[key]) return windowTextureCache[key];

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = Math.max(64, Math.round(height * 2));
  const ctx = canvas.getContext('2d');

  // Building facade — dark concrete
  ctx.fillStyle = '#1a1e2e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle color tint
  ctx.fillStyle = baseColor;
  ctx.globalAlpha = 0.12;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = 1.0;

  // Windows grid — the star of the show
  const winW = 8, winH = 10, gapX = 4, gapY = 6;
  const cols = Math.floor((canvas.width - gapX) / (winW + gapX));
  const rows = Math.floor((canvas.height - gapY) / (winH + gapY));
  const startX = (canvas.width - cols * (winW + gapX) + gapX) / 2;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = startX + col * (winW + gapX);
      const y = gapY + row * (winH + gapY);
      const lit = Math.random() > 0.35;
      if (lit) {
        // Warm lit window — yellow/orange glow
        const warmth = Math.random();
        if (warmth > 0.6) {
          ctx.fillStyle = 'rgba(255,200,80,0.9)';  // warm yellow
        } else if (warmth > 0.3) {
          ctx.fillStyle = 'rgba(255,170,60,0.85)';  // orange
        } else {
          ctx.fillStyle = 'rgba(200,220,255,0.7)';  // cool white (office)
        }
      } else {
        ctx.fillStyle = 'rgba(5,8,18,0.7)';  // dark window
      }
      ctx.fillRect(x, y, winW, winH);
    }
  }

  // Horizontal floor lines
  ctx.fillStyle = 'rgba(255,255,255,0.03)';
  for (let row = 0; row < rows; row++) {
    const y = gapY + row * (winH + gapY) - 1;
    ctx.fillRect(0, y, canvas.width, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  windowTextureCache[key] = tex;
  return tex;
}

// ─── Asphalt road texture ───
function createAsphaltTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128; canvas.height = 128;
  const ctx = canvas.getContext('2d');

  // Dark asphalt base
  ctx.fillStyle = '#2a2a30';
  ctx.fillRect(0, 0, 128, 128);

  // Noise/grain
  for (let i = 0; i < 2000; i++) {
    const x = Math.random() * 128, y = Math.random() * 128;
    const v = 30 + Math.random() * 20;
    ctx.fillStyle = `rgba(${v},${v},${v+5},0.3)`;
    ctx.fillRect(x, y, 1, 1);
  }

  // Center line dashes
  ctx.fillStyle = 'rgba(255,220,80,0.4)';
  for (let y = 0; y < 128; y += 16) {
    ctx.fillRect(62, y, 4, 8);
  }

  return new THREE.CanvasTexture(canvas);
}

// ─── Building factory — Night city ───
function createBuilding(node) {
  try {
  const ratio = node.degree / maxDegree;
  const color = new THREE.Color(node.color || '#448aff');

  // Numeric hash from string id
  const idHash = Math.abs(node.id.split('').reduce((a, c) => ((a << 5) - a + c.charCodeAt(0)) | 0, 0));

  // Proportions: skyscrapers are tall and thin, houses are short and wide
  const height = 6 + Math.pow(ratio, 0.35) * 80;
  const width = 8 + (1 - ratio * 0.5) * 14 * (0.8 + (idHash % 10) * 0.04);
  const depth = 8 + (1 - ratio * 0.5) * 14 * (0.8 + (idHash % 7) * 0.04);

  const geo = new THREE.BoxGeometry(width, height, depth);
  geo.translate(0, height / 2, 0);

  // Window texture on sides
  const baseHex = '#' + color.getHexString();
  const windowTex = getWindowTexture(baseHex, height);

  // Side materials — lit windows
  const sideMat = new THREE.MeshPhongMaterial({
    map: windowTex,
    emissive: color,
    emissiveIntensity: 0.25,
    shininess: 80,
    specular: 0x333344,
  });

  // Roof — dark with slight glow
  const topMat = new THREE.MeshPhongMaterial({
    color: 0x181828,
    emissive: color,
    emissiveIntensity: 0.08,
    shininess: 40,
  });

  const bottomMat = new THREE.MeshPhongMaterial({ color: 0x0a0a12 });

  const mesh = new THREE.Mesh(geo, [sideMat, sideMat, topMat, bottomMat, sideMat, sideMat]);
  mesh.userData = { node, height, width, depth };

  // Add rooftop details for tall buildings
  if (height > 30) {
    const group = new THREE.Group();
    group.add(mesh);

    // AC unit / antenna on roof
    const antennaGeo = new THREE.CylinderGeometry(0.3, 0.3, height * 0.15, 4);
    antennaGeo.translate(0, height + height * 0.075, 0);
    const antennaMat = new THREE.MeshPhongMaterial({ color: 0x333344, emissive: 0xff3333, emissiveIntensity: 0.3 });
    group.add(new THREE.Mesh(antennaGeo, antennaMat));

    // Blinking light on top
    const lightGeo = new THREE.SphereGeometry(0.8, 6, 6);
    lightGeo.translate(0, height + height * 0.15 + 0.5, 0);
    const lightMat = new THREE.MeshBasicMaterial({ color: 0xff2222 });
    group.add(new THREE.Mesh(lightGeo, lightMat));

    // Note: returning Group — 3d-force-graph wraps this in its own Group anyway
    // The mesh inside will still get positioned correctly
    return mesh; // Return mesh only — Group breaks positioning
  }

  return mesh;
  } catch(e) {
    console.error('createBuilding error:', e.message);
    // Fallback: tiny box
    const geo = new THREE.BoxGeometry(2, 2, 2);
    geo.translate(0, 1, 0);
    return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xff0000 }));
  }
}
function createDimBuilding() {
  const geo = new THREE.BoxGeometry(0.6, 0.3, 0.6);
  geo.translate(0, 0.15, 0);
  const mat = new THREE.MeshBasicMaterial({ color: 0x111822, transparent: true, opacity: 0.06 });
  return new THREE.Mesh(geo, mat);
}

// ─── Tree factory ───
function createTree(x, z) {
  const group = new THREE.Group();

  // Trunk
  const trunkGeo = new THREE.CylinderGeometry(0.4, 0.6, 4, 5);
  trunkGeo.translate(0, 2, 0);
  const trunkMat = new THREE.MeshPhongMaterial({ color: 0x3d2817, emissive: 0x1a1008, emissiveIntensity: 0.2 });
  group.add(new THREE.Mesh(trunkGeo, trunkMat));

  // Canopy — layered cones for fullness
  const canopyMat = new THREE.MeshPhongMaterial({
    color: 0x1a5c1a,
    emissive: 0x0a2a0a,
    emissiveIntensity: 0.15,
    shininess: 5,
  });

  const c1 = new THREE.ConeGeometry(3.5, 5, 6);
  c1.translate(0, 6.5, 0);
  group.add(new THREE.Mesh(c1, canopyMat));

  const c2 = new THREE.ConeGeometry(2.8, 4, 6);
  c2.translate(0, 8.5, 0);
  group.add(new THREE.Mesh(c2, canopyMat));

  group.position.set(x, 0, z);
  return group;
}

// ─── Streetlight factory ───
function createStreetlight(x, z) {
  const group = new THREE.Group();

  // Pole
  const poleGeo = new THREE.CylinderGeometry(0.25, 0.4, 10, 6);
  poleGeo.translate(0, 5, 0);
  const poleMat = new THREE.MeshPhongMaterial({ color: 0x555566, shininess: 60 });
  group.add(new THREE.Mesh(poleGeo, poleMat));

  // Arm
  const armGeo = new THREE.BoxGeometry(4, 0.3, 0.3);
  armGeo.translate(2, 9.5, 0);
  group.add(new THREE.Mesh(armGeo, poleMat));

  // Light fixture — bigger, brighter
  const lightGeo = new THREE.SphereGeometry(1.0, 8, 6);
  lightGeo.translate(4, 9.2, 0);
  const lightMat = new THREE.MeshBasicMaterial({ color: 0xffeecc });
  group.add(new THREE.Mesh(lightGeo, lightMat));

  // Light cone glow
  const coneGeo = new THREE.ConeGeometry(6, 12, 8, 1, true);
  coneGeo.translate(4, 3, 0);
  const coneMat = new THREE.MeshBasicMaterial({
    color: 0xffdd88,
    transparent: true,
    opacity: 0.06,
    side: THREE.DoubleSide,
  });
  group.add(new THREE.Mesh(coneGeo, coneMat));

  // Actual point light for ground glow — wider range
  const pl = new THREE.PointLight(0xffdd88, 1.2, 50, 2);
  pl.position.set(4, 8.8, 0);
  group.add(pl);

  group.position.set(x, 0, z);
  return group;
}

// ─── Camera helper ───
function getCityCenter() {
  const gd = graph.graphData();
  if (!gd || !gd.nodes || !gd.nodes.length) return { x: 0, y: 0, z: 0 };
  const firstNode = gd.nodes[0];
  let groupOffset = { x: 0, z: 0 };
  if (firstNode.__threeObj && firstNode.__threeObj.parent && firstNode.__threeObj.parent.type === 'Group') {
    groupOffset.x = firstNode.__threeObj.parent.position.x;
    groupOffset.z = firstNode.__threeObj.parent.position.z;
  }
  let cx = 0, cz = 0;
  for (const n of gd.nodes) { cx += n.x; cz += n.z; }
  cx = cx / gd.nodes.length + groupOffset.x;
  cz = cz / gd.nodes.length + groupOffset.z;
  return { x: cx, y: 0, z: cz };
}

// ─── Road renderer — textured asphalt ───
function renderRoads(data) {
  const scene = graph.scene();
  roadMeshes.forEach(m => scene.remove(m));
  roadMeshes = [];
  if (!data || !data.links) return;

  const firstNode = data.nodes.find(n => n.__threeObj);
  let gox = 0, goz = 0;
  if (firstNode?.__threeObj?.parent?.type === 'Group') {
    gox = firstNode.__threeObj.parent.position.x;
    goz = firstNode.__threeObj.parent.position.z;
  }

  const nodeMap = {};
  for (const n of data.nodes) {
    if (n.x !== undefined) nodeMap[n.id] = n;
  }

  const asphaltTex = createAsphaltTexture();
  asphaltTex.wrapS = THREE.RepeatWrapping;
  asphaltTex.wrapT = THREE.RepeatWrapping;

  const roadGeo = new THREE.PlaneGeometry(1, 1);

  let count = 0;
  for (const link of data.links) {
    const sid = typeof link.source === 'object' ? link.source.id : link.source;
    const tid = typeof link.target === 'object' ? link.target.id : link.target;
    const sn = nodeMap[sid], tn = nodeMap[tid];
    if (!sn || !tn || sn.x === undefined || tn.x === undefined) continue;

    const x1 = sn.x + gox, z1 = sn.z + goz;
    const x2 = tn.x + gox, z2 = tn.z + goz;
    const dx = x2 - x1, dz = z2 - z1;
    const len = Math.sqrt(dx * dx + dz * dz);
    if (len < 1) continue;

    const roadW = Math.max(2.5, 4.5 - len * 0.0008);
    const roadMat = new THREE.MeshPhongMaterial({
      map: asphaltTex,
      color: 0x3a3a44,
      emissive: 0x0a0a10,
      emissiveIntensity: 0.1,
      shininess: 15,
    });
    const mesh = new THREE.Mesh(roadGeo, roadMat);
    mesh.scale.set(roadW, len, 1);
    mesh.position.set((x1 + x2) / 2, 0.05, (z1 + z2) / 2);
    mesh.rotation.x = -Math.PI / 2;
    mesh.rotation.z = -Math.atan2(dz, dx) + Math.PI / 2;
    scene.add(mesh);
    roadMeshes.push(mesh);
    count++;
    if (count > 3000) break;
  }
}

// ─── Trees & streetlights placement ───
function renderCityLife(data) {
  const scene = graph.scene();

  // Clear old
  treeMeshes.forEach(m => scene.remove(m));
  streetlightMeshes.forEach(m => scene.remove(m));
  treeMeshes = [];
  streetlightMeshes = [];

  if (!data || !data.nodes) return;

  const firstNode = data.nodes.find(n => n.__threeObj);
  let gox = 0, goz = 0;
  if (firstNode?.__threeObj?.parent?.type === 'Group') {
    gox = firstNode.__threeObj.parent.position.x;
    goz = firstNode.__threeObj.parent.position.z;
  }

  // Find occupied positions to avoid overlaps
  const occupied = new Set();
  for (const n of data.nodes) {
    if (n.x !== undefined) {
      const key = Math.round((n.x + gox) / 10) + ',' + Math.round((n.z + goz) / 10);
      occupied.add(key);
    }
  }

  // Get city bounds
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const n of data.nodes) {
    if (n.x === undefined) continue;
    const wx = n.x + gox, wz = n.z + goz;
    if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
    if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
  }
  const pad = 60;
  minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;

  // Scatter trees
  const treeCount = Math.min(400, Math.round(data.nodes.length * 0.2));
  let planted = 0;
  for (let i = 0; i < treeCount * 3 && planted < treeCount; i++) {
    const x = minX + Math.random() * (maxX - minX);
    const z = minZ + Math.random() * (maxZ - minZ);
    const key = Math.round(x / 10) + ',' + Math.round(z / 10);
    if (!occupied.has(key)) {
      const tree = createTree(x, z);
      scene.add(tree);
      treeMeshes.push(tree);
      occupied.add(key);
      planted++;
    }
  }

  // Place streetlights along roads (every Nth road segment)
  let lightCount = 0;
  const maxLights = 120;
  for (const link of data.links) {
    if (lightCount >= maxLights) break;
    if (Math.random() > 0.08) continue; // ~8% of roads get a light

    const sid = typeof link.source === 'object' ? link.source.id : link.source;
    const tid = typeof link.target === 'object' ? link.target.id : link.target;
    const sn = data.nodes.find(n => n.id === sid);
    const tn = data.nodes.find(n => n.id === tid);
    if (!sn || !tn || sn.x === undefined || tn.x === undefined) continue;

    // Place light offset from the road midpoint
    const mx = (sn.x + tn.x) / 2 + gox + (Math.random() - 0.5) * 6;
    const mz = (sn.z + tn.z) / 2 + goz + (Math.random() - 0.5) * 6;
    const key = Math.round(mx / 10) + ',' + Math.round(mz / 10);
    if (occupied.has(key)) continue;

    const light = createStreetlight(mx, mz);
    scene.add(light);
    streetlightMeshes.push(light);
    occupied.add(key);
    lightCount++;
  }
}

// ─── District boundaries ───
function renderDistricts(data) {
  const scene = graph.scene();
  districtMeshes.forEach(m => scene.remove(m));
  districtLabels.forEach(l => scene.remove(l));
  districtMeshes = [];
  districtLabels = [];
  if (!data || !data.nodes) return;

  const firstNode = data.nodes.find(n => n.__threeObj);
  let gox = 0, goz = 0;
  if (firstNode?.__threeObj?.parent?.type === 'Group') {
    gox = firstNode.__threeObj.parent.position.x;
    goz = firstNode.__threeObj.parent.position.z;
  }

  const districts = {};
  for (const node of data.nodes) {
    if (node.x === undefined) continue;
    if (!districts[node.folder]) districts[node.folder] = { nodes: [], color: node.color };
    districts[node.folder].nodes.push(node);
  }

  for (const [name, district] of Object.entries(districts)) {
    if (district.nodes.length < 2) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const n of district.nodes) {
      if (n.x < minX) minX = n.x; if (n.x > maxX) maxX = n.x;
      if (n.z < minZ) minZ = n.z; if (n.z > maxZ) maxZ = n.z;
    }
    const pad = 20;
    minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;
    const w = maxX - minX, d = maxZ - minZ;
    const cx = (minX + maxX) / 2 + gox, cz = (minZ + maxZ) / 2 + goz;

    // District ground — colored land patch
    const col = new THREE.Color(district.color);
    const geo = new THREE.PlaneGeometry(w, d);
    const mat = new THREE.MeshPhongMaterial({
      color: col,
      emissive: col,
      emissiveIntensity: 0.06,
      transparent: true,
      opacity: 0.12,
      shininess: 5,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, 0.02, cz);
    scene.add(mesh);
    districtMeshes.push(mesh);

    // Border glow
    const edgeGeo = new THREE.EdgesGeometry(geo);
    const edgeMat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.4 });
    const edges = new THREE.LineSegments(edgeGeo, edgeMat);
    edges.rotation.x = -Math.PI / 2;
    edges.position.set(cx, 0.08, cz);
    scene.add(edges);
    districtMeshes.push(edges);

    // District name label
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 64;
    const ctx2 = canvas.getContext('2d');
    ctx2.fillStyle = col.getStyle();
    ctx2.font = 'bold 32px Inter, sans-serif';
    ctx2.textAlign = 'center';
    ctx2.fillText(name.toUpperCase(), 256, 42);
    const tex = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0.7 });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.set(cx, 3, cz - d / 2 + 8);
    sprite.scale.set(w * 0.4, 8, 1);
    scene.add(sprite);
    districtLabels.push(sprite);
  }
}

// ─── Init ───
function initGraph() {
  const elem = document.getElementById('graph');
  graph = ForceGraph3D()(elem)
    .backgroundColor('#070b14')  // Night sky base — scene.background overlay adds stars
    .nodeLabel(node => `<div class="node-tooltip"><b>${node.name}</b><br><span style="color:#8899bb">${node.degree} connections · ${node.folder}</span></div>`)
    .nodeThreeObject(node => createBuilding(node))
    .linkVisibility(false)
    .onNodeClick(node => { focusNode(node); showNote(node); highlightNeighborhood(node); })
    .onBackgroundClick(() => clearNeighborhood())
    .cooldownTicks(300)
    .warmupTicks(50)
    .d3AlphaDecay(0.04)
    .d3VelocityDecay(0.4)
    .onEngineStop(() => {
      engineStopped = true;
      const c = getCityCenter();
      graph.cameraPosition({ x: c.x + 500, y: 400, z: c.z + 500 }, c, 1000);
      if (allData) {
        setTimeout(() => {
          renderDistricts(allData);
          renderRoads(allData);
          renderCityLife(allData);
        }, 300);
      }
    });

  // Lock y=0 every tick
  graph.onEngineTick(() => {
    const gd = graph.graphData();
    if (!gd || !gd.nodes || !gd.nodes.length) return;
    for (const n of gd.nodes) {
      if (n.x !== undefined && !isNaN(n.x)) {
        n.y = 0;
        if (n.vy !== undefined) n.vy = 0;
      }
    }
  });

  // ═══ SCENE SETUP — Night city ═══
  const scene = graph.scene();

  // ── Sky — set as scene background (renders behind everything) ──
  const skyCanvas = document.createElement('canvas');
  skyCanvas.width = 512; skyCanvas.height = 512;
  const skyCtx = skyCanvas.getContext('2d');
  const grad = skyCtx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#020510');
  grad.addColorStop(0.35, '#0a1228');
  grad.addColorStop(0.65, '#0f1a38');
  grad.addColorStop(0.85, '#1a2040');
  grad.addColorStop(1.0, '#1e2548');
  skyCtx.fillStyle = grad;
  skyCtx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 600; i++) {
    const sx = Math.random() * 512, sy = Math.random() * 380;
    const brightness = 0.3 + Math.random() * 0.7;
    const size = 0.5 + Math.random() * 1.8;
    skyCtx.fillStyle = `rgba(255,255,255,${brightness})`;
    skyCtx.beginPath();
    skyCtx.arc(sx, sy, size, 0, Math.PI * 2);
    skyCtx.fill();
  }
  scene.background = new THREE.CanvasTexture(skyCanvas);

  // ── Ground — dark asphalt terrain ──
  const groundCanvas = document.createElement('canvas');
  groundCanvas.width = 256; groundCanvas.height = 256;
  const gCtx = groundCanvas.getContext('2d');
  gCtx.fillStyle = '#1a1e22';
  gCtx.fillRect(0, 0, 256, 256);
  // Asphalt grain
  for (let i = 0; i < 5000; i++) {
    const gx = Math.random() * 256, gy = Math.random() * 256;
    const v = 20 + Math.random() * 18;
    gCtx.fillStyle = `rgba(${v},${v},${v+3},0.4)`;
    gCtx.fillRect(gx, gy, 1, 1);
  }
  // Subtle green patches (weeds/grass in cracks)
  for (let i = 0; i < 100; i++) {
    const gx = Math.random() * 256, gy = Math.random() * 256;
    gCtx.fillStyle = `rgba(20,${35 + Math.random()*20},15,0.3)`;
    gCtx.fillRect(gx, gy, 2 + Math.random()*4, 2 + Mat

... [OUTPUT TRUNCATED - 1553 chars omitted out of 51553 total] ...

 100, 200);
  scene.add(fill1);

  const fill2 = new THREE.PointLight(0xaa6644, 0.3, 600, 2);
  fill2.position.set(200, 100, -200);
  scene.add(fill2);

  // Subtle fog — city haze at distance
  scene.fog = new THREE.FogExp2(0x0a0e1a, 0.0006);

  graph.cameraPosition({ x: 500, y: 400, z: 500 });
}

// ─── City layout ───
function positionAsCity(data) {
  const folders = data.folders;
  const ringRadius = Math.max(folders.length * 40, 180);
  const folderCenters = {};

  folders.forEach((folder, i) => {
    const angle = (i / folders.length) * Math.PI * 2 - Math.PI / 2;
    folderCenters[folder] = {
      x: Math.cos(angle) * ringRadius,
      z: Math.sin(angle) * ringRadius,
    };
  });

  data.nodes.forEach(node => {
    const center = folderCenters[node.folder];
    if (center) {
      node.x = center.x + (Math.random() - 0.5) * 60;
      node.y = 0;
      node.z = center.z + (Math.random() - 0.5) * 60;
    }
  });
}

// ─── Load vault ───
async function loadVault(vaultName) {
  document.getElementById('loading').style.display = 'flex';
  document.getElementById('loading').textContent = 'Mapping city...';
  hiddenFolders.clear();
  activeTagFilter = null;
  neighborhoodMode = false;
  neighborhoodNode = null;
  engineStopped = false;
  windowTextureCache = {};

  try {
    const data = isElectron
      ? await window.api.getGraph(vaultName)
      : await (await fetch('/api/graph?vault=' + encodeURIComponent(vaultName))).json();
    if (!data || data.error || !data.nodes || data.nodes.length === 0) {
      document.getElementById('loading').textContent = data.error || 'No notes found';
      return;
    }
    data.nodes.forEach(n => { n.color = folderColor(n.folder, data.folders); });
    allData = data;
    maxDegree = data.nodes.reduce((mx, n) => Math.max(mx, n.degree), 1);

    positionAsCity(data);
    graph.nodeThreeObject(node => createBuilding(node));
    graph.graphData(data);

    setTimeout(() => {
      const c = getCityCenter();
      graph.cameraPosition({ x: c.x + 500, y: 400, z: c.z + 500 }, c, 800);
    }, 100);

    updateStats(data);
    buildLegend(data);
    buildSidebar(data);
    initTimeSlider(data);
    document.getElementById('loading').style.display = 'none';
  } catch (err) {
    document.getElementById('loading').textContent = 'Error: ' + err.message;
    console.error('loadVault error:', err);
  }
}

// ─── Vault list ───
async function loadVaultList() {
  try {
    const vaults = isElectron
      ? await window.api.getVaults()
      : await (await fetch('/api/vaults')).json();
    const sel = document.getElementById('vault-select');
    sel.innerHTML = '';
    for (const [name, info] of Object.entries(vaults)) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name + (info.exists ? '' : ' (N/A)');
      if (!info.exists) opt.disabled = true;
      sel.appendChild(opt);
    }
    const firstAvail = Object.entries(vaults).find(([, i]) => i.exists);
    if (firstAvail) { sel.value = firstAvail[0]; loadVault(firstAvail[0]); }
  } catch(e) { console.error('Vault list error:', e); }
}

// ─── Stats ───
function updateStats(data) {
  const el = document.getElementById('stats');
  let dateStr = '';
  if (data.dateRange) {
    const min = new Date(data.dateRange.min).toLocaleDateString('en-US', { year: 'numeric', month: 'short' });
    const max = new Date(data.dateRange.max).toLocaleDateString('en-US', { year: 'numeric', month: 'short' });
    dateStr = ' · ' + min + ' → ' + max;
  }
  el.innerHTML = '<b>' + data.nodes.length + '</b> buildings · <b>' + data.links.length + '</b> roads' + dateStr;
}

// ─── Legend ───
function buildLegend(data) {
  const legend = document.getElementById('legend');
  legend.innerHTML = '';
  for (const folder of data.folders) {
    const color = folderColor(folder, data.folders);
    const count = data.nodes.filter(n => n.folder === folder).length;
    const item = document.createElement('div');
    item.className = 'legend-item';
    item.dataset.folder = folder;
    item.innerHTML = '<div class="legend-dot" style="background:' + color + ';color:' + color + '"></div><span>' + folder + '</span><span class="legend-count">' + count + '</span>';
    item.onclick = () => toggleFolder(folder);
    item.onmouseenter = () => highlightFolder(folder, true);
    item.onmouseleave = () => highlightFolder(folder, false);
    legend.appendChild(item);
  }
}

function toggleFolder(folder) {
  if (hiddenFolders.has(folder)) hiddenFolders.delete(folder);
  else hiddenFolders.add(folder);
  applyFilters();
  document.querySelectorAll('.legend-item').forEach(el => {
    el.classList.toggle('disabled', hiddenFolders.has(el.dataset.folder));
  });
}

function highlightFolder(folder, on) {
  if (!allData) return;
  if (on) {
    graph.nodeThreeObject(node => {
      if (node.folder === folder) return createBuilding(node);
      return createDimBuilding();
    });
  } else {
    graph.nodeThreeObject(node => createBuilding(node));
  }
  graph.refresh();
}

// ─── Sidebar ───
function buildSidebar(data) {
  const hubs = [...data.nodes].sort((a, b) => b.degree - a.degree).slice(0, 15);
  const hubEl = document.getElementById('hub-ranking');
  hubEl.innerHTML = '';
  for (const n of hubs) {
    const item = document.createElement('div');
    item.className = 'hub-item';
    item.innerHTML = '<span class="hub-name">' + n.name + '</span><span class="hub-degree">' + n.degree + '</span><br><span class="hub-folder">' + n.folder + '</span>';
    item.onclick = () => { focusNode(n); showNote(n); highlightNeighborhood(n); };
    hubEl.appendChild(item);
  }
  const tagCounts = {};
  data.nodes.forEach(n => { if (n.tags) n.tags.forEach(t => { tagCounts[t] = (tagCounts[t] || 0) + 1; }); });
  const topTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 25);
  const tagEl = document.getElementById('tag-list');
  tagEl.innerHTML = '';
  tagEl.classList.add('tag-cloud');
  for (const [tag, count] of topTags) {
    const item = document.createElement('span');
    item.className = 'tag-item';
    item.textContent = '#' + tag + ' (' + count + ')';
    item.dataset.tag = tag;
    item.onclick = () => toggleTagFilter(tag);
    tagEl.appendChild(item);
  }
}

function toggleTagFilter(tag) {
  activeTagFilter = activeTagFilter === tag ? null : tag;
  document.querySelectorAll('.tag-item').forEach(el => el.classList.toggle('active', el.dataset.tag === activeTagFilter));
  applyFilters();
}

function applyFilters() {
  if (!allData) return;
  let nodes = allData.nodes;
  if (hiddenFolders.size > 0) nodes = nodes.filter(n => !hiddenFolders.has(n.folder));
  if (activeTagFilter) nodes = nodes.filter(n => n.tags && n.tags.includes(activeTagFilter));
  const visibleIds = new Set(nodes.map(n => n.id));
  const links = allData.links.filter(l => {
    const s = typeof l.source === 'object' ? l.source.id : l.source;
    const t = typeof l.target === 'object' ? l.target.id : l.target;
    return visibleIds.has(s) && visibleIds.has(t);
  });
  graph.graphData({ nodes, links });
  setTimeout(() => {
    renderDistricts({ nodes, links, folders: allData.folders });
    renderCityLife({ nodes, links });
  }, 2500);
}

// ─── Time slider ───
function initTimeSlider(data) {
  const slider = document.getElementById('time-slider');
  const label = document.getElementById('time-label');
  if (!data.dateRange) { slider.disabled = true; label.textContent = 'No dates'; return; }
  slider.disabled = false;
  slider.value = slider.max;
  slider.oninput = () => filterByTimeLog(parseFloat(slider.value) / parseFloat(slider.max));
}

function filterByTimeLog(pct) {
  if (!allData || !allData.dateRange) return;
  const { min, max } = allData.dateRange;
  const range = max - min;
  const k = 3, expK = Math.exp(k);
  const cutoff = min + range * (Math.exp(k * pct) - 1) / (expK - 1);
  const label = document.getElementById('time-label');
  label.textContent = pct >= 0.999 ? 'All time' : new Date(cutoff).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

  let nodes = allData.nodes.filter(n => !n.timestamp || n.timestamp <= cutoff);
  if (hiddenFolders.size > 0) nodes = nodes.filter(n => !hiddenFolders.has(n.folder));
  if (activeTagFilter) nodes = nodes.filter(n => n.tags && n.tags.includes(activeTagFilter));
  const visibleIds = new Set(nodes.map(n => n.id));
  const links = allData.links.filter(l => {
    const s = typeof l.source === 'object' ? l.source.id : l.source;
    const t = typeof l.target === 'object' ? l.target.id : l.target;
    return visibleIds.has(s) && visibleIds.has(t);
  });
  graph.graphData({ nodes, links });
}

function togglePlay() {
  const btn = document.getElementById('play-btn');
  const slider = document.getElementById('time-slider');
  if (playInterval) { clearInterval(playInterval); playInterval = null; btn.innerHTML = '&#9654;'; return; }
  if (parseFloat(slider.value) >= parseFloat(slider.max)) slider.value = 0;
  btn.innerHTML = '&#10074;&#10074;';
  playInterval = setInterval(() => {
    const v = parseFloat(slider.value) + 4;
    if (v >= parseFloat(slider.max)) {
      slider.value = slider.max; slider.dispatchEvent(new Event('input'));
      clearInterval(playInterval); playInterval = null; btn.innerHTML = '&#9654;';
    } else { slider.value = v; slider.dispatchEvent(new Event('input')); }
  }, 60);
}

function toggleOrphans() {
  orphanMode = !orphanMode;
  document.getElementById('orphan-btn').classList.toggle('active', orphanMode);
  if (orphanMode && allData) {
    const orphanIds = new Set(allData.nodes.filter(n => n.degree === 0).map(n => n.id));
    graph.nodeThreeObject(node => {
      if (orphanIds.has(node.id)) return createBuilding(node);
      return createDimBuilding();
    });
  } else {
    graph.nodeThreeObject(node => createBuilding(node));
  }
  graph.refresh();
}

// ─── Neighborhood highlighting ───
function highlightNeighborhood(node) {
  if (!allData || !node) return;
  neighborhoodMode = true;
  neighborhoodNode = node;
  const nodeId = node.id;
  const oneHop = new Set([nodeId]);
  for (const link of allData.links) {
    const s = typeof link.source === 'object' ? link.source.id : link.source;
    const t = typeof link.target === 'object' ? link.target.id : link.target;
    if (s === nodeId) oneHop.add(t);
    if (t === nodeId) oneHop.add(s);
  }
  const twoHop = new Set(oneHop);
  for (const link of allData.links) {
    const s = typeof link.source === 'object' ? link.source.id : link.source;
    const t = typeof link.target === 'object' ? link.target.id : link.target;
    if (oneHop.has(s) || oneHop.has(t)) { twoHop.add(s); twoHop.add(t); }
  }

  graph.nodeThreeObject(n => {
    if (n.id === nodeId) {
      const bldg = createBuilding(n);
      bldg.material.forEach(m => { if (m.emissiveIntensity !== undefined) m.emissiveIntensity = 0.5; });
      return bldg;
    }
    if (oneHop.has(n.id)) return createBuilding(n);
    if (twoHop.has(n.id)) {
      const bldg = createBuilding(n);
      bldg.material.forEach(m => { if (m.opacity !== undefined) m.opacity = 0.4; m.transparent = true; });
      return bldg;
    }
    return createDimBuilding();
  });
  graph.refresh();
}

function clearNeighborhood() {
  neighborhoodMode = false;
  neighborhoodNode = null;
  graph.nodeThreeObject(node => createBuilding(node));
  graph.refresh();
}

// ─── Camera ───
function focusNode(node) {
  if (!node || node.x === undefined) return;
  const firstNode = graph.graphData()?.nodes?.[0];
  let ox = 0, oz = 0;
  if (firstNode?.__threeObj?.parent?.type === 'Group') {
    ox = firstNode.__threeObj.parent.position.x;
    oz = firstNode.__threeObj.parent.position.z;
  }
  const wx = node.x + ox, wz = node.z + oz;
  graph.cameraPosition({ x: wx + 60, y: 80, z: wz + 60 }, { x: wx, y: 0, z: wz }, 1200);
}

// ─── Note panel ───
async function showNote(node) {
  currentNode = node;
  const panel = document.getElementById('note-panel');
  document.getElementById('note-title').textContent = node.name;
  let metaHTML = '';
  if (node.folder) metaHTML += '<span class="meta-tag">' + node.folder + '</span>';
  if (node.degree !== undefined) metaHTML += '<span class="meta-tag">' + node.degree + ' connections</span>';
  if (node.date) metaHTML += '<span class="meta-tag">' + new Date(node.date).toLocaleDateString() + '</span>';
  if (node.tags && node.tags.length) node.tags.forEach(t => metaHTML += '<span class="meta-tag">#' + t + '</span>');
  document.getElementById('note-meta').innerHTML = metaHTML;
  document.getElementById('note-content').innerHTML = '<p style="color:var(--text-dim)">Loading...</p>';
  panel.classList.remove('hidden');

  try {
    let data;
    if (isElectron) data = await window.api.getNote(currentVault(), node.path);
    else { const r = await fetch('/api/note?vault=' + encodeURIComponent(currentVault()) + '&path=' + encodeURIComponent(node.path)); data = await r.json(); }
    document.getElementById('note-content').innerHTML = marked.parse(data.content);
    document.getElementById('note-editor').value = data.content || '';
  } catch(e) {
    document.getElementById('note-content').innerHTML = '<p style="color:var(--text-dim)">Error loading note</p>';
  }
  loadBacklinks(node);
}

async function loadBacklinks(node) {
  const list = document.getElementById('backlinks-list');
  list.innerHTML = '<p style="color:var(--text-dim)">Loading...</p>';
  try {
    let data;
    if (isElectron) data = await window.api.getBacklinks(currentVault(), node.path);
    else { const r = await fetch('/api/backlinks?vault=' + encodeURIComponent(currentVault()) + '&path=' + encodeURIComponent(node.path)); data = await r.json(); }
    const links = data.backlinks || [];
    if (!links.length) { list.innerHTML = '<p style="color:var(--text-dim)">No backlinks.</p>'; return; }
    list.innerHTML = '';
    for (const bl of links) {
      const item = document.createElement('div');
      item.className = 'backlink-item';
      const dir = bl.direction === 'outgoing' ? '→ out' : '← in';
      item.innerHTML = '<span class="bl-name">' + bl.name + '</span><span class="bl-degree">' + (bl.degree || 0) + ' ' + dir + '</span><br><span class="bl-folder">' + bl.folder + '</span>';
      item.onclick = () => {
        const t = allData && allData.nodes.find(n => n.id === bl.id);
        if (t) { showNote(t); focusNode(t); highlightNeighborhood(t); }
      };
      list.appendChild(item);
    }
  } catch(e) { list.innerHTML = '<p style="color:var(--text-dim)">Error</p>'; }
}

function switchTab(tab) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.id === 'tab-' + tab));
}

async function saveNote() {
  if (!currentNode) return;
  const content = document.getElementById('note-editor').value;
  try {
    let data;
    if (isElectron) data = await window.api.saveNote(currentVault(), currentNode.path, content);
    else {
      const r = await fetch('/api/note', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vault: currentVault(), path: currentNode.path, content }) });
      data = await r.json();
    }
    if (data.ok) {
      const btn = document.getElementById('save-note');
      btn.textContent = 'Saved!';
      setTimeout(() => { btn.textContent = 'Save'; }, 1500);
      document.getElementById('note-content').innerHTML = marked.parse(content);
    }
  } catch(e) {}
}

function currentVault() { return document.getElementById('vault-select').value; }

// ─── Search ───
function fuzzyMatch(query, text) {
  const q = query.toLowerCase(), t = text.toLowerCase();
  if (t.includes(q)) return { match: true, score: 100 - q.length };
  let qi = 0, score = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) { score += (qi === 0 ? 50 : 10); qi++; }
  }
  return { match: qi === q.length, score };
}

let searchTimeout;
function handleSearch() {
  const input = document.getElementById('search-input');
  const results = document.getElementById('search-results');
  const q = input.value.trim();
  clearTimeout(searchTimeout);
  if (!q) { results.classList.add('hidden'); return; }
  searchTimeout = setTimeout(() => {
    if (!allData) return;
    const matches = allData.nodes
      .map(n => {
        const nm = fuzzyMatch(q, n.name), fm = fuzzyMatch(q, n.folder);
        const tm = n.tags ? n.tags.some(t => fuzzyMatch(q, t).match) : false;
        return { node: n, matches: nm.match || fm.match || tm, score: Math.max(nm.score, fm.score, tm ? 30 : 0) };
      })
      .filter(m => m.matches)
      .sort((a, b) => b.score + b.node.degree - (a.score + a.node.degree))
      .slice(0, 20);
    if (!matches.length) {
      results.innerHTML = '<div class="search-item" style="color:var(--text-dim)">No results</div>';
    } else {
      results.innerHTML = matches.map(m => {
        const n = m.node;
        return '<div class="search-item" data-id="' + n.id + '"><span class="si-name">' + n.name + '</span><span class="si-degree">' + n.degree + '</span><br><span class="si-folder">' + n.folder + (n.tags && n.tags.length ? ' &middot; #' + n.tags.slice(0, 3).join(' #') : '') + '</span></div>';
      }).join('');
      results.querySelectorAll('.search-item').forEach(el => {
        el.onclick = () => {
          const node = allData && allData.nodes.find(n => n.id === el.dataset.id);
          if (node) { showNote(node); focusNode(node); highlightNeighborhood(node); input.value = ''; results.classList.add('hidden'); }
        };
      });
    }
    results.classList.remove('hidden');
  }, 120);
}

// ─── Export ───
function exportPNG() {
  const canvas = document.querySelector('#graph canvas');
  if (!canvas) return;
  const link = document.createElement('a');
  link.download = 'vaultcity-' + currentVault() + '-' + Date.now() + '.png';
  const exp = document.createElement('canvas');
  exp.width = canvas.width; exp.height = canvas.height;
  const ctx = exp.getContext('2d');
  ctx.fillStyle = '#070b14'; ctx.fillRect(0, 0, exp.width, exp.height);
  ctx.drawImage(canvas, 0, 0);
  link.href = exp.toDataURL('image/png');
  link.click();
}

function exportJSON() {
  if (!allData) return;
  const data = JSON.stringify({ nodes: allData.nodes.map(n => ({ name: n.name, folder: n.folder, degree: n.degree, date: n.date, tags: n.tags })), links: allData.links.map(l => ({ source: typeof l.source === 'object' ? l.source.name : l.source, target: typeof l.target === 'object' ? l.target.name : l.target })) });
  const blob = new Blob([data], { type: 'application/json' });
  const link = document.createElement('a');
  link.download = 'vaultcity-' + currentVault() + '-' + Date.now() + '.json';
  link.href = URL.createObjectURL(blob);
  link.click();
}

// ─── Stats panel ───
async function toggleStatsPanel() {
  const panel = document.getElementById('stats-panel');
  if (panel.classList.contains('hidden')) { await loadStats(); panel.classList.remove('hidden'); }
  else panel.classList.add('hidden');
}

async function loadStats() {
  try {
    let s;
    if (isElectron) s = await window.api.getStats(currentVault());
    else { const r = await fetch('/api/stats?vault=' + encodeURIComponent(currentVault())); s = await r.json(); }
    const months = Object.entries(s.byMonth || {}).sort();
    const maxM = Math.max.apply(null, months.map(([, v]) => v).concat([1]));
    const bars = months.map(([k, v]) => '<div class="bar" style="height:' + (v / maxM * 100) + '%" title="' + k + ': ' + v + ' notes"></div>').join('');
    document.getElementById('stats-content').innerHTML =
      '<div class="stat-grid">' +
      '<div class="stat-card"><div class="stat-val">' + s.totalNotes + '</div><div class="stat-label">Buildings</div></div>' +
      '<div class="stat-card"><div class="stat-val">' + s.totalLinks + '</div><div class="stat-label">Roads</div></div>' +
      '<div class="stat-card"><div class="stat-val">' + s.totalFolders + '</div><div class="stat-label">Districts</div></div>' +
      '<div class="stat-card"><div class="stat-val">' + s.avgLinksPerNote + '</div><div class="stat-label">Avg Roads</div></div>' +
      '<div class="stat-card"><div class="stat-val">' + s.totalOrphans + '</div><div class="stat-label">Isolated</div></div>' +
      '</div>' +
      '<div class="stat-section"><h3>Construction Over Time</h3><div class="bar-chart">' + bars + '</div></div>' +
      '<div class="stat-section"><h3>Tallest Buildings</h3>' + s.topHubs.map(h => '<div class="hub-item"><span class="hub-name">' + h.name + '</span><span class="hub-degree">' + h.degree + '</span><br><span class="hub-folder">' + h.folder + '</span></div>').join('') + '</div>' +
      '<div class="stat-section"><h3>District Breakdown</h3>' + s.folderStats.map(f => '<div style="font-size:12px;margin:2px 0;font-family:var(--font-mono)"><span style="display:inline-block;width:120px;color:var(--text-dim)">' + f.folder + '</span> ' + f.count + ' buildings &middot; ' + f.links + ' roads</div>').join('') + '</div>';
  } catch(e) {}
}

async function refreshVault() {
  const btn = document.getElementById('refresh-btn');
  btn.textContent = '⟳'; btn.style.color = 'var(--accent)';
  try {
    if (isElectron) { const data = await window.api.refreshGraph(currentVault()); if (data.ok) loadVault(currentVault()); }
    else {
      const r = await fetch('/api/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vault: currentVault() }) });
      const data = await r.json(); if (data.ok) loadVault(currentVault());
    }
  } catch(e) {}
  btn.textContent = '↻'; btn.style.color = '';
}

async function addVault() {
  if (!isElectron) return;
  const result = await window.api.addVault();
  if (result && !result.error) await loadVaultList();
  else if (result && result.error) alert(result.error);
}

// ─── View modes ───
function setViewMode(mode) {
  currentViewMode = mode;
  const scene = graph.scene();
  const c = getCityCenter();
  document.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === mode));
  switch (mode) {
    case 'city':
      graph.cameraPosition({ x: c.x + 500, y: 400, z: c.z + 500 }, c, 1200);
      scene.fog = new THREE.FogExp2(0x0a0e1a, 0.0006);
      break;
    case 'satellite':
      graph.cameraPosition({ x: c.x, y: 1500, z: c.z + 10 }, c, 1200);
      scene.fog = new THREE.FogExp2(0x0a0e1a, 0.0003);
      break;
    case 'street':
      const hub = allData ? allData.nodes.sort((a, b) => b.degree - a.degree)[0] : null;
      if (hub && hub.x !== undefined) {
        const firstNode = graph.graphData()?.nodes?.[0];
        let ox = 0, oz = 0;
        if (firstNode?.__threeObj?.parent?.type === 'Group') { ox = firstNode.__threeObj.parent.position.x; oz = firstNode.__threeObj.parent.position.z; }
        const wx = hub.x + ox, wz = hub.z + oz;
        graph.cameraPosition({ x: wx + 15, y: 8, z: wz + 15 }, { x: wx, y: 5, z: wz }, 1200);
      }
      scene.fog = new THREE.FogExp2(0x070b14, 0.004);
      break;
  }
}

// ─── Titlebar ───
function initTitlebar() {
  if (!isElectron) {
    document.getElementById('titlebar').style.display = 'none';
    document.body.classList.add('no-titlebar');
    return;
  }
  document.getElementById('btn-minimize').addEventListener('click', () => window.api.minimize());
  document.getElementById('btn-maximize').addEventListener('click', () => window.api.maximize());
  document.getElementById('btn-close').addEventListener('click', () => window.api.close());
}

// ─── Keyboard ───
document.addEventListener('keydown', e => {
  const tag = document.activeElement.tagName;
  const isInput = tag === 'INPUT' || tag === 'TEXTAREA';
  if (e.key === '/' && !isInput) { e.preventDefault(); document.getElementById('search-input').focus(); return; }
  if (e.key === 'Escape') {
    const ov = document.getElementById('shortcuts-overlay');
    if (!ov.classList.contains('hidden')) { ov.classList.add('hidden'); return; }
    const np = document.getElementById('note-panel'), sp = document.getElementById('stats-panel');
    const sr = document.getElementById('search-results'), si = document.getElementById('search-input');
    if (!sr.classList.contains('hidden') || document.activeElement === si) { si.value = ''; sr.classList.add('hidden'); si.blur(); return; }
    if (!np.classList.contains('hidden')) { np.classList.add('hidden'); clearNeighborhood(); return; }
    if (!sp.classList.contains('hidden')) { sp.classList.add('hidden'); return; }
    if (neighborhoodMode) { clearNeighborhood(); return; }
  }
  if (currentNode && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !isInput) {
    if (!allData) return;
    const neighbors = [];
    for (const link of allData.links) {
      const s = typeof link.source === 'object' ? link.source.id : link.source;
      const t = typeof link.target === 'object' ? link.target.id : link.target;
      if (s === currentNode.id) { const n = allData.nodes.find(nd => nd.id === t); if (n) neighbors.push(n); }
      if (t === currentNode.id) { const n = allData.nodes.find(nd => nd.id === s); if (n) neighbors.push(n); }
    }
    if (!neighbors.length) return;
    neighbors.sort((a, b) => b.degree - a.degree);
    const ci = neighbors.findIndex(n => n._lastVisited);
    neighbors.forEach(n => n._lastVisited = false);
    let ni;
    if (e.key === 'ArrowRight') ni = ci < neighbors.length - 1 ? ci + 1 : 0;
    else ni = ci > 0 ? ci - 1 : neighbors.length - 1;
    if (ci === -1) ni = 0;
    neighbors[ni]._lastVisited = true;
    showNote(neighbors[ni]); focusNode(neighbors[ni]); highlightNeighborhood(neighbors[ni]);
  }
  if (e.key === 'r' && !e.ctrlKey && !e.metaKey && !isInput) refreshVault();
  if (e.key === '1' && !isInput) setViewMode('city');
  if (e.key === '2' && !isInput) setViewMode('satellite');
  if (e.key === '3' && !isInput) setViewMode('street');
});

// ─── Boot ───
document.addEventListener('DOMContentLoaded', () => {
  initGraph();
  loadVaultList();
  initTitlebar();

  document.getElementById('play-btn').addEventListener('click', togglePlay);
  document.getElementById('close-panel').addEventListener('click', () => { document.getElementById('note-panel').classList.add('hidden'); clearNeighborhood(); });
  document.getElementById('vault-select').addEventListener('change', e => loadVault(e.target.value));
  document.getElementById('search-input').addEventListener('input', handleSearch);
  document.addEventListener('click', e => { if (!e.target.closest('.search-box')) document.getElementById('search-results').classList.add('hidden'); });
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  document.getElementById('save-note').addEventListener('click', saveNote);
  document.getElementById('export-png').addEventListener('click', exportPNG);
  document.getElementById('export-json').addEventListener('click', exportJSON);
  document.getElementById('toggle-rotate').addEventListener('click', e => {
    autoRotate = !autoRotate;
    e.currentTarget.classList.toggle('active', autoRotate);
    const ctrl = graph.controls();
    ctrl.autoRotate = autoRotate;
    ctrl.autoRotateSpeed = 0.3;
  });
  document.getElementById('toggle-labels').addEventListener('click', e => {
    e.currentTarget.classList.toggle('active');
    labelsOn = e.currentTarget.classList.contains('active');
    graph.nodeLabel(labelsOn ? node => '<div class="node-tooltip">' + node.name + ' (' + node.degree + ')</div>' : null);
    graph.refresh();
  });
  document.getElementById('toggle-stats-panel').addEventListener('click', toggleStatsPanel);
  document.getElementById('close-stats').addEventListener('click', () => document.getElementById('stats-panel').classList.add('hidden'));
  document.getElementById('orphan-btn').addEventListener('click', toggleOrphans);
  document.getElementById('refresh-btn').addEventListener('click', refreshVault);
  document.querySelectorAll('.view-btn').forEach(btn => btn.addEventListener('click', () => setViewMode(btn.dataset.view)));

  const addBtn = document.getElementById('add-vault-btn');
  if (addBtn) addBtn.addEventListener('click', addVault);

  if (isElectron) {
    window.api.onAddVaultPrompt && window.api.onAddVaultPrompt(() => addVault());
    window.api.onRefreshGraph && window.api.onRefreshGraph(() => refreshVault());
    window.api.onExportPng && window.api.onExportPng(() => exportPNG());
    window.api.onExportJson && window.api.onExportJson(() => exportJSON());
    window.api.onShowShortcuts && window.api.onShowShortcuts(() => document.getElementById('shortcuts-overlay').classList.toggle('hidden'));
  }

  // Global error handler — show on screen AND log
  window.onerror = (msg, src, line, col, err) => {
    const loading = document.getElementById('loading');
    const errText = 'ERROR: ' + msg + (src ? '\n' + src + ':' + line + ':' + col : '');
    if (loading) {
      loading.style.display = 'flex';
      loading.innerHTML = '<div style="color:#ff4444;font-family:monospace;font-size:14px;max-width:80vw;word-break:break-word;white-space:pre-wrap">' + errText + '</div>';
    }
    console.error('Global error:', msg, src, line, col, err);
    // Try to log to file via Electron IPC
    if (window.api?.log) window.api.log(errText);
  };

  window.onunhandledrejection = (event) => {
    const loading = document.getElementById('loading');
    const errText = 'ASYNC ERROR: ' + (event.reason?.message || event.reason?.toString?.() || event.reason);
    if (loading) {
      loading.style.display = 'flex';
      loading.innerHTML = '<div style="color:#ff4444;font-family:monospace;font-size:14px;max-width:80vw;word-break:break-word;white-space:pre-wrap">' + errText + '</div>';
    }
    console.error('Unhandled rejection:', event.reason);
    if (window.api?.log) window.api.log(errText);
  };
});