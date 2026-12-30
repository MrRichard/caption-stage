// Caption Stage - Electron main process.
// Owns all state (transcript, lexicon, world map, settings) and pushes it to
// the operator window (your laptop) and the stage display (the big screen).
const { app, BrowserWindow, ipcMain, screen, shell, globalShortcut, session } = require('electron');
const fs = require('fs');
const path = require('path');

const { ROOT, loadDotEnv, argValue, portableHome, resolveDataDir, Settings } = require('./config');
const { TranscriptStore } = require('./transcript-store');
const { SessionLog } = require('./session-log');
const { Lexicon } = require('./lexicon');
const { WorldState } = require('./world-state');
const { RecorderGate } = require('./recorder-gate');
const { Secrets } = require('./secrets');
const { createEngine, listEngines } = require('./engines');
const { connectionHealth, failureReason } = require('./health');
const { shutdownWhisperServer, locateWhisper } = require('./engines/whisper');
const { setupWhisper, pickBuild, MODELS, DEFAULT_MODEL } = require('./whisper-setup');

// Running from a USB drive? Keep everything (key, data, Chromium cache) on the drive.
const PORTABLE = portableHome(app);
if (PORTABLE) {
  loadDotEnv(path.join(PORTABLE, '.env'));
  app.setPath('userData', path.join(PORTABLE, 'data', '.app-cache'));
}
loadDotEnv();

const RENDERER = path.join(ROOT, 'src', 'renderer');
const PRELOAD = path.join(__dirname, 'preload.js');

let dataDir, settings, store, log, lexicon, world, gate, secrets;
let engine = null;
let engineName = null;
let engineStatus = { state: 'idle', detail: '' };
let speakerOverride = null;
let failedOverFrom = null;
let lastLoggedError = null;   // cloud engine we fell back from, if any
let displayClearedAt = 0;
let operatorWin = null;
let displayWin = null;
let mapWin = null;

// ---------------------------------------------------------------- helpers

const broadcast = (ch, data) => {
  for (const w of [operatorWin, displayWin]) if (w && !w.isDestroyed()) w.webContents.send(ch, data);
};
const sendTo = (w, ch, data) => w && !w.isDestroyed() && w.webContents.send(ch, data);
const toOperator = (ch, data) => sendTo(operatorWin, ch, data);
const toMap = (ch, data) => sendTo(mapWin, ch, data);

const speakerName = (label) => settings.get().speakers[label]?.name || (label ? `Speaker ${label}` : 'Unknown');

function lexiconPath() {
  const custom = settings.get().lexiconFile;
  if (custom && fs.existsSync(custom)) return custom;
  const file = path.join(dataDir, 'lexicon.yaml');
  if (!fs.existsSync(file)) fs.writeFileSync(file, fs.readFileSync(path.join(dataDir, 'lexicon.example.yaml')));
  return file;
}

function loadLexicon() {
  const file = lexiconPath();
  try {
    lexicon = new Lexicon().load(file);
    lexicon.resolve = resolveSharedName;
    toOperator('lexicon:loaded', lexicon.summary());
    if (displayWin) broadcast('display:settings', displayPayload());
    if (mapWin) { toMap('map:settings', mapSettingsPayload()); toMap('world:change', { graph: graph() }); }
  } catch (err) {
    lexicon = lexicon || new Lexicon();
    toOperator('app:toast', { level: 'error', text: `Lexicon error: ${err.message}` });
  }
  // Pick up edits while the app is running.
  fs.unwatchFile(file);
  let t;
  fs.watchFile(file, { interval: 1000 }, () => {
    clearTimeout(t);
    t = setTimeout(() => {
      loadLexicon();
      restartEngine(); // new vocabulary is sent when the stream (re)opens
      toOperator('app:toast', { level: 'info', text: 'Lexicon reloaded' });
    }, 300);
  });
}

/**
 * A name matches several entities (two people called Hora): prefer the one in
 * the region we're currently in, then whoever was mentioned most recently.
 * The operator can switch it per caption.
 */
