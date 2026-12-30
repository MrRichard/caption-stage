// Loads .env, resolves the data directory, and persists runtime settings.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

function loadDotEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

function argValue(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const DEFAULT_SETTINGS = {
  engine: 'soniox',
  micDeviceId: 'default',
  displayId: null,          // electron display id for the caption screen
  displayFullscreen: true,
  // How recording behaves when the engine connection is idle.
  idleDisconnectSec: 90,    // close the cloud stream after this long with the mic gated
  prerollMs: 400,           // audio kept from just before you press push-to-talk
  hangoverMs: 350,          // audio still sent after you release push-to-talk
  // Lexicon matching
  autoCorrectThreshold: 0.92, // fuzzy score at which near-misses are corrected without asking (1 = off)
  suggestThreshold: 0.74,     // fuzzy score at which a correction is suggested to the operator
  // Display look
  display: {
    fontScale: 1,
    showSpeakers: true,
    showInterim: true,
    highlight: true,
    tilt: false,
    blackout: false,
    maxCharsPerCard: 240,
  },
  // Mind-map screen
  map: {
    enabled: true,
    layout: 'split',       // split = captions + map side by side on the stage screen; separate = map on its own screen
    displayId: null,       // for layout "separate"
    splitRatio: 0.5,       // share of the width given to captions in split layout
    showHinted: false,     // show not-yet-discussed neighbours as faint "?" nodes
    highlightMinutes: 5,   // most recently mentioned person stays spotlighted this long
    floatingMinutes: 10,   // place-less things (concepts, groups) stay on screen this long after a mention
  },
  // Fallback when the cloud is unreachable or stalls
  fallbackEngine: 'whisper', // engine to switch to automatically (null = never)
  compressAudio: true,       // send Opus (~24 kbps) instead of raw audio (256 kbps) to Soniox
  stallSeconds: 8,           // no reply from the cloud for this long while talking = stalled
  whisper: {
    serverExe: '',           // path to whisper-server.exe (auto-detected under ./whisper if empty)
    model: '',               // path to a ggml model .bin (auto-detected under ./whisper/models if empty)
    port: 8178,
    threads: 4,
    autoStart: true,         // launch whisper-server when the engine is needed
  },
  // Speaker labels from the engine ("1", "2", ...) -> display name/colour
  speakers: {
    '1': { name: 'Speaker 1', color: '#ffffff' },
    '2': { name: 'Speaker 2', color: '#a0e7ff' },
    '3': { name: 'Speaker 3', color: '#ffd6a5' },
    '4': { name: 'Speaker 4', color: '#caffbf' },
  },
};

function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return extra ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    out[k] = base && typeof base[k] === 'object' && !Array.isArray(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

class Settings {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'settings.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    this.value = deepMerge(DEFAULT_SETTINGS, saved);
  }
  get() { return this.value; }
  patch(partial) {
    this.value = deepMerge(this.value, partial);
    this.save();
    return this.value;
  }
  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.value, null, 2));
  }
}

/**
 * Portable mode: the packaged app runs from a folder (e.g. a USB drive) that has
 * a `data` folder next to the program. Then .env, the lexicon, logs, settings
 * and even Electron's cache live on the drive and nothing stays on the host PC.
 * Returns that folder, or null when installed normally.
 */
function portableHome(app) {
  if (!app.isPackaged) return null;
  const home = process.env.PORTABLE_EXECUTABLE_DIR        // Windows portable .exe (unpacks to temp)
    || (process.env.APPIMAGE && path.dirname(process.env.APPIMAGE)) // Linux AppImage
    || path.dirname(app.getPath('exe'));                   // unpacked folder
  return fs.existsSync(path.join(home, 'data')) ? home : null;
}

function resolveDataDir(app, portable = null) {
  const dir = process.env.DATA_DIR
    || (portable ? path.join(portable, 'data')
      : app.isPackaged ? path.join(app.getPath('userData'), 'data') : path.join(ROOT, 'data'));
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  return dir;
}

module.exports = { ROOT, loadDotEnv, argValue, portableHome, resolveDataDir, Settings };
