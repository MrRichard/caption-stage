// Engine registry. Add a new provider by writing a BaseEngine subclass and listing it here.
const { SonioxEngine } = require('./soniox');
const { DeepgramEngine } = require('./deepgram');
const { MockEngine } = require('./mock');
const { WhisperEngine } = require('./whisper');

const ENGINES = {
  soniox: { label: 'Soniox (stt-rt-v6)', create: (o) => new SonioxEngine({ ...o, apiKey: process.env.SONIOX_API_KEY }) },
  deepgram: { label: 'Deepgram (Nova-3)', create: (o) => new DeepgramEngine({ ...o, apiKey: process.env.DEEPGRAM_API_KEY }) },
  whisper: { label: 'Local Whisper (offline)', create: (o) => new WhisperEngine(o) },
  mock: { label: 'Mock (scripted demo)', create: (o) => new MockEngine(o) },
};

function createEngine(name, opts) {
  const def = ENGINES[name];
  if (!def) throw new Error(`Unknown engine "${name}". Options: ${Object.keys(ENGINES).join(', ')}`);
  return def.create(opts);
}

const listEngines = () => Object.entries(ENGINES).map(([id, d]) => ({ id, label: d.label }));

module.exports = { createEngine, listEngines };