function resolveSharedName(candidates) {
  const here = world?.data.location.id ? lexicon.regionOf(world.data.location.id) : null;
  const local = here && candidates.filter((id) => lexicon.regionOf(id) === here);
  const pool = local && local.length ? local : candidates;
  const seen = world?.data.entities || {};
  return [...pool].sort((a, b) => (seen[b]?.lastSeen || 0) - (seen[a]?.lastSeen || 0))[0];
}

function graph() {
  return world.graph(lexicon);
}

// ---------------------------------------------------------------- lexicon -> segment

/** Run the lexicon over a segment's text and feed new mentions to the world map. */
function enrichSegment(seg, { operatorEdit = false } = {}) {
  const s = settings.get();
  const r = lexicon.process(seg.text, operatorEdit
    ? { autoThreshold: 1, suggestThreshold: s.suggestThreshold }
    : { autoThreshold: s.autoCorrectThreshold, suggestThreshold: s.suggestThreshold });
  // Never rewrite what the operator typed; only re-detect names in it.
  if (!operatorEdit) {
    seg.text = r.text;
    seg.corrections = r.corrections;
  }
  const mentions = operatorEdit ? lexicon.findMentions(seg.text).map((m) => ({ entityId: m.entityId, start: m.start, end: m.end, ...(m.candidates.length > 1 ? { candidates: m.candidates } : {}) })) : r.mentions;
  seg.mentions = mentions;
  seg.suggestions = operatorEdit ? [] : r.suggestions;

  const before = new Set(seg.mentionedIds || []);
  const fresh = mentions.map((m) => m.entityId).filter((id) => !before.has(id));
  if (fresh.length) {
    world.record(fresh, log.id, lexicon, lexicon.arrivalPlace(seg.text, mentions));
    seg.mentionedIds = [...before, ...fresh];
  }
}

const logSeg = (type, seg) => log.write(type, { segment: seg });

// ---------------------------------------------------------------- engine

function engineOptions() {
  return {
    terms: lexicon.terms(),
    contextText: lexicon.contextText,
    diarize: true,
    compressAudio: settings.get().compressAudio,
    maxChars: settings.get().display.maxCharsPerCard,
    whisper: settings.get().whisper,
    // Where to look for whisper/ (whisper-server + models): next to the source in
    // development; in the data folder or next to the installed app otherwise.
    searchDirs: [PORTABLE, ROOT, dataDir, process.resourcesPath, path.dirname(app.getPath('exe'))].filter(Boolean),
  };
}

function setEngine(name) {
  if (engine) {
    engine.removeAllListeners();
    engine.close().catch(() => {});
  }
  engine = null;
  engineName = name;
  try {
    engine = createEngine(name, engineOptions());
  } catch (err) {
    engineStatus = { state: 'error', detail: err.message };
    toOperator('engine:status', { name, ...engineStatus });
    gate.setEngine(null);
    return;
  }
  engine.on('status', (st) => {
    engineStatus = st;
    toOperator('engine:status', { name, ...st });
    if (st.state === 'error' && st.detail !== lastLoggedError) log.write('engine.error', { detail: st.detail });
    lastLoggedError = st.state === 'error' ? st.detail : null;
    if (st.state === 'open') log.write('engine.open', { engine: name });
    if (st.state === 'closed') log.write('engine.closed', { engine: name, detail: st.detail, whileTalking: gate.sending });
    updateHealth();
  });
  engine.on('partial', ({ text, stable, speaker }) => {
    store.updateLive(text, speakerOverride ?? speaker, stable);
  });
  engine.on('final', ({ text, speaker }) => {
    const seg = store.finalize(text, speakerOverride ?? speaker, (s) => enrichSegment(s));
    if (seg) logSeg('segment.final', seg);
  });
  engineStatus = { state: 'idle', detail: '' };
  toOperator('engine:status', { name, ...engineStatus });
  gate.setEngine(engine);
  if (name === 'mock') engine.connect();
}

function restartEngine() {
  if (engineName) setEngine(engineName);
}

