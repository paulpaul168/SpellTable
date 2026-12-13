#!/usr/bin/env node
/**
 * Regenerates the README screenshot assets for SpellTable.
 *
 * Prerequisites:
 *   - The local stack is running (./run.sh): frontend on :3000, backend on :8010
 *   - The seeded admin account exists (admin / admin123, created by init_db)
 *   - Chromium installed once: pnpm exec playwright install chromium
 *
 * Usage:
 *   pnpm run screenshots                 # seed demo data, capture all shots (dark theme), refresh README block
 *   pnpm run screenshots --theme=light   # capture the light-theme suite instead
 *   pnpm run screenshots --only=viewer   # capture a subset (comma-separated stems or filenames)
 *   pnpm run screenshots --clean         # remove demo artifacts and exit (no capture)
 *   pnpm run screenshots --no-readme     # capture only; do not rewrite the README block
 *   pnpm run screenshots --external      # capture against an already-running frontend (:3000)
 *
 * By default the script starts its own frontend dev server on :3001 with the
 * dev-tools indicator hidden (the backend's dev CORS defaults already allow
 * that origin), so a normal dev server is never disturbed. The backend
 * (:8010) must be running (./run.sh).
 *
 * Environment overrides: BASE_URL, API_URL, WS_URL, STORAGE_ROOT,
 * CAPTURE_FRONTEND_PORT.
 *
 * The script is idempotent: demo campaign/scene/maps are deleted and recreated
 * by fixed names on every run. Your previous "current scene" is captured before
 * seeding and restored after the capture run.
 */

import { chromium } from 'playwright';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(FRONTEND_DIR, '..');
const OUT_DIR = path.join(REPO_ROOT, 'screenshots');
const README_PATH = path.join(REPO_ROOT, 'README.md');

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(`--${name}`);
const onlyArg = argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg
    ? onlyArg
          .slice('--only='.length)
          .split(',')
          .map((s) => s.trim().toLowerCase())
    : null;
const themeArg = argv.find((a) => a.startsWith('--theme='));
const THEME = themeArg ? themeArg.slice('--theme='.length) : 'dark';
if (THEME !== 'dark' && THEME !== 'light') {
    throw new Error(`--theme must be 'dark' or 'light' (got "${THEME}")`);
}

// Capture frontend: self-hosted on :3001 by default — the backend's dev CORS
// defaults already allow that origin, and SPELLTABLE_HIDE_DEV_INDICATORS=1
// keeps the floating dev-tools bubble out of the shots. Your normal :3000
// server is untouched. Use --external (or BASE_URL) to capture against an
// already-running frontend instead.
const EXTERNAL = hasFlag('external');
const FRONTEND_PORT = Number(process.env.CAPTURE_FRONTEND_PORT || 3001);
const BASE_URL =
    process.env.BASE_URL ||
    (EXTERNAL ? 'http://localhost:3000' : `http://localhost:${FRONTEND_PORT}`);
const SELF_HOST_FRONTEND = !EXTERNAL && !process.env.BASE_URL;

const API_URL = process.env.API_URL || 'http://localhost:8010';
const WS_URL = process.env.WS_URL || 'ws://localhost:8010/ws';

const ADMIN_USER = 'admin';
const ADMIN_PASS = 'admin123';

const CAMPAIGN_NAME = 'Readme Demo';
const MAP_FOLDER = 'Readme Demo';
const BATTLEFIELD_MAP = 'readme-demo-battlefield.png';
const TAVERN_MAP = 'readme-demo-tavern-interior.png';
const PORTRAIT_FOLDER = `${MAP_FOLDER}/portraits`;
const PORTRAITS = [
    { file: 'sister-cara.png', displayName: 'Sister Cara' },
    { file: 'thorin-oakshield.png', displayName: 'Thorin Oakshield' },
    { file: 'aebrelith.png', displayName: 'Aebrelith' },
];
const SCENE_ID = 'readme-demo-scene';
const SCENE_NAME = 'Battle of the Mill';
const SOUND_CATEGORY = 'Readme Demo';

const DOCK_DEFAULT = {
    showMapList: false,
    showInitiative: true,
    showEnemyStatBlock: false,
    isSoundboardOpen: false,
    isCleanLayout: false,
    isAoEPaletteOpen: false,
    isFogOfWarPaletteOpen: false,
    isAiInpaintOpen: false,
};

const log = (msg) => console.log(msg);
const step = (n, total, msg) => log(`[${n}/${total}] ${msg}`);

async function api(p, { method = 'GET', token, body, formData } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    } else if (formData) {
        payload = formData;
    }
    const res = await fetch(`${API_URL}${p}`, { method, headers, body: payload });
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`${method} ${p} -> ${res.status}: ${text.slice(0, 300)}`);
    }
    const ct = res.headers.get('content-type') || '';
    return ct.includes('json') ? res.json() : res.text();
}

async function healthCheck({ checkFrontend }) {
    log(
        `Checking backend at ${API_URL}` +
            (checkFrontend ? ` and frontend at ${BASE_URL}` : '')
    );
    try {
        await api('/health');
    } catch {
        throw new Error(
            `Backend not reachable at ${API_URL}. Start the stack first: ./run.sh`
        );
    }
    if (checkFrontend) {
        try {
            const res = await fetch(BASE_URL, { method: 'GET' });
            if (!res.ok) throw new Error(String(res.status));
        } catch {
            throw new Error(
                `Frontend not reachable at ${BASE_URL}. Start the stack first: ./run.sh`
            );
        }
        log('Stack is up.');
    } else {
        log('Backend is up; this script will run its own capture frontend.');
    }
}

function isPortFree(port) {
    return new Promise((resolve) => {
        const probe = createServer();
        probe.once('error', () => resolve(false));
        probe.once('listening', () => probe.close(() => resolve(true)));
        probe.listen(port, '127.0.0.1');
    });
}

let captureServerChild = null;

function startCaptureServer() {
    const logDir = path.join(REPO_ROOT, 'logs');
    mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, 'screenshot-frontend.log');
    const out = openSync(logPath, 'a');
    const child = spawn(
        'pnpm',
        ['exec', 'next', 'dev', '--port', String(FRONTEND_PORT)],
        {
            cwd: FRONTEND_DIR,
            env: {
                ...process.env,
                SPELLTABLE_HIDE_DEV_INDICATORS: '1',
                SPELLTABLE_CAPTURE: '1',
            },
            stdio: ['ignore', out, out],
            detached: true,
        }
    );
    child.on('error', (err) =>
        log(`Warning: capture frontend failed to spawn (${err.message}).`)
    );
    const shutdown = () => stopCaptureServer(child);
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return child;
}

function stopCaptureServer(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
        // detached spawn: kill the whole process group (pnpm → next → workers)
        process.kill(-child.pid, 'SIGTERM');
    } catch {
        try {
            child.kill('SIGTERM');
        } catch {
            /* already gone */
        }
    }
}

async function waitForServer(url, timeoutMs = 120000) {
    const deadline = Date.now() + timeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url, {
                method: 'GET',
                signal: AbortSignal.timeout(5000),
            });
            if (res.ok || res.status < 500) return;
            lastErr = new Error(`HTTP ${res.status}`);
        } catch (err) {
            lastErr = err;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    throw new Error(
        `Capture frontend did not become ready at ${url} (${
            lastErr?.message || 'timeout'
        }). See logs/screenshot-frontend.log.`
    );
}

async function warmupFrontend() {
    // Trigger route compilation so the first capture isn't paying for it.
    for (const route of ['/', '/login']) {
        try {
            await fetch(`${BASE_URL}${route}`, {
                signal: AbortSignal.timeout(90000),
            });
        } catch {
            /* warm-up is best-effort */
        }
    }
}

async function login() {
    const data = await api('/auth/login', {
        method: 'POST',
        body: { username: ADMIN_USER, password: ADMIN_PASS },
    });
    log(`Logged in as ${ADMIN_USER}.`);
    return { token: data.access_token, user: data.user };
}

/** Connect to the WS and read the persisted "current scene" (null when none). */
function getCurrentScene(token) {
    return new Promise((resolve) => {
        let settled = false;
        const done = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
                ws.close();
            } catch {
                /* noop */
            }
            resolve(value);
        };
        const timer = setTimeout(() => done(null), 4000);
        let ws;
        try {
            ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}`);
        } catch {
            done(null);
            return;
        }
        ws.onmessage = (event) => {
            try {
                const msg = JSON.parse(String(event.data));
                if (msg.type !== 'scene_update') return;
                // Only remember a well-formed scene; never "restore" garbage.
                const scene = msg.scene;
                const valid =
                    scene &&
                    typeof scene.id === 'string' &&
                    scene.id &&
                    typeof scene.name === 'string';
                done(valid ? scene : null);
            } catch {
                /* ignore non-JSON frames */
            }
        };
        ws.onerror = () => done(null);
        ws.onclose = () => done(null);
    });
}

/** Persist a scene as the current one via a WS scene_update. */
function setCurrentScene(token, scene) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}`);
        const finish = (err) => {
            clearTimeout(timer);
            try {
                ws.close();
            } catch {
                /* noop */
            }
            if (err) reject(err);
            else resolve();
        };
        const timer = setTimeout(
            () => finish(new Error('setCurrentScene timed out')),
            6000
        );
        ws.onopen = () => {
            ws.send(JSON.stringify({ type: 'scene_update', scene }));
            // Give the server time to persist (background task) before closing.
            setTimeout(() => finish(null), 800);
        };
        ws.onerror = () => finish(new Error('WS connection failed'));
    });
}

// ---------------------------------------------------------------------------
// Demo map artwork (generated at runtime, rasterized to PNG via Playwright)
// ---------------------------------------------------------------------------

