# 🏙 VaultGraph4D

**3D Knowledge Graph Visualizer for Obsidian Vaults**

Transform your Obsidian vault into an immersive night city — folders become
districts, notes become buildings with lit windows, and wikilinks become roads
connecting them all.

![VaultGraph4D](assets/icon.png)

## Features

- 🌃 **Night City Visualization** — Your vault as a living cityscape with lit windows, roads, trees, and streetlights
- 🏙🛰🚶 **Three View Modes** — City overview, Satellite top-down, Street level
- 🔍 **Search & Navigate** — Find any note by name, jump to its building instantly
- 📊 **City Dashboard** — Stats on your vault: hubs, orphans, tag distribution, time growth
- 🏘️ **District Colors** — Each top-level folder gets a unique color, visible on buildings and ground zones
- 🛣️ **Road Network** — Wikilinks rendered as textured asphalt roads between buildings
- 🌲 **City Life** — Procedural trees, streetlights with ground glow, rooftop antenna lights
- 🌟 **Starry Sky** — Night sky with procedural stars
- 📝 **Note Preview** — Click any building to preview, edit, or see backlinks
- 🏷️ **Tag Filtering** — Filter the city by tags
- ⏳ **Time Slider** — See how your vault grew over time
- 🖥️ **Desktop App** — Runs as a native Electron app with system tray
- 🔒 **Local Only** — No data leaves your machine. Zero telemetry.

## Quick Start

### Prerequisites

- [Node.js](https://nodejs.org/) 18+ 
- An [Obsidian](https://obsidian.md/) vault somewhere on your machine

### Install & Run

```bash
git clone https://github.com/YOUR-USERNAME/VaultGraph4D.git
cd VaultGraph4D
npm install
npm start
```

The app will automatically scan your drives and home directory for Obsidian
vaults (folders containing `.obsidian`). Select a vault from the dropdown to
visualize it.

### Build Desktop App

```bash
# Build for current platform
npm run build

# The executable appears in dist/
```

## Web Server Mode

You can also run VaultGraph4D as a web server (useful for remote access or
embedding):

```bash
node server.js
# Open http://localhost:8400
```

## How It Works

1. **Vault Scanning** — On launch, VaultGraph4D scans drive roots and common
   directories for folders containing `.obsidian/` (Obsidian's marker).
2. **Graph Building** — All `.md` files are parsed for frontmatter, wikilinks
   (`[[note]]`), and tags. Each note becomes a node; each wikilink becomes an
   edge.
3. **City Layout** — Notes are positioned using 3D force-directed layout with
   y=0 locked (flat ground). Folder clusters naturally form districts.
4. **3D Rendering** — Three.js renders the city with:
   - **Buildings**: Box meshes with procedural window textures (warm yellow/orange
     lit windows, dark unlit ones)
   - **Roads**: Textured asphalt planes between connected buildings
   - **Trees**: Layered cone geometry scattered around the city
   - **Streetlights**: Cylindrical poles with point lights and glow cones
   - **Sky**: Procedural starfield on a gradient background

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `/` | Search |
| `Esc` | Close panel / clear |
| `1` | City view |
| `2` | Satellite view |
| `3` | Street view |
| `R` | Refresh graph |
| `Ctrl+O` | Add vault |
| `F11` | Fullscreen |

## Tech Stack

- **Electron** — Desktop shell
- **Three.js** — 3D rendering
- **3d-force-graph** — Force-directed graph layout
- **Marked** — Markdown rendering for note previews

## License

MIT — see [LICENSE](LICENSE)