// ---------------------------------------------------------------- failover
// While you're talking, if the cloud engine errors, can't connect, or stops
// replying for `stallSeconds`, switch to the fallback engine (local Whisper)
// and hand it the audio that hadn't been captioned yet.
let health = { level: 'off', lagMs: null, text: '' };
function updateHealth() {
  const next = connectionHealth({
    engineName,
    state: engine ? engine.state : engineStatus.state,
    lagMs: engine ? engine.lagMs() : null,
    sending: gate.sending,
  });
  if (next.level !== health.level) log.write('engine.health', { engine: engineName, level: next.level, lagMs: next.lagMs });
  if (next.text !== health.text || next.level !== health.level) toOperator('engine:health', next);
  health = next;
}

function watchdog() {
  updateHealth();
  const s = settings.get();
  const fallback = s.fallbackEngine;
  if (!fallback || engineName === fallback || engineName === 'mock' ) return;
  const reason = failureReason({ engine, detail: engineStatus.detail, stallSeconds: s.stallSeconds, sending: gate.sending });
  if (reason) failover(fallback, reason);
}

function failover(fallback, reason) {
  const from = engineName;
  const pending = engine ? engine.takeUnconfirmedAudio() : [];
  log.write('engine.failover', { from, to: fallback, reason });
  setEngine(fallback);
  failedOverFrom = from;
  if (engine) {
    if (!engine.isActive) engine.connect().catch(() => {});
    for (const buf of pending) engine.sendAudio(buf);
  }
  toOperator('engine:failover', { from, to: fallback, reason });
}

// ---------------------------------------------------------------- windows

function pickStageDisplay() {
  const all = screen.getAllDisplays();
  const wanted = settings.get().displayId;
  return all.find((d) => d.id === wanted)
    || all.find((d) => d.id !== screen.getPrimaryDisplay().id)
    || screen.getPrimaryDisplay();
}

function createOperatorWindow() {
  operatorWin = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Caption Stage - Operator',
    backgroundColor: '#14161a',
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  operatorWin.loadFile(path.join(RENDERER, 'operator', 'index.html'));
  operatorWin.on('closed', () => {
    operatorWin = null;
    app.quit();
  });
}

function stageWindow(page, title, rect, { fullscreen = false, frame = true } = {}) {
  const win = new BrowserWindow({
    ...rect,
    title,
    frame,
    fullscreen,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(RENDERER, page, 'index.html'));
  // F11 toggles fullscreen on whichever stage window has focus.
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') win.setFullScreen(!win.isFullScreen());
  });
  return win;
}

const isExternal = (d) => d.id !== screen.getPrimaryDisplay().id;

/** A window-sized rect on the main screen for testing without a second monitor. */
function testRect(d, offset = 0) {
  const a = d.workArea;
  return { x: a.x + 60 + offset, y: a.y + 60 + offset, width: Math.round(a.width * 0.6), height: Math.round(a.height * 0.6) };
}

/**
 * (Re)build the audience-facing windows for the current layout.
 *   split:    captions | map side by side on the stage screen (great for one wide screen)
 *   separate: captions on the stage screen, map on its own screen
 * On an external screen windows fill it edge to edge; on your main screen they
 * open as normal windows so you can test.
 */
function layoutStageWindows() {
  for (const w of [displayWin, mapWin]) if (w && !w.isDestroyed()) w.destroy();
  displayWin = mapWin = null;

  const s = settings.get();
  const d = pickStageDisplay();
  const ext = isExternal(d);

  if (s.map.enabled && s.map.layout === 'split') {
    const area = ext ? d.bounds : d.workArea;
    const h = ext ? area.height : Math.round(area.height * 0.7);
    const y = ext ? area.y : area.y + area.height - h;
    const wCap = Math.round(area.width * s.map.splitRatio);
    displayWin = stageWindow('display', 'Caption Stage - Display', { x: area.x, y, width: wCap, height: h }, { frame: !ext });
    mapWin = stageWindow('map', 'Caption Stage - Map', { x: area.x + wCap, y, width: area.width - wCap, height: h }, { frame: !ext });
  } else {
    displayWin = stageWindow('display', 'Caption Stage - Display', ext ? d.bounds : testRect(d),
      { fullscreen: ext && s.displayFullscreen });
    if (s.map.enabled) {
      const all = screen.getAllDisplays();
      const md = all.find((x) => x.id === s.map.displayId)
        || all.find((x) => x.id !== d.id && isExternal(x))
        || d;
      const mext = isExternal(md) && md.id !== d.id;
      mapWin = stageWindow('map', 'Caption Stage - Map', mext ? md.bounds : testRect(md, 60), { fullscreen: mext });
    }
  }
  displayWin.on('closed', () => { displayWin = null; });
  mapWin?.on('closed', () => { mapWin = null; });
  operatorWin?.focus();
}