function battlefieldSvg(size) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 2048 2048">
  <defs>
    <radialGradient id="parch" cx="46%" cy="42%" r="80%">
      <stop offset="0%" stop-color="#f3e8cd"/>
      <stop offset="55%" stop-color="#e8d9b6"/>
      <stop offset="85%" stop-color="#dcc99f"/>
      <stop offset="100%" stop-color="#cbb287"/>
    </radialGradient>
    <linearGradient id="river" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#6990a4"/>
      <stop offset="45%" stop-color="#93b3c1"/>
      <stop offset="100%" stop-color="#6990a4"/>
    </linearGradient>
    <linearGradient id="road" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#cdb48b"/>
      <stop offset="50%" stop-color="#c0a679"/>
      <stop offset="100%" stop-color="#a98d61"/>
    </linearGradient>
    <radialGradient id="field" cx="45%" cy="45%" r="65%">
      <stop offset="0%" stop-color="#ded399"/>
      <stop offset="100%" stop-color="#c4b676"/>
    </radialGradient>
    <radialGradient id="wood" cx="40%" cy="35%" r="70%">
      <stop offset="0%" stop-color="#a5805a"/>
      <stop offset="100%" stop-color="#7a5a3c"/>
    </radialGradient>
    <radialGradient id="roof" cx="45%" cy="30%" r="75%">
      <stop offset="0%" stop-color="#9a6440"/>
      <stop offset="100%" stop-color="#6e4229"/>
    </radialGradient>
    <radialGradient id="vig" cx="50%" cy="50%" r="72%">
      <stop offset="58%" stop-color="#000000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#3a2a12" stop-opacity="0.36"/>
    </radialGradient>
    <filter id="paper" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" stitchTiles="stitch"/>
      <feColorMatrix type="saturate" values="0"/>
    </filter>
    <filter id="soft" x="-40%" y="-40%" width="180%" height="180%">
      <feDropShadow dx="7" dy="11" stdDeviation="9" flood-color="#33240f" flood-opacity="0.38"/>
    </filter>
    <filter id="softSmall" x="-40%" y="-40%" width="180%" height="180%">
      <feDropShadow dx="4" dy="6" stdDeviation="5" flood-color="#33240f" flood-opacity="0.3"/>
    </filter>
  </defs>

  <!-- parchment with age stains and grain -->
  <rect width="2048" height="2048" fill="url(#parch)"/>
  <g fill="#b49a68" opacity="0.14">
    <ellipse cx="420" cy="340" rx="310" ry="180"/>
    <ellipse cx="1660" cy="1520" rx="360" ry="220"/>
    <ellipse cx="880" cy="1880" rx="430" ry="160"/>
    <ellipse cx="1750" cy="250" rx="240" ry="140"/>
  </g>

  <!-- wheat fields (bottom-left) -->
  <g filter="url(#softSmall)">
    <rect x="120" y="1350" width="760" height="520" rx="40" fill="url(#field)"/>
  </g>
  <g stroke="#b0a263" stroke-width="6" opacity="0.6">
    <line x1="160" y1="1420" x2="840" y2="1420"/>
    <line x1="160" y1="1495" x2="840" y2="1495"/>
    <line x1="160" y1="1570" x2="840" y2="1570"/>
    <line x1="160" y1="1645" x2="840" y2="1645"/>
    <line x1="160" y1="1720" x2="840" y2="1720"/>
    <line x1="160" y1="1795" x2="840" y2="1795"/>
  </g>
  <!-- haystacks + fence -->
  <g filter="url(#softSmall)">
    <circle cx="260" cy="1620" r="46" fill="#c9a95e"/>
    <circle cx="260" cy="1620" r="46" fill="none" stroke="#a5854a" stroke-width="5"/>
    <path d="M 232 1600 q 28 -18 56 0 M 236 1636 q 24 14 48 0" stroke="#a5854a" stroke-width="4" fill="none"/>
    <circle cx="760" cy="1760" r="40" fill="#c9a95e"/>
    <circle cx="760" cy="1760" r="40" fill="none" stroke="#a5854a" stroke-width="5"/>
    <path d="M 736 1744 q 24 -16 48 0" stroke="#a5854a" stroke-width="4" fill="none"/>
  </g>
  <g stroke="#8a6a48" stroke-width="10" stroke-linecap="round">
    <line x1="140" y1="1330" x2="140" y2="1370"/><line x1="240" y1="1322" x2="240" y2="1362"/>
    <line x1="340" y1="1316" x2="340" y2="1356"/><line x1="440" y1="1312" x2="440" y2="1352"/>
    <line x1="540" y1="1310" x2="540" y2="1350"/><line x1="640" y1="1308" x2="640" y2="1348"/>
    <line x1="740" y1="1304" x2="740" y2="1344"/><line x1="840" y1="1300" x2="840" y2="1340"/>
  </g>
  <path d="M 140 1338 L 840 1308" stroke="#8a6a48" stroke-width="7" fill="none" opacity="0.9"/>

  <!-- river with banks, depth and ripples -->
  <path d="M -50 400 C 380 545, 620 750, 900 970 C 1180 1195, 1420 1555, 1700 2100 L 1400 2100 C 1160 1615, 950 1295, 690 1075 C 430 855, 210 650, -50 545 Z" fill="#5d7f92" opacity="0.55" transform="translate(10 14)"/>
  <path d="M -50 400 C 380 545, 620 750, 900 970 C 1180 1195, 1420 1555, 1700 2100 L 1400 2100 C 1160 1615, 950 1295, 690 1075 C 430 855, 210 650, -50 545 Z" fill="url(#river)"/>
  <path d="M -50 440 C 370 580, 610 785, 890 1005" stroke="#c4d8e0" stroke-width="16" fill="none" opacity="0.5"/>
  <path d="M 960 1105 C 1200 1400, 1400 1710, 1600 2075" stroke="#c4d8e0" stroke-width="14" fill="none" opacity="0.4"/>
  <g stroke="#dce9ee" stroke-width="7" fill="none" opacity="0.55" stroke-linecap="round">
    <path d="M 300 620 q 40 -14 80 0 q 40 14 80 0"/>
    <path d="M 700 900 q 36 -12 72 0 q 36 12 72 0"/>
    <path d="M 1150 1330 q 40 -14 80 0"/>
    <path d="M 1400 1750 q 36 -12 72 0"/>
  </g>
  <!-- reeds -->
  <g stroke="#6f7d4a" stroke-width="6" stroke-linecap="round" fill="none">
    <path d="M 560 760 l -8 -44 M 576 764 l 4 -48 M 592 760 l 14 -40"/>
    <path d="M 1080 1220 l -8 -44 M 1096 1224 l 4 -48 M 1112 1220 l 14 -40"/>
    <path d="M 1520 1880 l -8 -44 M 1536 1884 l 4 -48"/>
  </g>

  <!-- old brandy road with ruts -->
  <path d="M -20 1170 C 480 1130, 1100 1215, 2068 1150 L 2068 1295 C 1100 1355, 480 1275, -20 1315 Z" fill="url(#road)"/>
  <path d="M -20 1200 C 480 1160, 1100 1245, 2068 1180" stroke="#96794e" stroke-width="7" stroke-dasharray="40 30" fill="none" opacity="0.55"/>
  <path d="M -20 1268 C 480 1228, 1100 1310, 2068 1248" stroke="#96794e" stroke-width="7" stroke-dasharray="40 30" fill="none" opacity="0.55"/>
  <path d="M -20 1170 C 480 1130, 1100 1215, 2068 1150" stroke="#8f7247" stroke-width="6" fill="none" opacity="0.7"/>
  <!-- spur road up to the mill -->
  <path d="M 1240 1180 C 1260 1080, 1290 1000, 1330 940 L 1420 970 C 1380 1030, 1350 1100, 1335 1185 Z" fill="#c0a679" opacity="0.9"/>

  <!-- bridge with railings -->
  <g filter="url(#soft)">
    <rect x="762" y="1118" width="256" height="236" rx="14" fill="#9a7b52" transform="rotate(-8 890 1236)"/>
  </g>
  <g stroke="#7c6142" stroke-width="9" transform="rotate(-8 890 1236)">
    <line x1="792" y1="1128" x2="792" y2="1344"/>
    <line x1="842" y1="1128" x2="842" y2="1344"/>
    <line x1="892" y1="1128" x2="892" y2="1344"/>
    <line x1="942" y1="1128" x2="942" y2="1344"/>
    <line x1="992" y1="1128" x2="992" y2="1344"/>
  </g>
  <g fill="#6f5339" transform="rotate(-8 890 1236)">
    <rect x="756" y="1108" width="268" height="18" rx="8"/>
    <rect x="756" y="1342" width="268" height="18" rx="8"/>
  </g>

  <!-- forests: layered crowns with shadows -->
  <g filter="url(#softSmall)">
    <g fill="#4f6b3f">
      <circle cx="240" cy="240" r="98"/><circle cx="385" cy="175" r="78"/><circle cx="130" cy="340" r="72"/>
      <circle cx="330" cy="335" r="88"/><circle cx="475" cy="255" r="62"/><circle cx="330" cy="430" r="62"/>
      <circle cx="480" cy="420" r="52"/>
    </g>
    <g fill="#5f7d4c" opacity="0.95">
      <circle cx="222" cy="218" r="62"/><circle cx="368" cy="152" r="48"/><circle cx="312" cy="312" r="55"/>
      <circle cx="462" cy="238" r="38"/><circle cx="315" cy="412" r="38"/>
    </g>
    <g fill="#75945e" opacity="0.9">
      <circle cx="205" cy="200" r="30"/><circle cx="352" cy="136" r="24"/><circle cx="298" cy="296" r="26"/>
    </g>
  </g>
  <g filter="url(#softSmall)">
    <g fill="#4f6b3f">
      <circle cx="1780" cy="300" r="92"/><circle cx="1905" cy="420" r="72"/><circle cx="1675" cy="425" r="66"/>
      <circle cx="1825" cy="175" r="62"/><circle cx="1950" cy="240" r="52"/>
    </g>
    <g fill="#5f7d4c" opacity="0.95">
      <circle cx="1762" cy="280" r="58"/><circle cx="1888" cy="402" r="44"/><circle cx="1810" cy="158" r="38"/>
    </g>
    <g fill="#75945e" opacity="0.9">
      <circle cx="1748" cy="264" r="28"/><circle cx="1874" cy="388" r="22"/>
    </g>
  </g>
  <g filter="url(#softSmall)">
    <g fill="#4f6b3f">
      <circle cx="1720" cy="1780" r="98"/><circle cx="1885" cy="1700" r="76"/><circle cx="1740" cy="2010" r="72"/>
      <circle cx="1865" cy="1885" r="66"/><circle cx="1980" cy="1810" r="52"/>
    </g>
    <g fill="#5f7d4c" opacity="0.95">
      <circle cx="1700" cy="1758" r="62"/><circle cx="1866" cy="1680" r="46"/><circle cx="1848" cy="1866" r="40"/>
    </g>
    <g fill="#75945e" opacity="0.9">
      <circle cx="1686" cy="1742" r="30"/><circle cx="1852" cy="1666" r="22"/>
    </g>
  </g>
  <g filter="url(#softSmall)">
    <g fill="#4f6b3f">
      <circle cx="420" cy="880" r="72"/><circle cx="298" cy="962" r="56"/><circle cx="522" cy="982" r="52"/>
      <circle cx="620" cy="880" r="44"/>
    </g>
    <g fill="#5f7d4c" opacity="0.95">
      <circle cx="404" cy="862" r="44"/><circle cx="284" cy="946" r="34"/><circle cx="606" cy="866" r="26"/>
    </g>
  </g>
  <!-- scattered lone trees -->
  <g filter="url(#softSmall)" fill="#55734a">
    <circle cx="700" cy="380" r="34"/><circle cx="960" cy="300" r="30"/><circle cx="1180" cy="420" r="32"/>
    <circle cx="620" cy="1560" r="34"/><circle cx="1020" cy="1620" r="30"/><circle cx="1050" cy="1900" r="32"/>
    <circle cx="1560" cy="1240" r="30"/><circle cx="360" cy="1120" r="28"/><circle cx="1900" cy="1080" r="30"/>
  </g>

  <!-- rocks -->
  <g fill="#8d8577" filter="url(#softSmall)">
    <polygon points="1020,520 1060,480 1110,500 1120,545 1070,565 1025,550"/>
    <polygon points="1075,555 1105,540 1130,560 1110,585 1078,578"/>
    <polygon points="430,1080 465,1050 505,1065 510,1102 470,1120 435,1108"/>
    <polygon points="1480,620 1512,592 1548,606 1552,640 1516,656 1484,646"/>
  </g>
  <g stroke="#6e675c" stroke-width="4" fill="none" opacity="0.8">
    <path d="M 1040 530 l 30 -20 M 1060 548 l 34 -14"/>
    <path d="M 450 1090 l 28 -18"/>
  </g>

  <!-- the mill complex -->
  <g filter="url(#soft)">
    <rect x="1180" y="760" width="360" height="260" rx="10" fill="url(#wood)"/>
    <polygon points="1156,772 1360,634 1564,772" fill="url(#roof)"/>
    <polygon points="1156,772 1360,634 1360,772" fill="#000000" opacity="0.14"/>
    <rect x="1560" y="700" width="130" height="320" rx="8" fill="#9a7b52"/>
    <polygon points="1542,712 1625,596 1708,712" fill="#6f5339"/>
  </g>
  <g stroke="#5f4630" stroke-width="7" opacity="0.85">
    <line x1="1180" y1="820" x2="1540" y2="820"/>
    <line x1="1180" y1="880" x2="1540" y2="880"/>
    <line x1="1180" y1="940" x2="1540" y2="940"/>
  </g>
  <!-- waterwheel with paddles -->
  <g filter="url(#softSmall)">
    <circle cx="1625" cy="880" r="76" fill="none" stroke="#5f4630" stroke-width="18"/>
    <g stroke="#5f4630" stroke-width="11">
      <line x1="1625" y1="808" x2="1625" y2="952"/>
      <line x1="1553" y1="880" x2="1697" y2="880"/>
      <line x1="1574" y1="829" x2="1676" y2="931"/>
      <line x1="1676" y1="829" x2="1574" y2="931"/>
    </g>
    <g stroke="#4c3a28" stroke-width="9" stroke-linecap="round">
      <line x1="1625" y1="806" x2="1625" y2="792"/><line x1="1625" y1="954" x2="1625" y2="968"/>
      <line x1="1551" y1="880" x2="1537" y2="880"/><line x1="1699" y1="880" x2="1713" y2="880"/>
      <line x1="1572" y1="827" x2="1562" y2="817"/><line x1="1678" y1="933" x2="1688" y2="943"/>
      <line x1="1678" y1="827" x2="1688" y2="817"/><line x1="1572" y1="933" x2="1562" y2="943"/>
    </g>
  </g>
  <!-- doors, lit windows, banner, smoke -->
  <rect x="1240" y="880" width="70" height="140" rx="4" fill="#4c3a28"/>
  <circle cx="1300" cy="950" r="6" fill="#c9a95e"/>
  <g>
    <rect x="1360" y="850" width="80" height="70" rx="4" fill="#ffcf7a" opacity="0.92"/>
    <rect x="1360" y="850" width="80" height="70" rx="4" fill="none" stroke="#2e2419" stroke-width="6"/>
    <line x1="1400" y1="850" x2="1400" y2="920" stroke="#2e2419" stroke-width="5"/>
    <line x1="1360" y1="885" x2="1440" y2="885" stroke="#2e2419" stroke-width="5"/>
  </g>
  <g>
    <rect x="1596" y="640" width="8" height="120" fill="#4c3a28"/>
    <polygon points="1604,646 1684,662 1604,686" fill="#a4342c"/>
    <polygon points="1604,646 1684,662 1604,686" fill="none" stroke="#7c2620" stroke-width="4"/>
  </g>
  <g fill="#d8d2c4" opacity="0.5">
    <ellipse cx="1350" cy="600" rx="46" ry="26"/>
    <ellipse cx="1392" cy="560" rx="34" ry="20"/>
    <ellipse cx="1428" cy="528" rx="24" ry="15"/>
  </g>

  <!-- farmstead huts + pen -->
  <g filter="url(#soft)">
    <rect x="1560" y="1380" width="180" height="140" rx="8" fill="url(#wood)"/>
    <polygon points="1538,1392 1650,1296 1762,1392" fill="url(#roof)"/>
    <polygon points="1538,1392 1650,1296 1650,1392" fill="#000000" opacity="0.12"/>
    <rect x="1820" y="1440" width="140" height="110" rx="8" fill="#8a6a48"/>
    <polygon points="1802,1452 1890,1366 1978,1452" fill="#6f5339"/>
  </g>
  <rect x="1560" y="1290" width="150" height="70" rx="6" fill="none" stroke="#8a6a48" stroke-width="8"/>
  <g fill="#3d3128">
    <circle cx="1600" cy="1322" r="9"/><circle cx="1640" cy="1336" r="8"/><circle cx="1676" cy="1316" r="9"/>
  </g>

  <!-- ruined watchtower -->
  <g filter="url(#softSmall)">
    <circle cx="330" cy="700" r="66" fill="none" stroke="#8d8577" stroke-width="20" stroke-dasharray="120 40 90 60 70 50"/>
    <circle cx="330" cy="700" r="30" fill="#7d766c"/>
  </g>
  <g fill="#8d8577">
    <polygon points="410,742 436,730 448,752 424,764"/>
    <polygon points="252,772 276,762 286,782 262,792"/>
    <polygon points="368,800 390,792 398,810 376,818"/>
  </g>

  <!-- ox cart on the road -->
  <g filter="url(#softSmall)">
    <rect x="1690" y="1206" width="150" height="66" rx="8" fill="#8a6a48"/>
    <rect x="1690" y="1206" width="150" height="20" rx="8" fill="#a5805a"/>
    <circle cx="1720" cy="1284" r="26" fill="none" stroke="#5f4630" stroke-width="9"/>
    <circle cx="1810" cy="1284" r="26" fill="none" stroke="#5f4630" stroke-width="9"/>
    <line x1="1720" y1="1258" x2="1720" y2="1310" stroke="#5f4630" stroke-width="6"/>
    <line x1="1810" y1="1258" x2="1810" y2="1310" stroke="#5f4630" stroke-width="6"/>
    <rect x="1866" y="1216" width="86" height="46" rx="14" fill="#7a5a3a"/>
    <circle cx="1954" cy="1232" r="17" fill="#7a5a3a"/>
    <polygon points="1948,1218 1958,1204 1964,1220" fill="#5f4630"/>
    <line x1="1840" y1="1238" x2="1866" y2="1238" stroke="#5f4630" stroke-width="7"/>
  </g>

  <!-- labels with halo -->
  <g font-family="Georgia, 'Times New Roman', serif" fill="#54432c" paint-order="stroke" stroke="#f0e5c8" stroke-width="7" stroke-linejoin="round" opacity="0.92">
    <text x="1218" y="724" font-size="46" font-style="italic">Mill</text>
    <text x="176" y="1642" font-size="42" font-style="italic">Westfield</text>
    <text x="1596" y="1568" font-size="38" font-style="italic">Farmstead</text>
    <text x="52" y="1136" font-size="38" font-style="italic">Old Brandy Road</text>
    <text x="316" y="128" font-size="40" font-style="italic">Everwood</text>
    <text x="1690" y="1988" font-size="38" font-style="italic">Thornwood</text>
    <text x="252" y="836" font-size="32" font-style="italic">Ruin</text>
    <text x="1180" y="1900" font-size="34" font-style="italic" fill="#41607a" stroke="#dce9ee">Silverrun</text>
  </g>

  <!-- grain + vignette -->
  <rect width="2048" height="2048" filter="url(#paper)" opacity="0.07" style="mix-blend-mode:multiply"/>
  <rect width="2048" height="2048" fill="url(#vig)"/>
