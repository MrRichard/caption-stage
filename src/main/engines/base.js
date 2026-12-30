// Common shape for every speech engine.
//
// Events:
//   'partial' {text, stable, speaker}               provisional text of the current utterance
//   'final'   {text, speaker, startMs, endMs}       locked-in utterance
//   'status'  {state, detail}   state: idle | connecting | open | closing | closed | error
//
// Methods the app calls:
//   connect()        open the stream (audio sent while connecting is queued)
//   sendAudio(buf)   16 kHz mono PCM s16le
//   finalize()       flush everything heard so far as final (push-to-talk release)
//   keepAlive()      keep an idle stream open while the mic is gated
//   close()          end the stream gracefully
//
// Health info used by the failover watchdog:
//   lastSentAt / lastHeardAt / stateSince, and takeUnconfirmedAudio() which hands
//   over audio that hasn't produced final text yet, so a fallback engine can redo it.
const { EventEmitter } = require('events');
const { UtteranceAssembler } = require('./assembler');

const MAX_QUEUE_BYTES = 16000 * 2 * 10;        // 10 s of audio
const MAX_UNCONFIRMED_BYTES = 16000 * 2 * 20;  // 20 s of audio

class BaseEngine extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.state = 'idle';
    this.stateSince = Date.now();
    this.queue = [];
    this.queueBytes = 0;
    this.unconfirmed = [];
    this.unconfirmedBytes = 0;
    this.lastSentAt = 0;
    this.lastHeardAt = 0;
    this.assembler = new UtteranceAssembler({ maxChars: opts.maxChars });
    this.assembler.on('partial', (p) => this.emit('partial', p));
    this.assembler.on('final', (f) => {
      this.unconfirmed = [];
      this.unconfirmedBytes = 0;
      this.emit('final', f);
    });
  }

  get isOpen() { return this.state === 'open'; }
  get isActive() { return this.state === 'open' || this.state === 'connecting'; }

  setState(state, detail = '') {
    if (state !== this.state) this.stateSince = Date.now();
    this.state = state;
    if (state === 'open') this.lastHeardAt = Date.now();
    this.emit('status', { state, detail });
  }

  /** Subclasses call this whenever the service replies. */
  heard() { this.lastHeardAt = Date.now(); }

  sendAudio(buf) {
    this.unconfirmed.push(buf);
    this.unconfirmedBytes += buf.length;
    while (this.unconfirmedBytes > MAX_UNCONFIRMED_BYTES) this.unconfirmedBytes -= this.unconfirmed.shift().length;

    if (this.state === 'open') {
      this.lastSentAt = Date.now();
      this._sendAudio(buf);
    } else { // connecting, or the stream just dropped: hold it for the new connection
      this.queue.push(buf);
      this.queueBytes += buf.length;
      while (this.queueBytes > MAX_QUEUE_BYTES) this.queueBytes -= this.queue.shift().length;
    }
  }

  /** How far behind the connection is, in ms. null = this engine can't tell. */
  lagMs() { return null; }

  takeUnconfirmedAudio() {
    const out = this.unconfirmed;
    this.unconfirmed = [];
    this.unconfirmedBytes = 0;
    return out;
  }

  flushQueue() {
    for (const buf of this.queue) this._sendAudio(buf);
    if (this.queue.length) this.lastSentAt = Date.now();
    this.queue = [];
    this.queueBytes = 0;
  }

  // Subclasses implement these.
  async connect() { throw new Error('not implemented'); }
  _sendAudio() {}
  finalize() {}
  keepAlive() {}
  async close() {}
}

module.exports = { BaseEngine };
