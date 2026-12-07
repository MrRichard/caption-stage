// Turns a stream of engine tokens into caption-sized utterances.
// Engines differ in wire format; they all feed this the same way:
//   pushFinal(token)   for each locked-in token, in order
//   setNonFinal(toks)  the current provisional tail (replaces the previous one)
//   boundary()         the engine says the utterance ended (endpoint / finalize)
//   emitPartial()      publish the current live text
// It emits 'partial' {text, speaker} and 'final' {text, speaker, startMs, endMs}.
// It also splits utterances on a speaker change and splits long monologues at
// sentence ends so a single card never grows into a wall of text.
const { EventEmitter } = require('events');

const SENTENCE_END = /[.!?…]["')\]]?$/;

const joinTokens = (toks) => toks.map((t) => t.text).join('').replace(/\s+/g, ' ').trim();

class UtteranceAssembler extends EventEmitter {
  constructor({ maxChars = 240 } = {}) {
    super();
    this.maxChars = maxChars;
    this.buf = [];
    this.speaker = null;
    this.nonFinal = [];
  }

  pushFinal(tok) {
    if (this.buf.length && tok.speaker && this.speaker && tok.speaker !== this.speaker) {
      this.flush();
    }
    this.buf.push(tok);
    if (!this.speaker && tok.speaker) this.speaker = tok.speaker;

    const len = joinTokens(this.buf).length;
    const endsSentence = SENTENCE_END.test(tok.text.trim());
    if ((len >= this.maxChars && endsSentence) || len >= this.maxChars * 1.6) {
      this.flush();
    }
  }

  setNonFinal(toks) {
    this.nonFinal = toks || [];
  }

  boundary() {
    this.nonFinal = [];
    this.flush();
  }

  emitPartial() {
    const text = joinTokens([...this.buf, ...this.nonFinal]);
    if (!text) return;
    const speaker = this.speaker || this.nonFinal.find((t) => t.speaker)?.speaker || null;
    // stable = words the engine has locked in; the rest may still change.
    this.emit('partial', { text, stable: joinTokens(this.buf), speaker });
  }

  flush() {
    const text = joinTokens(this.buf);
    if (text) {
      this.emit('final', {
        text,
        speaker: this.speaker,
        startMs: this.buf[0]?.startMs ?? null,
        endMs: this.buf[this.buf.length - 1]?.endMs ?? null,
      });
    }
    this.buf = [];
    this.speaker = null;
  }
}

module.exports = { UtteranceAssembler, joinTokens };