</svg>`;
}

function tavernInteriorSvg(size) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 2048 2048">
  <defs>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#8f6e4c"/>
      <stop offset="55%" stop-color="#7d5e40"/>
      <stop offset="100%" stop-color="#6a4f36"/>
    </linearGradient>
    <radialGradient id="fire" cx="50%" cy="50%" r="55%">
      <stop offset="0%" stop-color="#ffc477"/>
      <stop offset="45%" stop-color="#f0913f" stop-opacity="0.8"/>
      <stop offset="100%" stop-color="#e8823a" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="lamp" cx="50%" cy="50%" r="55%">
      <stop offset="0%" stop-color="#ffe9b0" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="#ffe9b0" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="tableTop" cx="42%" cy="38%" r="70%">
      <stop offset="0%" stop-color="#96704a"/>
      <stop offset="100%" stop-color="#77553a"/>
    </radialGradient>
    <radialGradient id="vig" cx="50%" cy="50%" r="72%">
      <stop offset="55%" stop-color="#000000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#241505" stop-opacity="0.42"/>
    </radialGradient>
    <filter id="grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.015 0.42" numOctaves="2" stitchTiles="stitch"/>
      <feColorMatrix type="saturate" values="0"/>
    </filter>
    <filter id="soft" x="-40%" y="-40%" width="180%" height="180%">
      <feDropShadow dx="6" dy="10" stdDeviation="8" flood-color="#1d1206" flood-opacity="0.45"/>
    </filter>
    <filter id="softSmall" x="-40%" y="-40%" width="180%" height="180%">
      <feDropShadow dx="3" dy="5" stdDeviation="4" flood-color="#1d1206" flood-opacity="0.4"/>
    </filter>
  </defs>

  <!-- floor with grain -->
  <rect width="2048" height="2048" fill="url(#floor)"/>
  <g stroke="#57402c" stroke-width="7" opacity="0.75">
    <line x1="0" y1="180" x2="2048" y2="180"/>
    <line x1="0" y1="380" x2="2048" y2="380"/>
    <line x1="0" y1="580" x2="2048" y2="580"/>
    <line x1="0" y1="780" x2="2048" y2="780"/>
    <line x1="0" y1="980" x2="2048" y2="980"/>
    <line x1="0" y1="1180" x2="2048" y2="1180"/>
    <line x1="0" y1="1380" x2="2048" y2="1380"/>
    <line x1="0" y1="1580" x2="2048" y2="1580"/>
    <line x1="0" y1="1780" x2="2048" y2="1780"/>
    <line x1="300" y1="0" x2="300" y2="200"/>
    <line x1="900" y1="180" x2="900" y2="380"/>
    <line x1="1500" y1="380" x2="1500" y2="580"/>
    <line x1="600" y1="580" x2="600" y2="780"/>
    <line x1="1200" y1="780" x2="1200" y2="980"/>
    <line x1="400" y1="980" x2="400" y2="1180"/>
    <line x1="1000" y1="1180" x2="1000" y2="1380"/>
    <line x1="1600" y1="1380" x2="1600" y2="1580"/>
    <line x1="700" y1="1580" x2="700" y2="1780"/>
    <line x1="1300" y1="1780" x2="1300" y2="1980"/>
  </g>
  <rect width="2048" height="2048" filter="url(#grain)" opacity="0.1" style="mix-blend-mode:overlay"/>

  <!-- rug with fringe and diamond pattern -->
  <g filter="url(#softSmall)">
    <rect x="640" y="1120" width="760" height="520" rx="26" fill="#7a3b32"/>
  </g>
  <rect x="680" y="1160" width="680" height="440" rx="20" fill="none" stroke="#c9a15e" stroke-width="10" opacity="0.85"/>
  <g stroke="#c9a15e" stroke-width="6" fill="none" opacity="0.6">
    <path d="M 880 1380 l 80 -60 l 80 60 l -80 60 Z"/>
    <path d="M 1040 1380 l 80 -60 l 80 60 l -80 60 Z"/>
    <path d="M 960 1300 l 80 -60 l 80 60 l -80 60 Z"/>
    <path d="M 960 1460 l 80 -60 l 80 60 l -80 60 Z"/>
  </g>
  <g stroke="#e0c088" stroke-width="5" opacity="0.7">
    <line x1="640" y1="1140" x2="614" y2="1140"/><line x1="640" y1="1180" x2="614" y2="1180"/>
    <line x1="640" y1="1220" x2="614" y2="1220"/><line x1="640" y1="1260" x2="614" y2="1260"/>
    <line x1="640" y1="1300" x2="614" y2="1300"/><line x1="640" y1="1340" x2="614" y2="1340"/>
    <line x1="640" y1="1380" x2="614" y2="1380"/><line x1="640" y1="1420" x2="614" y2="1420"/>
    <line x1="640" y1="1460" x2="614" y2="1460"/><line x1="640" y1="1500" x2="614" y2="1500"/>
    <line x1="640" y1="1540" x2="614" y2="1540"/><line x1="640" y1="1580" x2="614" y2="1580"/>
    <line x1="1400" y1="1140" x2="1426" y2="1140"/><line x1="1400" y1="1180" x2="1426" y2="1180"/>
    <line x1="1400" y1="1220" x2="1426" y2="1220"/><line x1="1400" y1="1260" x2="1426" y2="1260"/>
    <line x1="1400" y1="1300" x2="1426" y2="1300"/><line x1="1400" y1="1340" x2="1426" y2="1340"/>
    <line x1="1400" y1="1380" x2="1426" y2="1380"/><line x1="1400" y1="1420" x2="1426" y2="1420"/>
    <line x1="1400" y1="1460" x2="1426" y2="1460"/><line x1="1400" y1="1500" x2="1426" y2="1500"/>
    <line x1="1400" y1="1540" x2="1426" y2="1540"/><line x1="1400" y1="1580" x2="1426" y2="1580"/>
  </g>

  <!-- bar: counter, back bar, bottles, mug rack, taps -->
  <g filter="url(#soft)">
    <rect x="240" y="180" width="1560" height="170" rx="16" fill="#4c3a28"/>
    <rect x="240" y="180" width="1560" height="46" rx="16" fill="#63492f"/>
    <rect x="300" y="52" width="1440" height="118" rx="10" fill="#2e2419"/>
  </g>
  <g>
    <rect x="336" y="64" width="34" height="92" rx="8" fill="#7d9b5e"/>
    <rect x="416" y="76" width="30" height="80" rx="8" fill="#a56a3a"/>
    <rect x="494" y="64" width="34" height="92" rx="8" fill="#6a7da5"/>
    <rect x="574" y="80" width="28" height="76" rx="8" fill="#b08d4a"/>
    <rect x="650" y="64" width="34" height="92" rx="8" fill="#7d9b5e"/>
    <rect x="730" y="76" width="30" height="80" rx="8" fill="#8a5a6a"/>
    <rect x="810" y="64" width="34" height="92" rx="8" fill="#a56a3a"/>
    <rect x="1330" y="70" width="32" height="86" rx="8" fill="#6a7da5"/>
    <rect x="1408" y="64" width="34" height="92" rx="8" fill="#7d9b5e"/>
    <rect x="1488" y="78" width="28" height="78" rx="8" fill="#b08d4a"/>
    <rect x="1566" y="64" width="34" height="92" rx="8" fill="#8a5a6a"/>
    <rect x="1646" y="74" width="30" height="82" rx="8" fill="#a56a3a"/>
  </g>
  <g fill="#d9c7a0" opacity="0.85">
    <circle cx="920" cy="120" r="16"/><circle cx="968" cy="120" r="16"/><circle cx="1016" cy="120" r="16"/>
    <circle cx="1064" cy="120" r="16"/><circle cx="1112" cy="120" r="16"/><circle cx="1160" cy="120" r="16"/>
    <circle cx="1208" cy="120" r="16"/><circle cx="1256" cy="120" r="16"/>
  </g>
  <!-- taps on the counter -->
  <g>
    <rect x="520" y="212" width="18" height="52" rx="6" fill="#b08d4a"/>
    <rect x="560" y="212" width="18" height="52" rx="6" fill="#b08d4a"/>
    <rect x="600" y="212" width="18" height="52" rx="6" fill="#b08d4a"/>
    <circle cx="529" cy="212" r="10" fill="#8a6a3a"/>
    <circle cx="569" cy="212" r="10" fill="#8a6a3a"/>
    <circle cx="609" cy="212" r="10" fill="#8a6a3a"/>
  </g>
  <!-- mugs on the counter -->
  <g fill="#c9a15e">
    <circle cx="900" cy="260" r="17"/><circle cx="950" cy="292" r="15"/><circle cx="1180" cy="256" r="17"/>
    <circle cx="1420" cy="288" r="15"/><circle cx="1520" cy="252" r="16"/>
  </g>
  <g fill="#f0e2c0">
    <circle cx="900" cy="260" r="8"/><circle cx="950" cy="292" r="7"/><circle cx="1180" cy="256" r="8"/>
    <circle cx="1420" cy="288" r="7"/><circle cx="1520" cy="252" r="7"/>
  </g>

  <!-- fireplace with mantel, logs and glow -->
  <g filter="url(#soft)">
    <rect x="40" y="600" width="280" height="400" rx="14" fill="#6e675c"/>
    <rect x="20" y="576" width="320" height="46" rx="10" fill="#7d766c"/>
  </g>
  <g fill="#82796d" opacity="0.9">
    <rect x="56" y="620" width="70" height="34" rx="6"/><rect x="134" y="620" width="70" height="34" rx="6"/>
    <rect x="212" y="620" width="70" height="34" rx="6"/><rect x="56" y="662" width="70" height="34" rx="6"/>
    <rect x="212" y="662" width="70" height="34" rx="6"/><rect x="56" y="920" width="70" height="34" rx="6"/>
    <rect x="134" y="920" width="70" height="34" rx="6"/><rect x="212" y="920" width="70" height="34" rx="6"/>
  </g>
  <rect x="92" y="716" width="176" height="252" rx="10" fill="#241c14"/>
  <ellipse cx="180" cy="900" rx="210" ry="170" fill="url(#fire)"/>
  <g fill="#5f4630">
    <rect x="118" y="912" width="130" height="26" rx="12" transform="rotate(-8 183 925)"/>
    <rect x="128" y="934" width="120" height="24" rx="12" transform="rotate(6 188 946)"/>
  </g>
  <g fill="#ff9d45">
    <path d="M 148 918 q 14 -56 34 -74 q 8 36 26 52 q 12 -26 4 -58 q 36 26 40 78 q -2 42 -52 48 q -52 -6 -52 -46 Z" opacity="0.95"/>
    <path d="M 172 902 q 10 -34 22 -46 q 6 22 16 32 q 8 -16 4 -34 q 22 18 24 46 q -2 26 -32 30 q -32 -4 -34 -28 Z" fill="#ffd27a"/>
  </g>
  <!-- mantel decor: candles + shield -->
  <g>
    <rect x="70" y="536" width="14" height="40" rx="4" fill="#e8dcc0"/>
    <circle cx="77" cy="530" r="9" fill="url(#lamp)"/><circle cx="77" cy="530" r="4" fill="#ffe9b0"/>
    <rect x="276" y="536" width="14" height="40" rx="4" fill="#e8dcc0"/>
    <circle cx="283" cy="530" r="9" fill="url(#lamp)"/><circle cx="283" cy="530" r="4" fill="#ffe9b0"/>
    <path d="M 156 540 h 48 v 26 q 0 22 -24 32 q -24 -10 -24 -32 Z" fill="#8a5a6a" stroke="#5f4630" stroke-width="5"/>
  </g>

  <!-- tables with settings -->
  <g filter="url(#soft)">
    <circle cx="560" cy="760" r="122" fill="#5f4630"/>
    <circle cx="560" cy="760" r="106" fill="url(#tableTop)"/>
    <rect x="372" y="694" width="72" height="136" rx="16" fill="#6a4f36"/>
    <rect x="676" y="694" width="72" height="136" rx="16" fill="#6a4f36"/>

    <circle cx="1180" cy="640" r="102" fill="#5f4630"/>
    <circle cx="1180" cy="640" r="88" fill="url(#tableTop)"/>

    <circle cx="1560" cy="900" r="132" fill="#5f4630"/>
    <circle cx="1560" cy="900" r="114" fill="url(#tableTop)"/>
    <rect x="1362" y="834" width="74" height="144" rx="16" fill="#6a4f36"/>
    <rect x="1684" y="834" width="74" height="144" rx="16" fill="#6a4f36"/>

    <circle cx="880" cy="1720" r="122" fill="#5f4630"/>
    <circle cx="880" cy="1720" r="106" fill="url(#tableTop)"/>

    <circle cx="1520" cy="1660" r="102" fill="#5f4630"/>
    <circle cx="1520" cy="1660" r="88" fill="url(#tableTop)"/>
  </g>
  <!-- table settings: plates, mugs, candles -->
  <g>
    <circle cx="500" cy="702" r="26" fill="#e8dcc0"/><circle cx="500" cy="702" r="14" fill="#d9c7a0"/>
    <circle cx="622" cy="742" r="22" fill="#e8dcc0"/>
    <circle cx="560" cy="828" r="24" fill="#c9a15e"/><circle cx="560" cy="828" r="11" fill="#f0e2c0"/>
    <circle cx="640" cy="806" r="8" fill="url(#lamp)"/><circle cx="640" cy="806" r="4" fill="#ffe9b0"/>

    <circle cx="1140" cy="600" r="20" fill="#e8dcc0"/>
    <circle cx="1228" cy="678" r="18" fill="#c9a15e"/><circle cx="1228" cy="678" r="8" fill="#f0e2c0"/>

    <circle cx="1500" cy="852" r="26" fill="#e8dcc0"/><circle cx="1500" cy="852" r="14" fill="#d9c7a0"/>
    <circle cx="1622" cy="882" r="22" fill="#e8dcc0"/>
    <circle cx="1560" cy="968" r="24" fill="#c9a15e"/><circle cx="1560" cy="968" r="11" fill="#f0e2c0"/>
    <circle cx="1616" cy="944" r="8" fill="url(#lamp)"/><circle cx="1616" cy="944" r="4" fill="#ffe9b0"/>

    <circle cx="832" cy="1672" r="24" fill="#e8dcc0"/>
    <circle cx="938" cy="1758" r="22" fill="#c9a15e"/><circle cx="938" cy="1758" r="10" fill="#f0e2c0"/>
    <circle cx="906" cy="1690" r="8" fill="url(#lamp)"/><circle cx="906" cy="1690" r="4" fill="#ffe9b0"/>

    <circle cx="1482" cy="1622" r="20" fill="#e8dcc0"/>
    <circle cx="1556" cy="1700" r="18" fill="#c9a15e"/>
  </g>

  <!-- barrels and crates along the walls -->
  <g filter="url(#softSmall)">
    <circle cx="1930" cy="620" r="52" fill="#7a5a3a"/>
    <circle cx="1930" cy="620" r="52" fill="none" stroke="#57402c" stroke-width="8"/>
    <circle cx="1930" cy="620" r="26" fill="none" stroke="#57402c" stroke-width="6"/>
    <circle cx="1930" cy="740" r="44" fill="#7a5a3a"/>
    <circle cx="1930" cy="740" r="44" fill="none" stroke="#57402c" stroke-width="7"/>
    <circle cx="1930" cy="740" r="22" fill="none" stroke="#57402c" stroke-width="5"/>
    <rect x="1880" y="1180" width="110" height="110" rx="8" fill="#8a6a48"/>
    <g stroke="#6a4f36" stroke-width="8">
      <line x1="1880" y1="1180" x2="1990" y2="1290"/>
      <line x1="1990" y1="1180" x2="1880" y2="1290"/>
    </g>
    <rect x="60" y="1420" width="120" height="120" rx="8" fill="#8a6a48"/>
    <g stroke="#6a4f36" stroke-width="8">
      <line x1="60" y1="1420" x2="180" y2="1540"/>
      <line x1="180" y1="1420" x2="60" y2="1540"/>
    </g>
    <circle cx="120" cy="1660" r="50" fill="#7a5a3a"/>
    <circle cx="120" cy="1660" r="50" fill="none" stroke="#57402c" stroke-width="8"/>
    <circle cx="120" cy="1660" r="25" fill="none" stroke="#57402c" stroke-width="6"/>
  </g>

  <!-- hanging lanterns with glow pools -->
  <g>
    <circle cx="700" cy="300" r="110" fill="url(#lamp)"/>
    <rect x="682" y="282" width="36" height="40" rx="6" fill="#3d3128"/>
    <rect x="690" y="290" width="20" height="24" rx="4" fill="#ffdf9e"/>
    <line x1="700" y1="180" x2="700" y2="282" stroke="#3d3128" stroke-width="8"/>
    <circle cx="1360" cy="420" r="96" fill="url(#lamp)"/>
    <rect x="1344" y="404" width="32" height="36" rx="6" fill="#3d3128"/>
    <rect x="1351" y="411" width="18" height="22" rx="4" fill="#ffdf9e"/>
    <line x1="1360" y1="300" x2="1360" y2="404" stroke="#3d3128" stroke-width="8"/>
  </g>

  <!-- entrance: door arc + mat -->
  <path d="M 920 2048 A 300 300 0 0 1 1220 1748" fill="none" stroke="#57402c" stroke-width="10" stroke-dasharray="26 20" opacity="0.8"/>
  <rect x="920" y="1958" width="300" height="90" rx="12" fill="#5f4630"/>
  <rect x="950" y="1974" width="240" height="58" rx="8" fill="#7a5a3a"/>
  <g stroke="#c9a15e" stroke-width="5" fill="none" opacity="0.7">
    <path d="M 980 2003 h 180"/>
  </g>

  <!-- warm grade + vignette -->
  <rect width="2048" height="2048" fill="#e8823a" opacity="0.05" style="mix-blend-mode:overlay"/>
  <rect width="2048" height="2048" fill="url(#vig)"/>
</svg>`;
}

