// Decides when microphone audio actually reaches the (paid) cloud engine.
//
//   Push-to-talk: audio flows only while held. A short pre-roll buffer means the
//                 first syllable before your press isn't lost, and a hangover
//                 keeps sending briefly after release so the last word isn't cut.
//   Lock open:    audio flows continuously until unlocked.
//
// While closed, nothing is sent; the stream is kept warm with keepalives and
// closed entirely after `idleDisconnectSec` so an idle app costs nothing.
const { EventEmitter } = require('events');

const BYTES_PER_MS = 32; // 16 kHz * 2 bytes

class RecorderGate extends EventEmitter {
  constructor(getSettings) {
    super();
    this.getSettings = getSettings;
    this.engine = null;
    this.ptt = false;
    this.locked = false;
    this.sending = false;     // open or in hangover
    this.preroll = [];
    this.prerollBytes = 0;
    this.hangoverTimer = null;
    this.idleSince = Date.now();
    this.ticker = setInterval(() => this.tick(), 5000);
  }

  get open() { return this.ptt || this.locked; }

  state() {
    return { ptt: this.ptt, locked: this.locked, open: this.open };
  }

  setEngine(engine) {
    this.engine = engine;
    if (this.open) this.onOpen();
  }

  setPtt(down) {
    const was = this.open;
    this.ptt = !!down;
    this.transition(was);
  }

  setLocked(on) {
    const was = this.open;
    this.locked = !!on;
    this.transition(was);
  }

  transition(wasOpen) {
    if (!wasOpen && this.open) this.onOpen();
    else if (wasOpen && !this.open) this.onClose();
    this.emit('change', this.state());
  }

  onOpen() {
    clearTimeout(this.hangoverTimer);
    this.sending = true;
    const eng = this.engine;
    if (!eng) return;
    if (!eng.isActive) eng.connect().catch(() => {});
    for (const buf of this.preroll) eng.sendAudio(buf);
    this.preroll = [];
    this.prerollBytes = 0;
    eng.setGate?.(true);
  }

  onClose() {
    const { hangoverMs } = this.getSettings();
    clearTimeout(this.hangoverTimer);
    this.hangoverTimer = setTimeout(() => {
      if (this.open) return;
      this.sending = false;
      this.idleSince = Date.now();
      this.engine?.finalize();
      this.engine?.setGate?.(false);
    }, hangoverMs);
  }

  /** Called for every ~100 ms chunk of microphone audio. */
  audio(buf) {
    if (this.sending) {
      const eng = this.engine;
      // Stream dropped mid-sentence: reconnect now (at most once a second) and
      // let the engine queue audio meanwhile, so no words are lost.
      if (eng?.state === 'closed' && Date.now() - (this.lastReconnect || 0) > 1000) {
        this.lastReconnect = Date.now();
        eng.connect().catch(() => {});
      }
      eng?.sendAudio(buf);
      return;
    }
    const max = this.getSettings().prerollMs * BYTES_PER_MS;
    this.preroll.push(buf);
    this.prerollBytes += buf.length;
    while (this.prerollBytes > max && this.preroll.length) this.prerollBytes -= this.preroll.shift().length;
  }

  tick() {
    const eng = this.engine;
    if (!eng) return;
    // Recording but the stream dropped (network blip, server timeout): reconnect.
    if (this.sending && !eng.isActive) { eng.connect().catch(() => {}); return; }
    if (this.sending || !eng.isOpen) return;
    const idleSec = (Date.now() - this.idleSince) / 1000;
    if (idleSec > this.getSettings().idleDisconnectSec) eng.close();
    else eng.keepAlive();
  }

  dispose() {
    clearInterval(this.ticker);
    clearTimeout(this.hangoverTimer);
  }
}

module.exports = { RecorderGate };
