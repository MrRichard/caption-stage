// Plain-node checks for the matching and utterance logic (no Electron needed).
// Run: npm test
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Lexicon } = require('../src/main/lexicon');
const { WorldState } = require('../src/main/world-state');
const { UtteranceAssembler } = require('../src/main/engines/assembler');

const lex = new Lexicon().load(path.join(__dirname, 'fixtures', 'lexicon.csv'));
let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log(`  ok  ${name}`); }
  catch (e) { failures++; console.log(`  FAIL ${name}\n       ${e.message}`); }
};

check('engine terms include names and aliases', () => {
  const t = lex.terms();
  assert(t.includes('Kael Varn') && t.includes('Olympus') && t.includes('the Red Planet'));
});

check('sounds_like auto-corrects and becomes a mention', () => {
  const r = lex.process('is kale varn still at the bar?');
  assert.strictEqual(r.text, 'is Kael Varn still at the bar?');
  assert.deepStrictEqual(r.mentions.map((m) => m.entityId), ['kael-varn']);
  assert.strictEqual(r.corrections[0].reason, 'sounds_like');
});

check('exact mentions prefer the longest name and fix capitalisation', () => {
  const r = lex.process('we docked at olympus station near the red planet');
  assert.strictEqual(r.text, 'we docked at Olympus Station near the Red Planet');
  assert.deepStrictEqual(r.mentions.map((m) => m.entityId), ['olympus-station', 'mars']);
});

check('near-miss "Marz" is suggested, not silently changed', () => {
  const r = lex.process('the red dust of Marz hangs in the air');
  assert(r.text.includes('Marz'));
  const s = r.suggestions.find((x) => x.entityId === 'mars');
  assert(s, `no suggestion; got ${JSON.stringify(r.suggestions)}`);
  assert.strictEqual(r.text.slice(s.start, s.end), 'Marz');
});

check('common words are not flagged', () => {
  const r = lex.process('Then we head out before they get there first.');
  assert.deepStrictEqual(r.suggestions, [], JSON.stringify(r.suggestions));
});

check('dismissed suggestions stay dismissed', () => {
  const l2 = new Lexicon().load(path.join(__dirname, 'fixtures', 'lexicon.csv'));
  l2.ignore('Marz', 'mars');
  assert(!l2.process('the dust of Marz').suggestions.some((s) => s.entityId === 'mars'));
});

check('world graph reveals only discussed entities and links them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-world-'));
  const w = new WorldState(dir);
  w.record(['kael-varn'], 's1');
  let g = w.graph(lex);
  assert.deepStrictEqual(g.nodes.map((n) => n.id), ['kael-varn']);
  assert.deepStrictEqual(g.edges, []);
  assert(g.hinted.some((h) => h.id === 'olympus-station'));
  assert(g.hintEdges.some((e) => e.from === 'kael-varn' && e.to === 'olympus-station'));
  w.record(['olympus-station'], 's1');
  g = w.graph(lex);
  assert(g.edges.some((e) => e.from === 'kael-varn' && e.to === 'olympus-station' && e.kind === 'defined'));
  w.saveNow();
  fs.rmSync(dir, { recursive: true, force: true });
});

check('assembler splits on speaker change and on long monologues', () => {
  const a = new UtteranceAssembler({ maxChars: 40 });
  const finals = [];
  a.on('final', (f) => finals.push(f));
  ' Hello there.'.split(/(?= )/).forEach((w) => a.pushFinal({ text: w, speaker: '1' }));
  ' Hi.'.split(/(?= )/).forEach((w) => a.pushFinal({ text: w, speaker: '2' }));
  a.boundary();
  assert.deepStrictEqual(finals.map((f) => [f.speaker, f.text]), [['1', 'Hello there.'], ['2', 'Hi.']]);

  finals.length = 0;
  const long = ' This sentence is long enough to pass the limit. And this is the next one.';
  long.split(/(?= )/).forEach((w) => a.pushFinal({ text: w, speaker: '1' }));
  a.boundary();
  assert.strictEqual(finals.length, 2, JSON.stringify(finals));
});