async function rasterizeSvg(browser, svg, size = 2048) {
    const page = await browser.newPage({
        viewport: { width: size, height: size },
        deviceScaleFactor: 1,
    });
    try {
        await page.setContent(
            `<body style="margin:0;padding:0"><div id="art" style="width:${size}px;height:${size}px">${svg}</div></body>`,
            { waitUntil: 'load' }
        );
        return await page.locator('#art').screenshot({ type: 'png' });
    } finally {
        await page.close();
    }
}

// Stylized player portraits for the table hub's combatant-art stage.
const PORTRAIT_STYLES = {
    'sister-cara.png': {
        displayName: 'Sister Cara',
        bgA: '#f5e7c4',
        bgB: '#c9a95e',
        robe: '#2f4a6e',
        robeDark: '#1d3350',
        skin: '#e8c39e',
        head: '#d9c7a0',
        emblem: '#e8b54c',
        headwear: 'hood',
        emblemKind: 'sun',
    },
    'thorin-oakshield.png': {
        displayName: 'Thorin Oakshield',
        bgA: '#cfd6dd',
        bgB: '#7d8a99',
        robe: '#4a3b2a',
        robeDark: '#33261a',
        skin: '#d9b08c',
        head: '#8d99a6',
        emblem: '#b08d4a',
        headwear: 'helm',
        emblemKind: 'shield',
    },
    'aebrelith.png': {
        displayName: 'Aebrelith',
        bgA: '#d9cfe8',
        bgB: '#8a7aa8',
        robe: '#4a3a63',
        robeDark: '#2f2444',
        skin: '#e3c4a4',
        head: '#5f4d80',
        emblem: '#c9c2e8',
        headwear: 'pointedHood',
        emblemKind: 'star',
    },
};

