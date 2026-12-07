// Fake engine for building and rehearsing without a key or microphone.
// While the mic gate is open it "speaks" a script word by word, including a few
// deliberate mishearings so the lexicon auto-correct and suggestions can be seen.
const { BaseEngine } = require('./base');

const SCRIPT = [
  ['1', 'Welcome back everyone. Last time, the crew landed on Mars and made your way to Awastore.'],
  ['2', 'We were heading for the right and honorable pub, right?'],
  ['1', 'Yes. Inside the Right and Honorable, a woman named Joanna waves you over.'],
  ['2', 'Joanna? Do we know her?'],
  ['1', 'She leans in and says she is the sister of horra, the executive you met on fuller base near Jupiter.'],
  ['2', 'Wait, Hora works for the Red Concord. Is she trying to set us up?'],
  ['1', 'Joanna slides a token across the table. It is stamped with the Drift Tithe seal. ' +
        'Around you the pub goes quiet, every head turning toward the door as a patrol walks in. ' +
        'This is a long monologue so you can see how the screen splits and rescales big statements.'],
  ['2', 'I keep my hand near my sidearm and watch Joanna.'],
];

class MockEngine extends BaseEngine {
  constructor(opts) {
    super(opts);
    this.line = 0;
    this.word = 0;
    this.gateOpen = false;
    this.timer = null;
  }

  connect() {
    this.setState('open', 'mock');
    return Promise.resolve();
  }

  setGate(open) {
    this.gateOpen = open;
    if (open && !this.timer) this.timer = setInterval(() => this.tick(), 170);
  }

  tick() {
    if (!this.gateOpen) return;
    const [speaker, text] = SCRIPT[this.line % SCRIPT.length];
    const words = text.split(' ');
    this.word++;
    const spoken = words.slice(0, this.word);
    // Everything but the last 2 words is "final"; the tail stays provisional.
    const finalPart = spoken.slice(0, Math.max(0, spoken.length - 2));
    this.assembler.setNonFinal(
      spoken.slice(finalPart.length).map((w) => ({ text: ' ' + w, speaker }))
    );
    if (this.word >= words.length) {
      this.assembler.setNonFinal([]);
      this.emitFinalWords(this.lastFinalCount ?? 0, words, speaker);
      this.assembler.boundary();
      this.line++;
      this.word = 0;
      this.lastFinalCount = 0;
      return;
    }
    this.emitFinalWords(this.lastFinalCount ?? 0, finalPart, speaker);
    this.lastFinalCount = finalPart.length;
    this.assembler.emitPartial();
  }

  emitFinalWords(from, words, speaker) {
    for (let i = from; i < words.length; i++) this.assembler.pushFinal({ text: ' ' + words[i], speaker });
  }

  finalize() {
    // Treat whatever was heard so far as the end of the utterance.
    if (this.word > 0) {
      const [speaker, text] = SCRIPT[this.line % SCRIPT.length];
      const words = text.split(' ').slice(0, this.word);
      this.assembler.setNonFinal([]);
      this.emitFinalWords(this.lastFinalCount ?? 0, words, speaker);
      this.assembler.boundary();
      this.line++;
      this.word = 0;
      this.lastFinalCount = 0;
    }
  }

  close() {
    clearInterval(this.timer);
    this.timer = null;
    this.setState('closed');
    return Promise.resolve();
  }
}

module.exports = { MockEngine };