function moveDisplay(displayId) {
  settings.patch({ displayId });
  layoutStageWindows();
}

const mapLayoutFile = () => path.join(dataDir, 'map-layout.json');
function mapPositions() {
  try { return JSON.parse(fs.readFileSync(mapLayoutFile(), 'utf8')); } catch { return {}; }
}
function mapSettingsPayload() {
  return { ...settings.get().map, types: lexicon.types };
}

function displayList() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: `${i + 1}: ${d.size.width}x${d.size.height}${d.id === primary ? ' (main)' : ''}`,
  }));
}

function displayPayload() {
  return {
    display: settings.get().display,
    speakers: settings.get().speakers,
    types: lexicon.types,
    entityTypes: Object.fromEntries(lexicon.entities.map((e) => [e.id, e.type])),
    clearedAt: displayClearedAt,
  };
}

// ---------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.handle('app:init', () => ({
    settings: settings.get(),
    engines: listEngines(),
    engine: { name: engineName, ...engineStatus },
    failedOverFrom,
    health,
    lexicon: lexicon.summary(),
    segments: store.list(),
    sessionId: log.id,
    displays: displayList(),
    gate: gate.state(),
    speakerOverride,
    world: graph(),
    dataDir,
  }));

  ipcMain.handle('display:init', () => ({ ...displayPayload(), segments: store.list(60) }));

  // Audio from the operator window's microphone (Int16 PCM, 16 kHz mono).
  ipcMain.on('audio:chunk', (_e, data) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data instanceof ArrayBuffer ? data : data.buffer);
    gate.audio(buf);
  });

  ipcMain.handle('gate:ptt', (_e, down) => gate.setPtt(down));
  ipcMain.handle('gate:lock', (_e, on) => gate.setLocked(on));

  ipcMain.handle('seg:edit', (_e, { id, text }) => {
    const seg = store.get(id);
    if (!seg) return;
    seg.text = text.trim();
    seg.edited = true;
    if (!seg.text) { store.remove(id); log.write('segment.delete', { id }); return; }
    enrichSegment(seg, { operatorEdit: true });
    store.patch(id, {});
    logSeg('segment.edit', seg);
  });

  ipcMain.handle('seg:accept', (_e, { id, suggestionId }) => {
    const seg = store.get(id);
    const sg = seg?.suggestions.find((s) => s.id === suggestionId);
    if (!sg) return;
    seg.text = seg.text.slice(0, sg.start) + sg.term + seg.text.slice(sg.end);
    seg.edited = true;
    const rest = seg.suggestions.filter((s) => s.id !== suggestionId);
    enrichSegment(seg, { operatorEdit: true });
    // Shift remaining suggestions that sit after the replaced span.
    const delta = sg.term.length - (sg.end - sg.start);
    seg.suggestions = rest.map((s) => (s.start >= sg.end ? { ...s, start: s.start + delta, end: s.end + delta } : s));
    store.patch(id, {});
    logSeg('segment.edit', seg);
  });

  ipcMain.handle('seg:dismiss', (_e, { id, suggestionId }) => {
    const seg = store.get(id);
    const sg = seg?.suggestions.find((s) => s.id === suggestionId);
    if (!sg) return;
    lexicon.ignore(sg.heard, sg.entityId);
    store.patch(id, { suggestions: seg.suggestions.filter((s) => s.id !== suggestionId) });
  });

  ipcMain.handle('seg:speaker', (_e, { id, speaker }) => {
    const seg = store.patch(id, { speaker });
    if (seg) logSeg('segment.edit', seg);
  });
  ipcMain.handle('seg:hide', (_e, { id, hidden }) => store.patch(id, { hidden }));
  ipcMain.handle('seg:delete', (_e, { id }) => { store.remove(id); log.write('segment.delete', { id }); });

  ipcMain.handle('speaker:override', (_e, label) => {
    speakerOverride = label || null;
    toOperator('speaker:override', speakerOverride);
  });

  ipcMain.handle('settings:patch', (_e, partial) => {
    const s = settings.patch(partial);
    if (partial.display || partial.speakers) broadcast('display:settings', displayPayload());
    if (partial.display?.maxCharsPerCard && engine) engine.assembler.maxChars = s.display.maxCharsPerCard;
    if (partial.map) {
      const relayout = ['enabled', 'layout', 'displayId', 'splitRatio'].some((k) => k in partial.map);
      if (relayout) layoutStageWindows();
      else toMap('map:settings', mapSettingsPayload());
    }
    return s;
  });

  ipcMain.handle('display:clear', () => {
    displayClearedAt = Date.now();
    broadcast('display:settings', displayPayload());
  });
  ipcMain.handle('display:move', (_e, displayId) => moveDisplay(displayId));
  ipcMain.handle('display:fullscreen', (_e, on) => {
    settings.patch({ displayFullscreen: !!on });
    displayWin?.setFullScreen(!!on);
  });
  ipcMain.handle('display:show', () => layoutStageWindows());

  ipcMain.handle('map:init', () => ({ graph: graph(), types: lexicon.types, positions: mapPositions(), settings: settings.get().map }));
  ipcMain.on('map:positions', (_e, pos) => {
    fs.writeFile(mapLayoutFile(), JSON.stringify({ ...mapPositions(), ...pos }), () => {});
  });
  ipcMain.handle('map:relayout', () => {
    try { fs.unlinkSync(mapLayoutFile()); } catch {}
    toMap('map:relayout');
  });

  ipcMain.handle('engine:keys', () => secrets.status());
  ipcMain.handle('engine:setKey', (_e, { engine: name, key }) => {
    secrets.set(name, key);
    if (engineName === name) restartEngine();
    return secrets.status();
  });

  // Offline engine first-run setup (whisper/ is never shipped in the installer).
  const whisperDest = () => PORTABLE || (app.isPackaged ? dataDir : ROOT);
  let whisperSetupRunning = null;
  ipcMain.handle('engine:whisperStatus', () => {
    const { exe, model } = locateWhisper(engineOptions().searchDirs, settings.get().whisper);
    let build = null;
    try { build = pickBuild('auto'); } catch (err) { build = { error: err.message }; }
    return { installed: !!(exe && model), exe, model, running: !!whisperSetupRunning, build,
      models: Object.entries(MODELS).map(([id, m]) => ({ id, size: m.size })), defaultModel: DEFAULT_MODEL };
  });
  ipcMain.handle('engine:whisperSetup', async (_e, { model, variant } = {}) => {
    if (whisperSetupRunning) return whisperSetupRunning;
    whisperSetupRunning = setupWhisper({
      dest: whisperDest(), model: model || DEFAULT_MODEL, variant: variant || 'auto',
      log: (message) => toOperator('engine:whisperProgress', { message }),
      onProgress: (p) => toOperator('engine:whisperProgress', p),
    }).then((r) => {
      if (engineName === 'whisper') restartEngine();
      return { ok: true, ...r };
    }).catch((err) => ({ ok: false, error: err.message }))
      .finally(() => { whisperSetupRunning = null; });
    return whisperSetupRunning;
  });

  ipcMain.handle('engine:switch', (_e, name) => {
    log.write('engine.switch', { from: engineName, to: name });
    settings.patch({ engine: name });
    failedOverFrom = null;
    setEngine(name);
  });

  ipcMain.handle('lexicon:reload', () => { loadLexicon(); restartEngine(); return lexicon.summary(); });
  ipcMain.handle('lexicon:open', () => shell.openPath(lexicon.file));

  ipcMain.handle('session:new', () => {
    gate.setLocked(false);
    gate.setPtt(false);
    restartEngine();
    store.reset();
    displayClearedAt = Date.now();
    const id = log.start({ engine: engineName, lexicon: lexicon.file });
    broadcast('display:settings', displayPayload());
    return id;
  });
  ipcMain.handle('sessions:list', () => log.list());
  ipcMain.handle('sessions:export', (_e, id) => {
    const file = log.exportText(id || log.id, speakerName);
    shell.showItemInFolder(file);
    return file;
  });
  ipcMain.handle('sessions:folder', () => shell.openPath(log.dir));

  ipcMain.handle('world:graph', () => graph());
  ipcMain.handle('world:location', (_e, id) => world.setLocation(id || null));
  ipcMain.handle('world:reject', (_e, { from, to }) => { world.reject(from, to); log.write('world.reject', { from, to }); });
  ipcMain.handle('world:restore', () => world.restoreRejected());

  // Operator picks which entity a shared name meant in one caption.
  ipcMain.handle('seg:resolve', (_e, { id, start, entityId }) => {
    const seg = store.get(id);
    const m = seg?.mentions.find((x) => x.start === start);
    if (!m) return;
    m.entityId = entityId;
    if (!(seg.mentionedIds || []).includes(entityId)) {
      world.record([entityId], log.id, lexicon);
      seg.mentionedIds = [...(seg.mentionedIds || []), entityId];
    }
    store.patch(id, {});
    logSeg('segment.edit', seg);
  });
  ipcMain.handle('world:reset', () => { world.reset(); return graph(); });
}