function portraitSvg(file) {
    const s = PORTRAIT_STYLES[file];
    const headwear =
        s.headwear === 'helm'
            ? `<path d="M 178 244 C 178 146, 334 146, 334 244 L 334 260 C 300 246, 212 246, 178 260 Z" fill="${s.head}"/>
  <rect x="248" y="196" width="16" height="88" rx="7" fill="${s.robeDark}"/>
  <path d="M 178 244 L 178 302 L 208 288 L 208 252 Z" fill="${s.head}"/>
  <path d="M 334 244 L 334 302 L 304 288 L 304 252 Z" fill="${s.head}"/>`
            : s.headwear === 'pointedHood'
              ? `<path d="M 256 92 C 152 130, 138 254, 166 318 L 200 292 C 182 232, 198 158, 256 158 C 314 158, 330 232, 312 292 L 346 318 C 374 254, 360 130, 256 92 Z" fill="${s.head}"/>`
              : `<path d="M 256 122 C 150 122, 142 250, 166 316 L 200 292 C 182 232, 198 158, 256 158 C 314 158, 330 232, 312 292 L 346 316 C 370 250, 362 122, 256 122 Z" fill="${s.head}"/>`;
    const emblem =
        s.emblemKind === 'sun'
            ? `<circle cx="256" cy="392" r="24" fill="${s.emblem}"/>
  <g stroke="${s.emblem}" stroke-width="7" stroke-linecap="round">
    <line x1="256" y1="352" x2="256" y2="362"/><line x1="256" y1="422" x2="256" y2="432"/>
    <line x1="216" y1="392" x2="226" y2="392"/><line x1="286" y1="392" x2="296" y2="392"/>
    <line x1="228" y1="364" x2="235" y2="371"/><line x1="277" y1="413" x2="284" y2="420"/>
    <line x1="284" y1="364" x2="277" y2="371"/><line x1="235" y1="413" x2="228" y2="420"/>
  </g>`
            : s.emblemKind === 'shield'
              ? `<circle cx="256" cy="392" r="27" fill="${s.emblem}" stroke="${s.robeDark}" stroke-width="6"/>
  <line x1="256" y1="368" x2="256" y2="416" stroke="${s.robeDark}" stroke-width="6"/>
  <line x1="232" y1="392" x2="280" y2="392" stroke="${s.robeDark}" stroke-width="6"/>`
              : `<path d="M 256 362 L 264 384 L 286 392 L 264 400 L 256 422 L 248 400 L 226 392 L 248 384 Z" fill="${s.emblem}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="bg" cx="50%" cy="38%" r="78%">
      <stop offset="0%" stop-color="${s.bgA}"/>
      <stop offset="100%" stop-color="${s.bgB}"/>
    </radialGradient>
    <linearGradient id="robe" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${s.robe}"/>
      <stop offset="100%" stop-color="${s.robeDark}"/>
    </linearGradient>
    <radialGradient id="vig" cx="50%" cy="45%" r="72%">
      <stop offset="58%" stop-color="#000000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.45"/>
    </radialGradient>
  </defs>
  <rect width="512" height="512" fill="url(#bg)"/>
  <circle cx="256" cy="230" r="152" fill="none" stroke="${s.emblem}" stroke-width="6" opacity="0.3"/>
  <path d="M 96 512 C 110 380, 180 330, 256 330 C 332 330, 402 380, 416 512 Z" fill="url(#robe)"/>
  <path d="M 256 330 C 232 360, 224 420, 226 512 L 286 512 C 288 420, 280 360, 256 330 Z" fill="${s.robeDark}" opacity="0.55"/>
  <ellipse cx="256" cy="238" rx="74" ry="86" fill="${s.skin}"/>
  ${headwear}
  ${emblem}
  <rect x="106" y="430" width="300" height="54" rx="10" fill="#1d1509" opacity="0.72"/>
  <text x="256" y="466" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="27" fill="#f0e2c0" letter-spacing="1">${s.displayName}</text>
  <rect width="512" height="512" fill="url(#vig)"/>
</svg>`;
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

function resolveSoundsRoot() {
    if (process.env.STORAGE_ROOT) {
        return path.join(process.env.STORAGE_ROOT, 'sounds');
    }
    const candidates = [
        path.join(REPO_ROOT, 'storage', 'sounds'),
        path.join(FRONTEND_DIR, 'storage', 'sounds'),
        path.join(REPO_ROOT, 'backend', 'storage', 'sounds'),
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
    }
    return candidates[0];
}

function synthesizeSounds() {
    const root = resolveSoundsRoot();
    const oneshotDir = path.join(root, 'oneshot', SOUND_CATEGORY);
    const loopDir = path.join(root, 'loop', SOUND_CATEGORY);
    if (existsSync(oneshotDir) || existsSync(loopDir)) {
        log('Demo sounds already present; skipping synthesis.');
        return;
    }
    try {
        mkdirSync(oneshotDir, { recursive: true });
        mkdirSync(loopDir, { recursive: true });
        const ffmpeg = (args, out) =>
            execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args, out], {
                stdio: 'ignore',
            });
        ffmpeg(
            [
                '-f', 'lavfi',
                '-i', 'sine=frequency=233:duration=1.4',
                '-af', 'afade=t=out:st=0.9:d=0.5,volume=0.8',
            ],
            path.join(oneshotDir, 'demo-war-horn.mp3')
        );
        ffmpeg(
            [
                '-f', 'lavfi',
                '-i', 'anoisesrc=colour=pink:duration=2.6:amplitude=0.7',
                '-af', 'lowpass=f=260,afade=t=in:st=0:d=0.25,afade=t=out:st=1.8:d=0.8',
            ],
            path.join(oneshotDir, 'demo-distant-thunder.mp3')
        );
        ffmpeg(
            [
                '-f', 'lavfi',
                '-i', 'anoisesrc=colour=white:duration=0.9:amplitude=0.8',
                '-af', 'bandpass=f=1800:width_type=h:w=900,afade=t=out:st=0.4:d=0.5',
            ],
            path.join(oneshotDir, 'demo-dice-roll.mp3')
        );
        ffmpeg(
            [
                '-f', 'lavfi',
                '-i', 'anoisesrc=colour=pink:duration=12:amplitude=0.4',
                '-af', 'lowpass=f=420,volume=0.6',
            ],
            path.join(loopDir, 'demo-tavern-ambience.mp3')
        );
        log(`Synthesized demo sounds under ${root}/{loop,oneshot}/${SOUND_CATEGORY}.`);
    } catch (error) {
        log(`Warning: sound synthesis skipped (${error.message}).`);
    }
}

