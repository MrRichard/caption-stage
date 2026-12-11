// Local, offline engine using whisper.cpp's `whisper-server` (runs on this PC,
// uses the GPU when the CUDA build is installed). No internet, no cost.
//
// Whisper isn't a streaming model, so this engine:
//   - detects speech with a simple energy VAD,
//   - re-transcribes the growing utterance about once a second for live words,
//   - transcribes the whole utterance once more at the pause for the final text.
// Lexicon names are sent as the initial prompt, which nudges spelling.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { BaseEngine } = require('./base');

const CHUNK_MS = 100;
const PRE_SPEECH_CHUNKS = 3;   // audio kept from just before speech starts
const END_SILENCE_CHUNKS = 7;  // 700 ms of quiet ends an utterance
const MAX_UTTERANCE_MS = 12000;
const PARTIAL_EVERY_MS = 1000;

let serverProc = null;         // shared: keep the model loaded across engine switches

function findFile(dir, test, depth = 3) {
  if (!dir || depth < 0 || !fs.existsSync(dir)) return null;
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isFile() && test(f.name)) return p;
  }
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.isDirectory()) {
      const hit = findFile(path.join(dir, f.name), test, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

// A drive can hold both the Windows and the Linux build; each OS picks its own.
const serverName = (platform) => (platform === 'win32' ? /^whisper-server\.exe$/i : /^whisper-server$/);

/** Look for whisper/whisper-server(.exe) and whisper/models/*.bin under each search dir. */
function locate(dirs, cfg) {
  let exe = cfg.serverExe || null;
  let model = cfg.model || null;
  for (const dir of [].concat(dirs)) {
    if (!dir || dir.includes('app.asar')) continue; // can't run programs from inside the app archive
    const base = path.join(dir, 'whisper');
    exe = exe || findFile(base, (n) => serverName(process.platform).test(n));
    for (const pref of ['ggml-small.en', 'ggml-base.en', 'ggml-medium.en', 'ggml-']) {
      if (model) break;
      model = findFile(path.join(base, 'models'), (n) => n.startsWith(pref) && n.endsWith('.bin'), 1);
    }
  }
  return { exe, model };
}

function get(url, timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout }, (res) => { res.resume(); resolve(res.statusCode < 500); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// Whisper "hears" things in silence; drop the usual suspects.
function clean(text) {
  const t = String(text || '')
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^(thank you\.?|thanks for watching!?|you|\.+)$/i.test(t)) return '';
  return t;
}

class WhisperEngine extends BaseEngine {
  constructor(opts) {
    super(opts);
    this.cfg = opts.whisper || {};
    this.url = `http://127.0.0.1:${this.cfg.port || 8178}`;
    this.resetUtterance();
    this.noiseFloor = 200;
    this.busy = false;
    this.gen = 0;
    this.finalQueue = [];
  }

  prompt() {
    // Whisper reads ~224 tokens of prompt; names first, they matter most.
    const names = (this.opts.terms || []).join(', ');
    return `${names}. ${this.opts.contextText || ''}`.slice(0, 700);
  }

  async connect() {
    if (this.isActive) return;
    this.setState('connecting', 'local whisper');
    if (await get(this.url)) { this.setState('open', 'local whisper'); this.flushQueue(); return; }

    const { exe, model } = locate(this.opts.searchDirs || this.opts.root, this.cfg);
    if (!this.cfg.autoStart || !exe || !model) {
      this.setState('error', !exe ? 'whisper-server not found (see README: Local Whisper)' : !model ? 'no Whisper model in whisper/models' : 'whisper-server not running');
      return;
    }
    if (!serverProc) {
      serverProc = spawn(exe, ['-m', model, '--host', '127.0.0.1', '--port', String(this.cfg.port || 8178),
        '-t', String(this.cfg.threads || 4), '-l', 'en'], { cwd: path.dirname(exe), windowsHide: true,
          // The Linux build keeps its .so libraries beside the binary.
          env: { ...process.env, LD_LIBRARY_PATH: [path.dirname(exe), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') } });
      serverProc.on('exit', () => { serverProc = null; });
      serverProc.stderr.on('data', () => {}); // drain
      serverProc.stdout.on('data', () => {});
    }
    const deadline = Date.now() + 60000; // first load of a model can take a while
    while (Date.now() < deadline) {
      if (await get(this.url)) {
        this.setState('open', `local whisper (${path.basename(model, '.bin').replace('ggml-', '')})`);
        this.flushQueue();
        return;
      }
      if (!serverProc) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    this.setState('error', 'whisper-server did not start');
  }

  resetUtterance() {
    this.pre = [];
    this.utt = [];
    this.inSpeech = false;
    this.silent = 0;
    this.sinceLastPartial = 0;
  }

  _sendAudio(buf) {
    this.heard(); // local engine never "stalls" the way a network does
    let sum = 0;
    for (let i = 0; i + 1 < buf.length; i += 2) { const s = buf.readInt16LE(i); sum += s * s; }
    const rms = Math.sqrt(sum / (buf.length / 2 || 1));
    const threshold = Math.max(this.noiseFloor * 3, 350);
    const speech = rms > threshold;
    if (!speech) this.noiseFloor = this.noiseFloor * 0.95 + rms * 0.05; // track room noise

    if (!this.inSpeech) {
      this.pre.push(buf);
      if (this.pre.length > PRE_SPEECH_CHUNKS) this.pre.shift();
      if (speech) {
        this.inSpeech = true;
        this.utt = [...this.pre];
        this.pre = [];
      }
      return;
    }

    this.utt.push(buf);
    this.silent = speech ? 0 : this.silent + 1;
    this.sinceLastPartial += CHUNK_MS;

    if (this.silent >= END_SILENCE_CHUNKS || this.utt.length * CHUNK_MS >= MAX_UTTERANCE_MS) {
      this.endUtterance();
    } else if (this.sinceLastPartial >= PARTIAL_EVERY_MS && !this.busy) {
      this.sinceLastPartial = 0;
      const gen = this.gen;
      this.transcribe(Buffer.concat(this.utt)).then((text) => {
        if (gen !== this.gen || !text) return;
        this.assembler.setNonFinal([{ text: ' ' + text }]);
        this.assembler.emitPartial();
      });
    }
  }

  endUtterance() {
    if (!this.utt.length) { this.resetUtterance(); return; }
    const pcm = Buffer.concat(this.utt);
    this.gen++; // ignore partials still in flight
    this.resetUtterance();
    this.finalQueue.push(pcm);
    this.drainFinals();
  }

  async drainFinals() {
    if (this.draining) return;
    this.draining = true;
    while (this.finalQueue.length) {
      const text = await this.transcribe(this.finalQueue.shift(), true);
      this.assembler.setNonFinal([]);
      if (text) this.assembler.pushFinal({ text: ' ' + text });
      this.assembler.boundary();
    }
    this.draining = false;
  }

  async transcribe(pcm, priority = false) {
    while (this.busy && priority) await new Promise((r) => setTimeout(r, 30));
    if (this.busy) return '';
    this.busy = true;
    try {
      const form = new FormData();
      form.append('file', new Blob([wav(pcm)], { type: 'audio/wav' }), 'audio.wav');
      form.append('temperature', '0.0');
      form.append('response_format', 'json');
      form.append('prompt', this.prompt());
      const res = await fetch(`${this.url}/inference`, { method: 'POST', body: form });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      return clean(json.text);
    } catch (err) {
      this.setState('error', `whisper: ${err.message}`);
      return '';
    } finally {
      this.busy = false;
    }
  }

  finalize() { if (this.inSpeech) this.endUtterance(); }
  keepAlive() {}
  async close() { this.setState('closed'); } // leave the server warm for next time
}

function shutdownWhisperServer() {
  if (serverProc) { serverProc.kill(); serverProc = null; }
}

module.exports = { WhisperEngine, shutdownWhisperServer, locateWhisper: locate, serverName };