// ---------------------------------------------------------------- startup

app.whenReady().then(() => {
  dataDir = resolveDataDir(app, PORTABLE);
  const example = path.join(ROOT, 'data', 'lexicon.example.yaml');
  // Keep the bundled example current (read/write rather than copy: works from inside app.asar).
  if (fs.existsSync(example) && path.resolve(example) !== path.resolve(dataDir, 'lexicon.example.yaml')) {
    fs.writeFileSync(path.join(dataDir, 'lexicon.example.yaml'), fs.readFileSync(example));
  }

  settings = new Settings(dataDir);
  secrets = new Secrets(dataDir, PORTABLE ? path.join(PORTABLE, '.env') : null);
  secrets.apply();
  store = new TranscriptStore();
  log = new SessionLog(dataDir);
  world = new WorldState(dataDir);
  gate = new RecorderGate(() => settings.get());
  loadLexicon();

  // Microphone permission for our own windows only.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));

  store.on('upsert', (seg) => broadcast('seg:upsert', seg));
  store.on('remove', (id) => broadcast('seg:remove', id));
  store.on('reset', () => broadcast('seg:reset'));
  world.on('change', (ch) => {
    const payload = { ...ch, graph: graph() };
    toOperator('world:change', payload);
    toMap('world:change', payload);
  });
  gate.on('change', (st) => {
    broadcast('gate:state', st);
    log.write('gate', st);
  });

  registerIpc();
  setInterval(watchdog, 1000);
  const startEngine = argValue('engine') || process.env.ENGINE || settings.get().engine;
  log.start({ engine: startEngine, lexicon: lexicon.file });

  createOperatorWindow();
  layoutStageWindows();
  setEngine(startEngine);

  // Works even when another app has focus.
  globalShortcut.register('CommandOrControl+Shift+L', () => gate.setLocked(!gate.locked));
  globalShortcut.register('CommandOrControl+Shift+B', () => {
    const d = settings.patch({ display: { blackout: !settings.get().display.blackout } }).display;
    broadcast('display:settings', displayPayload());
    toOperator('app:toast', { level: 'info', text: d.blackout ? 'Display blacked out' : 'Display visible' });
  });

  const selftestDir = argValue('selftest');
  if (selftestDir) {
    require('./selftest').runSelfTest({
      app, dir: path.resolve(selftestDir), gate, store,
      getWindows: () => ({ operator: operatorWin, display: displayWin, map: mapWin }),
    });
  }

  // Screens plugged in or removed: refresh the list and re-place the stage windows.
  const screensChanged = () => { toOperator('display:list', displayList()); layoutStageWindows(); };
  screen.on('display-added', screensChanged);
  screen.on('display-removed', screensChanged);
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  gate?.dispose();
  world?.saveNow();
  log?.write('session.end');
  engine?.close().catch(() => {});
  shutdownWhisperServer();
});

app.on('window-all-closed', () => app.quit());