function demoNotes() {
    return [
        {
            title: 'Session 12 — The Mill Runs Red',
            folder: 'Sessions',
            tags: ['session-12', 'combat'],
            content: [
                '## Recap',
                '',
                'The party confronted **Grimjaw’s hobgoblin crew** at the watermill.',
                '',
                '- Bridge ambush went critical on round 3',
                '- Aebrelith holded the fording with *spike growth*',
                '- The miller’s daughter escaped with the ledger',
                '',
                '| Loot | Carrier |',
                '| --- | --- |',
                '| +1 Warband | Thorin |',
                '| 340 gp | Sister Cara |',
                '',
                '> Next: the crescent moon cult comes collecting.',
            ].join('\n'),
        },
        {
            title: 'Session 11 — Whispers in the Wheat',
            folder: 'Sessions',
            tags: ['session-11'],
            content: [
                'Harvest festival in Phandalin. Three clues about the mill:',
                '',
                '1. A farmer swears the wheel turns **against the water** at night.',
                '2. Children found a sigil carved into the bridge rail.',
                '3. The Droam keeper owes money to *the wrong people*.',
            ].join('\n'),
        },
        {
            title: 'The Phase Spider Lair',
            folder: 'Lore',
            tags: ['lore', 'monster'],
            content: [
                'Phase spiders blink between the ethereal and material plane.',
                '',
                '**Strategy notes:**',
                '',
                '- Count rounds: they retreat when *blink* fails.',
                '- Silvered weapons cut their web immunity.',
                '- Their lair actions warp terrain on initiative 20.',
            ].join('\n'),
        },
        {
            title: 'Darian Frey — Questgiver',
            folder: 'NPCs',
            tags: ['npc', 'phandalin'],
            content: [
                'Owner of the stonehill tavern. Knows everything about the mill.',
                '',
                '- Will pay **50 gp** for proof of the cult’s sigil.',
                '- Hates hobgoblins after the *Raven burning*.',
                '- Secretly her brother works the mill ledger.',
            ].join('\n'),
        },
        {
            title: 'Party Ledger & Promissory Notes',
            folder: null,
            tags: ['loot'],
            content: [
                'Shared funds and IOUs tracked between sessions.',
                '',
                '| Item | gp | Note |',
                '| --- | --- | --- |',
                '| Shared fund | 620 | Sister Cara keeps books |',
                '| IOU — Darian Frey | 50 | Sigil proof pending |',
                '| Scroll of protection | 0 | From the phase spider lair |',
            ].join('\n'),
        },
    ];
}

function demoTavernCatalog() {
    const income = (amount) => ({
        kind: 'fixed_income_gp_per_tenday',
        amount,
    });
    const bonus = (amount) => ({ kind: 'valuation_bonus', amount });
    return [
        { name: 'Yeoryl Ale', group: 'Drinks', purchase_cost_gp: 2, description: 'Dark ale from the village brewer.', effect_json: income(6), sort_order: 1 },
        { name: 'Honey Mead', group: 'Drinks', purchase_cost_gp: 3, description: 'Smooth mead with a floral finish.', effect_json: income(4), sort_order: 2 },
        { name: 'Droam (Whiskey)', group: 'Drinks', purchase_cost_gp: 1, description: 'Harsh, cheap, popular.', effect_json: income(3), sort_order: 3 },
        { name: 'Hearty Stew', group: 'Food', purchase_cost_gp: 2, description: 'Root vegetables and roam meat.', effect_json: income(5), sort_order: 4 },
        { name: 'Roast Boar', group: 'Food', purchase_cost_gp: 4, description: 'Festival centerpiece.', effect_json: income(7), sort_order: 5 },
        { name: 'Fresh Bread', group: 'Food', purchase_cost_gp: 1, description: 'Baked every bellows.', effect_json: income(2), sort_order: 6 },
        { name: 'Room with Board', group: 'Lodging', purchase_cost_gp: 5, description: 'A warm room and morning meal.', effect_json: income(10), sort_order: 7 },
        { name: 'Private Suite', group: 'Lodging', purchase_cost_gp: 12, description: 'For travelers with money to spend.', effect_json: income(18), sort_order: 8 },
        { name: 'Stable & Feed', group: 'Services', purchase_cost_gp: 1, description: 'Safe mounts, fresh hay.', effect_json: income(3), sort_order: 9 },
        { name: 'Laundry Service', group: 'Services', purchase_cost_gp: 2, description: 'Almost nobody notices the stains.', effect_json: income(2), sort_order: 10 },
        { name: 'New Tavern Sign', group: 'Improvements', purchase_cost_gp: 25, setup_days: 3, description: 'A gilded alewife out front.', effect_json: bonus(15), sort_order: 11 },
        { name: 'Taproom Expansion', group: 'Improvements', purchase_cost_gp: 60, setup_days: 7, description: 'Double the tables, double the talk.', effect_json: [income(8), bonus(30)], sort_order: 12 },
    ];
}

