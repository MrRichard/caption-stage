// Deepgram streaming engine (alternative). Nova-3 with keyterm prompting + diarization.
// Docs: https://developers.deepgram.com/docs/live-streaming-audio
const WebSocket = require('ws');
const { BaseEngine } = require('./base');

class DeepgramEngine extends BaseEngine {
  constructor(opts) {
    super(opts);
    if (!opts.apiKey) throw new Error('DEEPGRAM_API_KEY is not set (see .env.example)');
    this.model = opts.model || process.env.DEEPGRAM_MODEL || 'nova-3';
  }

  buildUrl() {
    const p = new URLSearchParams({
      model: this.model,
      encoding: 'linear16',
      sample_rate: '16000',
      channels: '1',
      interim_results: 'true',
      smart_format: 'true',
      punctuate: 'true',
      diarize: String(this.opts.diarize !== false),
      endpointing: '300',
      utterance_end_ms: '1000',
      language: 'en',
    });
    // Keyterm prompting has a token budget; keep the list modest.
    for (const t of (this.opts.terms || []).slice(0, 100)) p.append('keyterm', t);
    return `wss://api.deepgram.com/v1/listen?${p}`;
  }

  connect() {
    if (this.isActive) return Promise.resolve();
    this.setState('connecting');
    return new Promise((resolve) => {
      const ws = new WebSocket(this.buildUrl(), { headers: { Authorization: `Token ${this.opts.apiKey}` } });
      this.ws = ws;
      ws.on('open', () => { this.setState('open', this.model); this.flushQueue(); resolve(); });
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        try { this.handleMessage(JSON.parse(data.toString())); } catch { /* ignore */ }
      });
      ws.on('unexpected-response', (_req, res) => {
        this.setState('error', `HTTP ${res.statusCode}`);
        resolve();
      });
      ws.on('error', (err) => { this.setState('error', err.message); resolve(); });
      ws.on('close', () => {
        this.assembler.boundary();
        if (this.state !== 'error') this.setState('closed');
        this.ws = null;
        resolve();
      });
    });
  }

  handleMessage(msg) {
    this.heard();
    if (msg.type === 'UtteranceEnd') { this.assembler.boundary(); return; }
    if (msg.type !== 'Results') return;
    const words = msg.channel?.alternatives?.[0]?.words || [];
    const toks = words.map((w) => ({
      text: ' ' + (w.punctuated_word || w.word),
      speaker: w.speaker != null ? String(w.speaker + 1) : null,
      startMs: Math.round(w.start * 1000),
      endMs: Math.round(w.end * 1000),
    }));
    if (msg.is_final) {
      toks.forEach((t) => this.assembler.pushFinal(t));
      this.assembler.setNonFinal([]);
      if (msg.speech_final || msg.from_finalize) this.assembler.boundary();
      else this.assembler.emitPartial();
    } else {
      this.assembler.setNonFinal(toks);
      this.assembler.emitPartial();
    }
  }

  _sendAudio(buf) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(buf); }
  finalize() { this._json({ type: 'Finalize' }); }
  keepAlive() { this._json({ type: 'KeepAlive' }); }
  _json(obj) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj)); }

  close() {
    const ws = this.ws;
    if (!ws) return Promise.resolve();
    this.setState('closing');
    return new Promise((resolve) => {
      const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(); }, 3000);
      ws.once('close', () => { clearTimeout(timer); resolve(); });
      this._json({ type: 'CloseStream' });
    });
  }
}

module.exports = { DeepgramEngine };
