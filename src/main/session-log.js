// Append-only log of every session: one JSONL file per session in data/sessions.
// JSONL survives crashes (each line is complete) and is easy to replay or export.
const fs = require('fs');
const path = require('path');

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

class SessionLog {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'sessions');
    fs.mkdirSync(this.dir, { recursive: true });
    this.id = null;
    this.file = null;
  }

  start(meta = {}) {
    this.id = stamp();
    this.file = path.join(this.dir, `${this.id}.jsonl`);
    this.write('session.start', meta);
    return this.id;
  }

  write(type, data = {}) {
    if (!this.file) return;
    const line = JSON.stringify({ t: Date.now(), type, ...data });
    fs.appendFile(this.file, line + '\n', (err) => {
      if (err) console.error('[session-log]', err.message);
    });
  }

  /** Lightweight index of past sessions for the operator's Sessions panel. */
  list() {
    return fs.readdirSync(this.dir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
      .reverse()
      .map((f) => {
        const full = path.join(this.dir, f);
        const st = fs.statSync(full);
        return { id: f.replace(/\.jsonl$/, ''), file: full, bytes: st.size, current: full === this.file };
      });
  }

  /** Rebuild the final transcript of a session from its event log. */
  readTranscript(id) {
    const file = path.join(this.dir, `${path.basename(id)}.jsonl`);
    const segs = new Map();
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'segment.final' || ev.type === 'segment.edit') segs.set(ev.segment.id, ev.segment);
      else if (ev.type === 'segment.delete') segs.delete(ev.id);
    }
    return [...segs.values()].sort((a, b) => a.seq - b.seq);
  }

  exportText(id, speakerName) {
    const segs = this.readTranscript(id);
    const lines = segs.map((s) => {
      const time = new Date(s.finalizedAt || s.createdAt).toLocaleTimeString();
      return `[${time}] ${speakerName(s.speaker)}: ${s.text}`;
    });
    const out = path.join(this.dir, `${path.basename(id)}.txt`);
    fs.writeFileSync(out, lines.join('\n') + '\n');
    return out;
  }
}

module.exports = { SessionLog };