function demoScene() {
    // App convention (pointerToTokenPosition): a token on cell (cx, cy)
    // stores {x: cx - 0.5, y: cy - 0.5, useGridCoordinates: true}. The
    // play-area grid is 32x18 cells (set explicitly below so every surface
    // agrees). AoE markers carry useGridCoordinates at the TOP level.
    const tokenAt = (cell) => ({
        x: cell[0] - 0.5,
        y: cell[1] - 0.5,
        useGridCoordinates: true,
    });
    const entry = (name, initiative, isPlayer, hp, initialHP, centerCell, opts = {}) => ({
        id: `readme-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name,
        initiative,
        isPlayer,
        isCurrentTurn: opts.current ?? false,
        hp,
        initialHP,
        isKilled: opts.killed ?? false,
        tokenFootprint: 1,
        mapPosition: tokenAt(centerCell),
        ...(opts.path ? { turnMovementPath: opts.path.map(tokenAt) } : {}),
        ...(opts.portrait
            ? {
                  imagePath: `${PORTRAIT_FOLDER}/${opts.portrait}`,
                  imageSource: 'map',
              }
            : {}),
    });
    const now = Date.now();
    return {
        id: SCENE_ID,
        name: SCENE_NAME,
        folder: MAP_FOLDER,
        sortOrder: 0,
        maps: [
            {
                name: BATTLEFIELD_MAP,
                folder: MAP_FOLDER,
                parentMapKey: null,
                data: {
                    // Shift up so mill, road and bridge fill the play area.
                    position: { x: 0, y: -300 },
                    useGridCoordinates: false,
                    useGridScaling: false,
                    scale: 1,
                    rotation: 0,
                    isHidden: false,
                },
            },
        ],
        activeMapId: `${MAP_FOLDER}/${BATTLEFIELD_MAP}`,
        gridSettings: {
            showGrid: true,
            gridSize: 50,
            gridCellsX: 32,
            gridCellsY: 18,
        },
        initiativeOrder: [
            entry('Sister Cara', 18, true, 19, 27, [15, 16], {
                current: true,
                path: [
                    [12, 17],
                    [13, 17],
                    [14, 16],
                    [15, 16],
                ],
                portrait: 'sister-cara.png',
            }),
            entry('Thorin Oakshield', 16, true, 34, 34, [13, 15], {
                portrait: 'thorin-oakshield.png',
            }),
            entry('Mill Grimjaw', 15, false, 35, 44, [22, 9]),
            entry('Aebrelith', 14, true, 21, 21, [16, 17], {
                portrait: 'aebrelith.png',
            }),
            entry('Hobgoblin Archer', 12, false, 19, 24, [25, 12]),
            entry('Bugbear', 10, false, 0, 42, [18, 14], { killed: true }),
        ],
        showCurrentPlayer: true,
        // History describes exactly what the board shows: Cara advanced and
        // is wounded (healing circle over her), Grimjaw took 9 from Thorin,
        // the Bugbear is dead, combat started at the bridge.
        encounterHistory: [
            { id: 'h5', timestamp: now - 45_000, text: 'Sister Cara advances up the Old Brandy Road toward the bridge' },
            { id: 'h4', timestamp: now - 120_000, text: 'Thorin Oakshield hits Mill Grimjaw for 9 damage' },
            { id: 'h3', timestamp: now - 260_000, text: 'Bugbear is slain — the party drags it off the road' },
            { id: 'h2', timestamp: now - 380_000, text: 'Sister Cara takes 8 damage from a hobgoblin arrow' },
            { id: 'h1', timestamp: now - 500_000, text: 'Combat starts: ambush at the mill bridge' },
        ],
        images: [],
        aoeMarkers: [
            {
                id: 'aoe-fireball',
                shape: 'circle',
                sizeInFeet: 20,
                color: '#f97316',
                position: { x: 23, y: 10 },
                useGridCoordinates: true,
                rotation: 0,
                opacity: 0.45,
                label: 'Fireball',
            },
            {
                id: 'aoe-healing',
                shape: 'circle',
                sizeInFeet: 15,
                color: '#38bdf8',
                position: { x: 14, y: 16 },
                useGridCoordinates: true,
                rotation: 0,
                opacity: 0.4,
                label: 'Healing Word',
            },
        ],
        fogOfWar: [],
        tableDisplay: { autoShowMonsterArt: true, handout: null },
        compass: { visible: true, corner: 'bottom-right', rotation: 0 },
    };
}

async function cleanupDemoData(token) {
    log('Cleaning previous demo artifacts...');
    // Campaign
    try {
        const campaigns = await api('/campaigns/', { token });
        const list = Array.isArray(campaigns) ? campaigns : [];
        for (const campaign of list.filter((c) => c.name === CAMPAIGN_NAME)) {
            await api(`/campaigns/${campaign.id}`, { method: 'DELETE', token });
            log(`  removed campaign "${campaign.name}"`);
        }
    } catch (error) {
        log(`  warning: campaign cleanup skipped (${error.message})`);
    }
    // Scene
    try {
        const data = await api('/scenes/list', { token });
        const scenes = Array.isArray(data) ? data : data.scenes || [];
        for (const scene of scenes) {
            if (scene.id === SCENE_ID || scene.name === SCENE_NAME) {
                await api(`/scenes/${scene.id}`, { method: 'DELETE', token });
                log(`  removed scene "${scene.name}"`);
            }
        }
    } catch (error) {
        log(`  warning: scene cleanup skipped (${error.message})`);
    }
    // Map folder
    try {
        await api(`/maps/folder/${encodeURIComponent(MAP_FOLDER)}`, {
            method: 'DELETE',
            token,
        });
        log(`  removed map folder "${MAP_FOLDER}"`);
    } catch {
        /* folder may not exist */
    }
}

async function seedDemoData(token) {
    const browser = await chromium.launch({ headless: true });
    try {
        log('Generating demo map artwork...');
        const battlefield = await rasterizeSvg(browser, battlefieldSvg(2048));
        const tavern = await rasterizeSvg(browser, tavernInteriorSvg(2048));

        log('Uploading demo maps...');
        for (const [filename, buffer] of [
            [BATTLEFIELD_MAP, battlefield],
            [TAVERN_MAP, tavern],
        ]) {
            const form = new FormData();
            form.append('file', new Blob([buffer], { type: 'image/png' }), filename);
            form.append('folder', MAP_FOLDER);
            await api('/maps/upload', { method: 'POST', token, formData: form });
            log(`  uploaded ${MAP_FOLDER}/${filename} (${Math.round(buffer.length / 1024)} KB)`);
        }

        log('Generating player portraits...');
        for (const portrait of PORTRAITS) {
            const buffer = await rasterizeSvg(
                browser,
                portraitSvg(portrait.file),
                512
            );
            const form = new FormData();
            form.append(
                'file',
                new Blob([buffer], { type: 'image/png' }),
                portrait.file
            );
            form.append('folder', PORTRAIT_FOLDER);
            await api('/maps/upload', { method: 'POST', token, formData: form });
            log(`  uploaded ${PORTRAIT_FOLDER}/${portrait.file}`);
        }
    } finally {
        await browser.close();
    }

    log('Creating demo campaign...');
    const campaign = await api('/campaigns/', {
        method: 'POST',
        token,
        body: {
            name: CAMPAIGN_NAME,
            description:
                'Demo campaign seeded by the README screenshot suite — a sword-coast adventure around a contested watermill.',
            user_ids: [],
        },
    });
    const campaignId = campaign.id;
    log(`  campaign #${campaignId} "${campaign.name}"`);

    log('Seeding diary notes...');
    for (const note of demoNotes()) {
        await api(`/campaigns/${campaignId}/notes`, {
            method: 'POST',
            token,
            body: note,
        });
    }
    log(`  ${demoNotes().length} notes across folders`);

    log('Seeding tavern catalog...');
    try {
        const importResult = await api(`/campaigns/${campaignId}/tavern/catalog-import`, {
            method: 'POST',
            token,
            body: {
                mode: 'replace_all',
                catalog_name: 'Readme Demo Catalog',
                definitions: demoTavernCatalog(),
            },
        });
        const definitions = importResult.bundle?.definitions || [];
        const purchased = ['Yeoryl Ale', 'Hearty Stew', 'Room with Board', 'Stable & Feed', 'New Tavern Sign'];
        let bought = 0;
        for (const name of purchased) {
            const defn = definitions.find((d) => d.name === name);
            if (!defn) continue;
            await api(`/campaigns/${campaignId}/tavern/instances`, {
                method: 'POST',
                token,
                body: { definition_id: defn.id },
            });
            bought += 1;
        }
        await api(`/campaigns/${campaignId}/tavern/advance-days`, {
            method: 'POST',
            token,
            body: { days: 30 },
        });
        // Purchases drive the treasury negative; give the demo a plausible book.
        await api(`/campaigns/${campaignId}/tavern/state`, {
            method: 'PUT',
            token,
            body: { treasury_gp: 145, valuation: 60 },
        });
        log(`  catalog imported; ${bought} options purchased; advanced 30 tendays`);
    } catch (error) {
        log(`  warning: tavern seeding degraded (${error.message})`);
    }

    log('Saving demo scene...');
    const scene = demoScene();
    await api('/scenes/save', { method: 'POST', token, body: scene });
    log(`  scene "${scene.name}" (${SCENE_ID})`);

    log('Setting demo scene as the current scene...');
    await setCurrentScene(token, scene);
    log('  current scene updated');
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

const SHOTS = [
    {
        file: 'screenshot_viewer.png',
        heading: 'Player view (TV / table display)',
        alt: 'Player View',
        caption:
            '*Player-facing map with grid, compass, tokens and AoE markers — intended for a TV or table screen.*',
        url: '/viewer',
        auth: true,
        settle: 2500,
        ready: async (page) =>
            page
                .waitForSelector('img[src*="maps/file"], img[src*="map-tiles"], canvas', {
                    timeout: 15000,
                })
                .catch(() => {}),
    },
    {
        file: 'screenshot_admin.png',
        heading: 'Admin view (DM controls)',
        alt: 'Admin View',
        caption:
            '*Admin UI with initiative, gameboard dock, AoE tools, soundboard, map management, and live preview.*',
        url: '/',
        auth: true,
        dock: { ...DOCK_DEFAULT, showInitiative: true },
        settle: 2500,
        ready: readyGameboard,
    },
    {
        file: 'screenshot_admin_clean.png',
        heading: 'Clean admin interface',
        alt: 'Clean Admin View',
        caption: '*Same view with panels closed: map and grid unobstructed.*',
        url: '/',
        auth: true,
        dock: { ...DOCK_DEFAULT, isCleanLayout: true, showInitiative: false, showMapList: false },
        settle: 2500,
        ready: readyGameboard,
    },
    {
        file: 'screenshot_ini.png',
        heading: 'Initiative tracker',
        alt: 'Initiative Order',
        caption:
            '*Initiative tracker with HP and turn order, plus the encounter history log — exportable as Markdown.*',
        url: '/',
        auth: true,
        dock: { ...DOCK_DEFAULT, showInitiative: true, showMapList: false },
        settle: 1600,
        ready: async (page) => {
            await readyGameboard(page);
            await page
                .getByText('Mill Grimjaw', { exact: false })
                .first()
                .waitFor({ timeout: 10000 })
                .catch(() => {});
            await page
                .locator('button[title="Encounter history"]')
                .first()
                .click({ timeout: 8000 })
                .catch(() => {});
            await page
                .getByText('Encounter history', { exact: false })
                .first()
                .waitFor({ timeout: 8000 })
                .catch(() => {});
        },
    },
    {
        file: 'screenshot_table.png',
        heading: 'Table hub (shared screen)',
        alt: 'Table Hub',
        caption:
            '*The shared table screen: the initiative list beside the current combatant\'s art — exactly what the players see.*',
        url: '/table',
        auth: true,
        settle: 1800,
        ready: async (page) => {
            await page
                .getByText('Initiative', { exact: false })
                .first()
                .waitFor({ timeout: 15000 })
                .catch(() => {});
            await page
                .waitForSelector('img[src*="portraits"]', { timeout: 10000 })
                .catch(() => {});
        },
    },
    {
        file: 'screenshot_map_library.png',
        heading: 'Map library',
        alt: 'Map Library',
        caption:
            '*Map catalog with folders, search and overview thumbnails — uploads are tile-pyramided for 4K pan/zoom.*',
        url: '/',
        auth: true,
        dock: { ...DOCK_DEFAULT, showMapList: true, showInitiative: false },
        settle: 2500,
        ready: async (page) => {
            await readyGameboard(page);
            await page
                .getByText('readme-demo', { exact: false })
                .first()
                .waitFor({ timeout: 10000 })
                .catch(() => {});
        },
    },
    {
        file: 'screenshot_campaigns.png',
        heading: 'Campaign selector',
        alt: 'Campaign Selector',
        caption: '*Campaigns double as diary containers: notes, images and the tavern simulation live behind one card.*',
        url: '/viewer/campaigns',
        auth: true,
        settle: 1200,
        ready: async (page) => {
            await page
                .getByText(CAMPAIGN_NAME, { exact: false })
                .first()
                .waitFor({ timeout: 15000 })
                .catch(() => {});
            // Privacy: mask every campaign name/description except the demo
            // one so real campaigns never appear in the README shot.
            await page
                .evaluate((keepName) => {
                    for (const title of document.querySelectorAll(
                        '[data-slot="card-title"]'
                    )) {
                        const text = (title.textContent || '').trim();
                        if (!text || text.includes(keepName)) continue;
                        title.textContent = '••••••••';
                        const description = title.parentElement?.querySelector(
                            '[data-slot="card-description"]'
                        );
                        if (description) {
                            description.textContent = '•••••••• ••••••••';
                        }
                    }
                }, CAMPAIGN_NAME)
                .catch(() => {});
        },
    },
    {
        file: 'screenshot_diary.png',
        heading: 'Campaign diary',
        alt: 'Campaign Diary',
        caption:
            '*Markdown session notes with folders, tags and instant search — the DM’s campaign memory.*',
        url: '/viewer/campaigns',
        auth: true,
        settle: 1200,
        clickCampaign: true,
        ready: async (page) => {
            await page
                .getByText(CAMPAIGN_NAME, { exact: false })
                .first()
                .waitFor({ timeout: 15000 })
                .catch(() => {});
            await page.getByText(CAMPAIGN_NAME, { exact: false }).first().click();
            await page
                .getByText('Diary Entries', { exact: false })
                .first()
                .waitFor({ timeout: 15000 })
                .catch(() => {});
        },
    },
    {
        file: 'screenshot_tavern.png',
        heading: 'Tavern simulation',
        alt: 'Tavern Simulation',
        caption:
            '*A running tavern: catalog, tenday ledger, valuation and ComfyUI-generated tavern art.*',
        url: '/viewer/campaigns',
        auth: true,
        settle: 1500,
        clickCampaign: true,
        tavernTab: true,
        ready: async (page) => {
            await page
                .getByText(CAMPAIGN_NAME, { exact: false })
                .first()
                .waitFor({ timeout: 15000 })
                .catch(() => {});
            await page.getByText(CAMPAIGN_NAME, { exact: false }).first().click();
            await page.getByRole('tab', { name: 'Tavern' }).first().click();
            await page
                .getByText('Yeoryl Ale', { exact: false })
                .first()
                .waitFor({ timeout: 15000 })
                .catch(() => {});
        },
    },
    {
        file: 'screenshot_soundboard.png',
        heading: 'Soundboard',
        alt: 'Soundboard',
        caption:
            '*Resizable soundboard with favorites, loops and oneshots — synced to the table display.*',
        url: '/',
        auth: true,
        dock: { ...DOCK_DEFAULT, isSoundboardOpen: true, showInitiative: false, showMapList: false },
        settle: 1800,
        ready: async (page) => {
            await readyGameboard(page);
            await page
                .getByText('Soundboard', { exact: false })
                .first()
                .waitFor({ timeout: 10000 })
                .catch(() => {});
        },
    },
    {
        file: 'screenshot_login.png',
        heading: 'Login',
        alt: 'Login',
        caption: '*JWT auth with admin and viewer roles; the viewer gets the player surfaces only.*',
        url: '/login',
        auth: false,
        settle: 800,
        ready: async (page) =>
            page
                .waitForSelector('input[type="password"], form', { timeout: 15000 })
                .catch(() => {}),
    },
];

async function readyGameboard(page) {
    await page
        .waitForSelector('img[src*="maps/file"], img[src*="map-tiles"], canvas', {
            timeout: 15000,
        })
        .catch(() => {});
}

function shotSelected(shot) {
    if (!ONLY) return true;
    const stem = shot.file.replace(/^screenshot_/, '').replace(/\.png$/, '');
    return ONLY.includes(stem) || ONLY.includes(shot.file.toLowerCase());
}

async function captureShot(browser, shot, auth) {
    const context = await browser.newContext({
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
        colorScheme: THEME === 'dark' ? 'dark' : 'light',
    });
    try {
        if (THEME === 'dark') {
            // next-themes persists the explicit choice under "theme"; setting it
            // before hydration avoids a light first paint.
            await context.addInitScript(() => {
                try {
                    window.localStorage.setItem('theme', 'dark');
                } catch {
                    /* storage unavailable */
                }
            });
        }
        if (shot.auth && auth) {
            await context.addInitScript(
                ({ token, user }) => {
                    window.localStorage.setItem('auth_token', token);
                    window.localStorage.setItem('auth_user', JSON.stringify(user));
                },
                { token: auth.token, user: auth.user }
            );
        }
        if (shot.dock) {
            await context.addCookies([
                {
                    name: 'spelltable_dock',
                    value: encodeURIComponent(JSON.stringify(shot.dock)),
                    url: BASE_URL,
                },
            ]);
        }
        const page = await context.newPage();
        await page.goto(`${BASE_URL}${shot.url}`, {
            waitUntil: 'domcontentloaded',
            timeout: 30000,
        });
        await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
        await shot.ready(page);
        await page.waitForTimeout(shot.settle);
        const outPath = path.join(OUT_DIR, shot.file);
        await page.screenshot({
            path: outPath,
            animations: 'disabled',
            caret: 'hide',
        });
        return outPath;
    } finally {
        await context.close();
    }
}

// ---------------------------------------------------------------------------
// README block
// ---------------------------------------------------------------------------

const MARKER_START = '<!-- readme-screenshots:start -->';
const MARKER_END = '<!-- readme-screenshots:end -->';

async function updateReadme(capturedShots) {
    let readme;
    try {
        readme = await readFile(README_PATH, 'utf8');
    } catch {
        log('README.md not found; skipping README update.');
        return;
    }
    const start = readme.indexOf(MARKER_START);
    const end = readme.indexOf(MARKER_END);
    if (start === -1 || end === -1 || end < start) {
        log('README markers not found; skipping README update.');
        return;
    }
    const block = capturedShots
        .map(
            (shot) =>
                `### ${shot.heading}\n\n![${shot.alt}](screenshots/${shot.file})\n\n${shot.caption}`
        )
        .join('\n\n');
    const next =
        readme.slice(0, start + MARKER_START.length) +
        '\n' +
        block +
        '\n' +
        readme.slice(end);
    await writeFile(README_PATH, next, 'utf8');
    log(`README screenshot block updated (${capturedShots.length} shots).`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
    await mkdir(OUT_DIR, { recursive: true });
    await healthCheck({ checkFrontend: !SELF_HOST_FRONTEND });

    if (SELF_HOST_FRONTEND && !hasFlag('clean')) {
        if (!(await isPortFree(FRONTEND_PORT))) {
            throw new Error(
                `Port ${FRONTEND_PORT} is busy — free it, set CAPTURE_FRONTEND_PORT, or use --external.`
            );
        }
        captureServerChild = startCaptureServer();
        log(
            `Starting capture frontend on ${BASE_URL} (dev indicator hidden)...`
        );
        await waitForServer(BASE_URL);
        await warmupFrontend();
        log('Capture frontend ready.');
    }

    try {
        const auth = await login();

        const originalScene = await getCurrentScene(auth.token);
        if (originalScene) {
            log(
                `Remembered current scene "${originalScene.name}" for restore.`
            );
        }

        if (hasFlag('clean')) {
            await cleanupDemoData(auth.token);
            log('Demo artifacts removed. Current scene untouched.');
            return;
        }

        await cleanupDemoData(auth.token);
        await seedDemoData(auth.token);
        synthesizeSounds();

        const browser = await chromium.launch({ headless: true });
        const results = [];
        try {
            const selected = SHOTS.filter(shotSelected);
            log(`Capturing ${selected.length} screenshot(s) [theme: ${THEME}]...`);
            for (let i = 0; i < selected.length; i += 1) {
                const shot = selected[i];
                step(i + 1, selected.length, shot.file);
                try {
                    const outPath = await captureShot(browser, shot, auth);
                    const { size } = await statSafe(outPath);
                    results.push({ shot, ok: true, size });
                    log(`  ok (${(size / 1024 / 1024).toFixed(2)} MB)`);
                } catch (error) {
                    results.push({ shot, ok: false, error });
                    log(`  FAILED: ${error.message}`);
                }
            }
        } finally {
            await browser.close();
        }

        // Restore the user's previous current scene.
        if (originalScene) {
            try {
                await setCurrentScene(auth.token, originalScene);
                log('Restored previous current scene.');
            } catch (error) {
                log(`Warning: could not restore current scene (${error.message}).`);
            }
        }

        const captured = results.filter((r) => r.ok);
        if (!hasFlag('no-readme') && captured.length > 0) {
            const ordered = SHOTS.filter((s) =>
                captured.some((r) => r.shot.file === s.file)
            );
            await updateReadme(ordered);
        }

        const failed = results.filter((r) => !r.ok);
        log('');
        log(`Done: ${captured.length} captured, ${failed.length} failed.`);
        if (failed.length > 0) {
            process.exitCode = 1;
        }
    } finally {
        stopCaptureServer(captureServerChild);
    }
}

async function statSafe(filePath) {
    const { stat } = await import('node:fs/promises');
    return stat(filePath);
}

main().catch((error) => {
    console.error(`\ncapture-readme-screenshots failed: ${error.message}`);
    process.exitCode = 1;
});