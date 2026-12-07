// Headless-ish smoke test: `electron . --engine=mock --selftest=<dir>`
// Locks recording open, lets the mock engine talk, saves PNGs of both windows
// plus a JSON summary of the transcript, then quits.
const fs = require('fs');
const path = require('path');

function runSelfTest({ app, dir, getWindows, gate, store }) {
  fs.mkdirSync(dir, { recursive: true });
  const shots = [6000, 14000, 24000];
  const errors = [];
  for (const w of Object.values(getWindows())) {
    w?.webContents.on('console-message', (e) => {
      const level = e.level ?? e.params?.level;
      if (level === 'error' || level === 3) errors.push(e.message ?? e.params?.message);
    });
  }

  setTimeout(() => gate.setLocked(true), 1500);

  shots.forEach((ms, i) => setTimeout(async () => {
    for (const [name, w] of Object.entries(getWindows())) {
      if (!w || w.isDestroyed()) continue;
      const img = await w.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `${name}-${i + 1}.png`), img.toPNG());
    }
  }, ms));

  setTimeout(() => {
    gate.setLocked(false);
    const segs = store.list().map((s) => ({
      speaker: s.speaker, status: s.status, text: s.text || s.interim,
      mentions: s.mentions.map((m) => m.entityId), suggestions: s.suggestions.map((x) => `${x.heard}->${x.term}`),
      corrections: s.corrections.map((c) => `${c.from}->${c.to}`),
    }));
    fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ segs, errors }, null, 2));
    setTimeout(() => app.quit(), 800);
  }, shots[shots.length - 1] + 1500);
}

module.exports = { runSelfTest };
