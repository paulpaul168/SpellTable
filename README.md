# SpellTable

![GitHub contributors](https://img.shields.io/github/contributors/paulpaul168/SpellTable)
![GitHub issues](https://img.shields.io/github/issues/paulpaul168/SpellTable)
![GitHub code size in bytes](https://img.shields.io/github/languages/code-size/paulpaul168/SpellTable)

A modern, local web-based virtual tabletop for in-person D&D sessions with a physical screen on the table. The Dungeon Master runs controls from a laptop while players see maps, fog of war, and effects on a large display (for example 4K).

## Screenshots

<!-- readme-screenshots:start -->
### Player view (TV / table display)

![Player View](screenshots/screenshot_viewer.png)

*Player-facing map with grid, compass, tokens and AoE markers — intended for a TV or table screen.*

### Admin view (DM controls)

![Admin View](screenshots/screenshot_admin.png)

*Admin UI with initiative, gameboard dock, AoE tools, soundboard, map management, and live preview.*

### Clean admin interface

![Clean Admin View](screenshots/screenshot_admin_clean.png)

*Same view with panels closed: map and grid unobstructed.*

### Initiative tracker

![Initiative Order](screenshots/screenshot_ini.png)

*Initiative tracker with HP and turn order, plus the encounter history log — exportable as Markdown.*

### Table hub (shared screen)

![Table Hub](screenshots/screenshot_table.png)

*The shared table screen: the initiative list beside the current combatant's art — exactly what the players see.*

### Map library

![Map Library](screenshots/screenshot_map_library.png)

*Map catalog with folders, search and overview thumbnails — uploads are tile-pyramided for 4K pan/zoom.*

### Campaign selector

![Campaign Selector](screenshots/screenshot_campaigns.png)

*Campaigns double as diary containers: notes, images and the tavern simulation live behind one card.*

### Campaign diary

![Campaign Diary](screenshots/screenshot_diary.png)

*Markdown session notes with folders, tags and instant search — the DM’s campaign memory.*

### Tavern simulation

![Tavern Simulation](screenshots/screenshot_tavern.png)

*A running tavern: catalog, tenday ledger, valuation and ComfyUI-generated tavern art.*

### Soundboard

![Soundboard](screenshots/screenshot_soundboard.png)

*Resizable soundboard with favorites, loops and oneshots — synced to the table display.*

### Login

![Login](screenshots/screenshot_login.png)

*JWT auth with admin and viewer roles; the viewer gets the player surfaces only.*
<!-- readme-screenshots:end -->

## Table of contents

- [Screenshots](#screenshots)
- [Features](#features)
- [Project status](#project-status)
- [Getting started](#getting-started)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)
- [About](#about)

## Features

### Virtual tabletop

- **Grid-aligned maps** on a large display with precise pan, zoom, and positioning
- **Dual views**: admin (full controls + preview) and **player** full-screen viewer
- **Map library**: upload, folders, scale, position, z-order; visual **catalog** with search and overview thumbnails; stable **folder/name** identity; nested-folder previews when a folder has no direct maps
- **High-resolution maps**: automatic WebP **tile pyramids** for smooth 4K pan/zoom (cache under `storage/map_tiles/`; optional `scripts/generate_map_tiles.py`)
- **Pointer-centered zoom** (wheel at cursor); optional **max zoom** and **fine** wheel step in grid/display settings
- **Scene library**: save and reload full table state (maps, fog, initiative, AoE, and related chrome)
- **Maps lock** to prevent accidental moves while running combat
- **Hide / reveal** maps and overlays for dramatic pacing
- **Fog of war** polygons on the map (author on admin, reveal on the player view)
- **Real-time sync** over Socket.IO so admin changes appear immediately on the viewer

### Maps and AI (optional)

- **ComfyUI battle maps** (LAN GPU / ComfyUI required): generate from the Map Library, or polygon / full-map **inpaint** on the play area
- **Admin-only drafts** until you Accept (players keep the previous map); Discard drops the draft
- Accepted edits become **parented AI overlay layers** on the base map
- Setup and workflows: [docs/comfyui-maps.md](docs/comfyui-maps.md); field maps and env notes in [backend/comfy/README.md](backend/comfy/README.md)

### Combat and initiative

- **Initiative tracker** sorted by roll, with turn advancement and kill/remove actions
- **Combatant tokens** on the map—place, drag, and resize footprints (Medium / Large / Huge) with optional grid snap
- **Enemy HP** tracking on the admin side; **health pips** (no numbers) on the player `/initiative` display
- **Bulk enemy add** with rolled HP and initiative from dice expressions (e.g. `3d8+10`, `+3`)
- **Encounter generator**: party level/size XP budget → suggested monsters → add to initiative
- **Encounter history** log for combat events (adds, kills, turn changes, etc.)
- **Dedicated `/initiative` page** for a table-side display: active turn hero, next up, auto-scrolling list
- **Player `/table` hub** for a large touch / signage display: initiative, End Turn, fullscreen (Firefox/Android), DM-pushed handouts, optional auto combatant art on turn — does not cover the map `/viewer`
- **Current-turn indicator** overlay on the main viewer when enabled

### Area of effect and tools

- **AoE markers** (cones, circles, lines, cubes, cylinders) synced in real time with rotation
- **Staged reveal**: hide new markers from viewers until the DM triggers them; reset to hidden again
- **Animated spell effects** on markers (theme selectable in grid settings)
- **AoE snap-to-grid** toggle for free placement when needed
- **Gameboard dock** (admin): pointer, ripple markers, **distance measurement** (feet along a path), lightning flash, board shake, night mode with brightness slider
- **Viewer blanking** to black out the table display during breaks or surprises
- **Screen share** from the admin browser (Mac/Linux) to the `/viewer` overlay via WebRTC; include tab/system audio when the OS allows. Requires a secure context (**HTTPS** or localhost)—plain `http://` LAN IPs cannot capture the display.
- **Soundboard** for ambient tracks and one-shots

### Campaigns and accounts

- **Sign-in** with JWT-based API auth; **admin** vs **viewer** roles
- **Campaigns** with membership; per-campaign **diary**, **markdown notes**, and **image gallery**
- **Tavern** tab: optional in-world business tracking (valuation, tendays, upgrades, ledger)—see campaign diary
- **Monster** library from **local JSON**, optional **Aurora**, and optional **FC5** (filter tabs in initiative and monster management); spellcasting / spell slots; add-from-library into initiative
- **Combatant art**: per-entry image for the table hub and initiative — **monster art** (upload, right-click **Fetch monster art** from D&D Beyond, or BYO `scripts/fetch_ddb_monster_art.py`) and **player portraits** under `storage/maps/<folder>/portraits/` (right-click → **Set portrait** / **Auto-match portrait**; auto-applied when adding a player if a match exists; excluded from the map library)
- **Enemy combat stat block** for the current/selected enemy, with click-to-**roll attacks** (to-hit and damage parsed from action text)
- **Backup** endpoints for exporting / restoring campaign-related data (admin)

### Content licensing (Aurora / game text)

SpellTable does **not** ship Wizards of the Coast, Aurora Builder, or Fight Club 5e game text in this repository or in the default Docker image. Optional personal catalogs:

- **Aurora** (`AURORA_ELEMENTS_ROOT`): spell autocomplete + Companion/custom Monster library via a gitignored `docker-compose.aurora.yml` (see `docker-compose.aurora.example.yml`). Official Aurora packs do not include the full Monster Manual.
- **Fight Club 5e** (`FC5_ROOT`, e.g. `storage/data/fc5`): large XML bestiary (e.g. Complete Compendium). Gitignored; `run.sh` wires it for local demo when present.
- **D&D Beyond monster art** (optional, BYO): offline `python scripts/fetch_ddb_monster_art.py`, or admin on-demand preview/apply via initiative context menu (`POST /monsters/art/preview|apply`). Personal use only; viewers/table hub never scrape DDB.

Public clones work without either. This project is not affiliated with Wizards of the Coast.

### Planned / roadmap ideas

- Camera-based mini tracking
- Additional animated effect themes and assets
- Standalone player journal app
- Deeper combat automation (conditions, saves, etc.)

## Project status

### VTT core (stable)

- [x] Maps: upload, scale, position, layers, grid overlay, maps lock
- [x] Visual map catalog with folder/name identity, search, and nested-folder previews
- [x] WebP map tile pyramids + library overview thumbnails
- [x] Pointer-centered zoom with max/fine display settings
- [x] Scene save/load
- [x] Optional ComfyUI map generate / inpaint + AI overlay layers
- [x] Initiative tracker with live updates, HP, encounter history, and bulk enemy add
- [x] Encounter generator (XP budget → monsters → initiative)
- [x] Combatant tokens with grid snap and footprint sizes
- [x] Dedicated `/initiative` viewer page with health pips
- [x] Player `/table` hub (initiative, handouts, fullscreen, End Turn)
- [x] Admin and player views with Socket.IO sync
- [x] AoE markers with rotation, staged reveal, and animated effects
- [x] Gameboard tools: measure, ripple, lightning, shake, night mode, viewer blank
- [x] Admin screen share to viewer overlay (WebRTC; HTTPS/localhost)
- [x] Soundboard
- [x] Fog of war regions on maps

### Campaigns and platform

- [x] SQLite database (configurable via `DATABASE_URL`) for users, campaigns, tavern state, etc.
- [x] Authentication and user management (admin-created accounts)
- [x] Campaign diary, notes, images, and tavern mechanics
- [x] Monster library (local JSON + optional Aurora/FC5 catalogs)
- [x] Enemy combat stat block with attack rolls
- [x] Docker Compose layout for local or server deployment

Enhancements in progress or planned include UI polish for touch tables and the items listed under [Planned](#planned--roadmap-ideas).

## Getting started

### Prerequisites

- **Python 3.13** (see `backend/pyproject.toml` for the supported range)
- **[uv](https://docs.astral.sh/uv/getting-started/installation/)** for the backend virtualenv and dependencies
- **Node.js** (LTS recommended) and **[pnpm](https://pnpm.io/installation)**

### Quick start

1. Clone the repository:

   ```bash
   git clone https://github.com/paulpaul168/spelltable.git
   cd spelltable
   ```

2. **Migrate existing data** (once, if upgrading from the old layout with `maps/`, `backend/maps/`, `data/`, etc.):

   ```bash
   chmod +x scripts/migrate-to-storage.sh
   ./scripts/migrate-to-storage.sh
   # optional after verifying: ./scripts/migrate-to-storage.sh --cleanup
   ```

   Fresh clones can skip this and use `./setup-volumes.sh` (or let the backend create `storage/` on first run).

3. Start backend and frontend (see `run.sh`; it installs frontend deps and runs both processes):

   ```bash
   chmod +x run.sh   # once
   ./run.sh
   ```

4. **First-time database seed** (creates default users and sample campaigns). From another terminal, with dependencies installed:

   ```bash
   cd backend
   uv sync --extra dev
   uv run python init_db.py
   ```

   Default accounts (change these in production):

   | User     | Password   | Role   |
   |----------|------------|--------|
   | `admin`  | `admin123` | Admin  |
   | `viewer` | `viewer123`| Viewer |

5. Open the app:

   | URL | Purpose |
   |-----|---------|
   | [http://localhost:3000](http://localhost:3000) | Admin / gameboard (after login) |
   | [http://localhost:3000/login](http://localhost:3000/login) | Sign in |
   | [http://localhost:3000/viewer](http://localhost:3000/viewer) | Player display |
   | [http://localhost:3000/viewer/campaigns](http://localhost:3000/viewer/campaigns) | Campaign diary, notes, images, tavern (signed in) |
   | [http://localhost:3000/initiative](http://localhost:3000/initiative) | Initiative-only page |
   | [http://localhost:3000/table](http://localhost:3000/table) | Player table hub (viewer login; initiative + handouts) |
   | [http://localhost:8010](http://localhost:8010) | Backend API (`/health`, `/docs`) |

**Tip:** Keep the admin UI on the DM machine, `/viewer` on the map display, and `/table` on a secondary 55″ touch / Android Firefox signage screen (Fullscreen button in-page). `/initiative` remains a thin turn-order fallback.

### Manual setup

**Backend**

```bash
cd backend
uv sync --extra dev
uv run uvicorn main:app --reload --host 0.0.0.0 --port 8010
```

**Frontend**

```bash
cd frontend
pnpm install
pnpm run dev
```

### Data and environment

- **Storage root**: all user data lives under `storage/` (`maps`, `map_tiles`, `map_drafts`, `scenes`, `sounds`, `campaign_images`, `monsters`, `data`, `logs`). Override with `STORAGE_ROOT` if needed. See [`documentation/VOLUMES_README.md`](documentation/VOLUMES_README.md) and `./setup-volumes.sh`.
- **Database**: By default SQLite is `storage/data/spelltable.db`. Override with `DATABASE_URL` for another SQLAlchemy-supported database.
- **Docker**: `docker-compose.yml` mounts `./storage:/app/storage` (and sets `STORAGE_ROOT=/app/storage`). Extra notes: [`documentation/DOCKER_README.md`](documentation/DOCKER_README.md), [`documentation/PRODUCTION_DEPLOYMENT.md`](documentation/PRODUCTION_DEPLOYMENT.md).
- **Migration**: upgrading installs should run `./scripts/migrate-to-storage.sh` once before starting the new layout.
- **Optional ComfyUI**: set `COMFYUI_BASE_URL` to your LAN ComfyUI instance (optional `COMFYUI_TIMEOUT_SEC`). Without it, Map Library generate/inpaint stays unavailable; core VTT works as usual. Details: [docs/comfyui-maps.md](docs/comfyui-maps.md).
- **Optional Aurora catalog**: copy `docker-compose.aurora.example.yml` → `docker-compose.aurora.yml` (gitignored), point the volume at your Aurora XML, then `docker compose -f docker-compose.yml -f docker-compose.aurora.yml up -d --build`.

## Development

### Tech stack

- **Frontend:** Next.js (App Router), React 19, TypeScript, Tailwind CSS, Radix UI / shadcn-style components
- **Backend:** FastAPI, Uvicorn, Pydantic v2, SQLAlchemy, SQLite by default
- **Real time:** `python-socketio` / Engine.IO (see `backend/app/routes/websocket.py`)
- **Auth:** JWT (`python-jose`), password hashing (`passlib` / `bcrypt`)
- **Assets:** Filesystem storage for maps, scenes, audio, campaign images, and monster data; metadata and users in the database

### Regenerating screenshots

The `screenshots/` images and the README screenshot block are generated, not hand-drawn:

1. Start the local stack (`./run.sh`) and make sure the seeded admin (`admin` / `admin123`) exists.
2. Install the capture browser once: `cd frontend && pnpm install && pnpm exec playwright install chromium`.
3. Run `pnpm run screenshots` — the suite renders in the dark theme by default; `--theme=light` for light, `--only=viewer` for a subset, `--no-readme` to skip the README rewrite, `--clean` to remove the demo artifacts.

The script seeds an idempotent "Readme Demo" campaign (generated maps, diary notes, tavern state, a combat scene), captures every shot at 1920×1080, rewrites the `readme-screenshots` block in the Screenshots section, and restores your previous current scene afterwards.

### Project structure

```text
spelltable/
├── README.md
├── LICENSE.md
├── run.sh
├── setup-volumes.sh
├── docker-compose.yml
├── docs/
│   └── comfyui-maps.md      # Optional ComfyUI generate / inpaint
├── documentation/           # Volumes, Docker, production, Apache proxy
├── scripts/
│   ├── migrate-to-storage.sh
│   └── generate_map_tiles.py
├── storage/                 # user data (gitignored); maps, map_tiles, map_drafts, scenes, DB, …
├── screenshots/
├── backend/
│   ├── main.py              # App factory and route registration
│   ├── init_db.py           # Tables + default users + sample campaigns
│   ├── comfy/               # ComfyUI workflow JSON + field maps
│   ├── app/
│   │   ├── core/            # config, database, auth, logging
│   │   ├── models/          # SQLAlchemy / Pydantic models
│   │   ├── routes/          # auth, campaigns, scenes, maps, audio, websocket, …
│   │   └── services/        # monsters, Aurora/FC5, ComfyUI, map tiles, hit dice
│   ├── pyproject.toml
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── app/             # Next.js routes (login, viewer, initiative, table, …)
│   │   ├── components/      # UI and game components
│   │   ├── services/        # API + Socket.IO clients
│   │   ├── contexts/
│   │   ├── types/
│   │   └── lib/
│   ├── public/
│   ├── package.json
│   ├── pnpm-lock.yaml
│   └── Dockerfile
└── .github/
```

### Z-index layering

Stacking is ordered roughly as: map layers (by list order), then active map boost, AoE above maps, grid above AoE, chrome UI (~1000), dialogs/menus (~10000), toasts above dialogs. Radix overlays are forced above map canvases so controls stay usable.

### Python tooling

```bash
cd backend
uv sync --extra dev
uv run ruff check .
uv run ruff format --check .
uv run mypy .
uv run pytest
```

### Frontend

```bash
cd frontend
pnpm run lint
```

### Commit messages

Use a **single subject line**, imperative mood, about 50 characters when practical (max 72). Optional **Conventional Commits** prefix: `feat`, `fix`, `chore`, `docs`, etc. No body required unless the change needs extra context.

**Examples:** `feat: add tavern ledger export`, `fix: sync viewer fog state`

## Contributing

By contributing, you agree your work is licensed under the same terms as the project (see [License](#license)).

1. Fork the repo and follow [Getting started](#getting-started).
2. Branch from `main`, make focused changes, run `pytest` and `pnpm run lint` where relevant.
3. Open a pull request with a short description and, for UI work, screenshots.

Report bugs via GitHub Issues with steps to reproduce and environment details.

## License

SpellTable is dual-licensed under the **GNU Affero General Public License v3 (AGPL v3)** and a **commercial license**. See [LICENSE.md](LICENSE.md). AGPL users must offer corresponding source to network users; commercial use without those obligations requires a separate agreement with the copyright holder.

## About

**SpellTable** blends spellcasting and a shared digital table for tech-assisted fantasy games. Built by friends for home games; contributions welcome.

For help, use GitHub Discussions or Issues.