// ---------- relational world (data/lexicon.example.yaml) ----------
const rel = new Lexicon().load(path.join(__dirname, '..', 'data', 'lexicon.example.yaml'));
const say = (w, text) => {
  const r = rel.process(text);
  w.record(r.mentions.map((m) => m.entityId), 's1', rel, rel.arrivalPlace(r.text, r.mentions));
  return r;
};
const freshWorld = () => new WorldState(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-rel-')));

check('place chains and regions follow parent/location', () => {
  assert.deepStrictEqual(rel.placeChain('joanna'), ['right-and-honorable', 'awastore', 'mars']);
  assert.strictEqual(rel.regionOf('hora'), 'jupiter');
  assert(rel.isPlace('fewlia-base') && !rel.isPlace('hora'));
  assert(rel.types.person.spotlight && !rel.types.place.spotlight);
});

check('relations map form becomes labelled links', () => {
  const joanna = rel.byId.get('joanna');
  assert.deepStrictEqual(joanna.links, [{ to: 'hora', label: 'sister of' }]);
  assert.strictEqual(rel.byId.get('fewlia-base').parentLabel, 'near');
});

check('location moves on movement words, not passing mentions', () => {
  const w = freshWorld();
  say(w, 'Last time the crew landed on Mars and made your way to Awastore.');
  assert.strictEqual(w.data.location.id, 'awastore');
  say(w, 'Inside the Right and Honorable, Joanna waves you over.');
  assert.strictEqual(w.data.location.id, 'right-and-honorable');
  say(w, 'She is the sister of Hora, the executive you met on Fewlia Base near Jupiter.');
  assert.strictEqual(w.data.location.id, 'right-and-honorable', 'passing mention moved the party');
  const g = w.graph(rel);
  assert.strictEqual(g.current.region, 'mars');
  assert(g.edges.some((e) => e.from === 'joanna' && e.to === 'hora' && e.label === 'sister of'));
  assert(g.edges.some((e) => e.from === 'fewlia-base' && e.to === 'jupiter' && e.label === 'near'));
  assert(!g.edges.some((e) => e.kind === 'co-mention' && [e.from, e.to].includes('jupiter') && [e.from, e.to].includes('hora')));
  assert.strictEqual(g.nodes.find((n) => n.id === 'hora').region, 'jupiter');
});

check('GM can pin a location and remove a connection', () => {
  const w = freshWorld();
  say(w, 'You arrive at Awastore. Joanna mentions Hora.');
  w.setLocation('fewlia-base');
  say(w, 'Meanwhile in Awastore nothing happens.');
  assert.strictEqual(w.data.location.id, 'fewlia-base', 'pin was overridden');
  w.setLocation(null);
  assert.strictEqual(w.data.location.pinned, false);
  say(w, 'Joanna and Hora argue.');
  assert(w.graph(rel).edges.some((e) => e.from === 'joanna' && e.to === 'hora'));
  w.reject('hora', 'joanna');
  assert(!w.graph(rel).edges.some((e) => [e.from, e.to].sort().join() === 'hora,joanna'));
  w.restoreRejected();
  assert(w.graph(rel).edges.some((e) => [e.from, e.to].sort().join() === 'hora,joanna'));
});

check('a shared name keeps its candidates and uses the resolver', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-lex-'));
  const file = path.join(dir, 'lexicon.yaml');
  fs.writeFileSync(file, fs.readFileSync(path.join(__dirname, '..', 'data', 'lexicon.example.yaml'), 'utf8') +
    '\n  - id: hora-2\n    name: Hora\n    type: person\n    location: awastore\n');
  const again = new Lexicon().load(file);
  again.resolve = (c) => c[c.length - 1];
  const m = again.process('Hora is here.').mentions[0];
  assert.deepStrictEqual(m.candidates, ['hora', 'hora-2']);
  assert.strictEqual(m.entityId, 'hora-2');
});

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
