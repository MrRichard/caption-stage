// Soniox real-time engine (default: cheapest, diarization + custom terms included).
// Docs: https://docs.soniox.com/stt/api-reference/websocket-api
const WebSocket = require('ws');
const { BaseEngine } = require('./base');

const URL = 'wss://stt-rt.soniox.com/transcribe-websocket';
const MAX_CONTEXT_CHARS = 9000; // API limit is ~8k tokens (~10k chars)

class SonioxEngine extends BaseEngine {
  constructor(opts) {
    super(opts);
    if (!opts.apiKey) throw new Error('SONIOX_API_KEY is not set (see .env.example)');
    this.model = opts.model || process.env.SONIOX_MODEL || 'stt-rt-v6';
  }

  buildConfig() {
    const { terms = [], contextText = '', diarize = true, languageHints = ['en'] } = this.opts;
    // Keep context inside the API limit: background text first, then as many terms as fit.
    let budget = MAX_CONTEXT_CHARS - contextText.length;
    const keptTerms = [];
    for (const t of terms) {
      budget -= t.length + 4;
      if (budget < 0) break;
      keptTerms.push(t);
    }
    const context = {};
    if (contextText) context.text = contextText;
    if (keptTerms.length) context.terms = keptTerms;

    return {
      model: this.model,
      audio_format: 'pcm_s16le',
      sample_rate: 16000,
      num_channels: 1,
      language_hints: languageHints,
      enable_speaker_diarization: diarize,
      enable_endpoint_detection: true,
      ...(Object.keys(context).length ? { context } : {}),
    };
  }

  connect() {
    if (this.isActive) return Promise.resolve();
    this.setState('connecting');
    return new Promise((resolve) => {
      const ws = new WebSocket(URL, { headers: { Authorization: `Bearer ${this.opts.apiKey}` } });
      this.ws = ws;

      ws.on('open', () => {
        ws.send(JSON.stringify(this.buildConfig()));
        this.setState('open', this.model);
        this.flushQueue();
        resolve();
      });

      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        this.handleMessage(msg);
      });

      ws.on('error', (err) => {
        this.setState('error', err.message);
        resolve();
      });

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
    if (msg.error_code) {
      this.setState('error', `${msg.error_type || msg.error_code}: ${msg.error_message || ''}`);
      return;
    }
    if (msg.type === 'pong') return;

    const nonFinal = [];
    for (const tok of msg.tokens || []) {
      if (tok.text === '<end>' || tok.text === '<fin>') {
        if (tok.is_final) this.assembler.boundary();
        continue;
      }
      const t = { text: tok.text, speaker: tok.speaker ?? null, startMs: tok.start_ms, endMs: tok.end_ms };
      if (tok.is_final) this.assembler.pushFinal(t);
      else nonFinal.push(t);
    }
    this.assembler.setNonFinal(nonFinal);
    this.assembler.emitPartial();

    if (msg.finished) this.setState('closed', 'finished');
  }

  _sendAudio(buf) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(buf);
  }

  finalize() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'finalize' }));
  }

  keepAlive() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'keepalive' }));
  }

  close() {
    const ws = this.ws;
    if (!ws) return Promise.resolve();
    this.setState('closing');
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(); }, 3000);
      ws.once('close', done);
      // An empty *text* frame asks Soniox to finish; it replies {finished:true} and closes.
      try { ws.send(''); } catch { ws.close(); }
    });
  }
}

module.exports = { SonioxEngine };
