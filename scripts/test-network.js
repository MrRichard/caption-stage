// Slow and dropped connections, against a fake Soniox server.
const assert = require('assert');
const { WebSocketServer } = require('ws');
const { SonioxEngine } = require('../src/main/engines/soniox');
const { RecorderGate } = require('../src/main/recorder-gate');
const { connectionHealth, failureReason } = require('../src/main/health');

const chunk = () => Buffer.alloc(3200, 1);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait for a condition, so a busy computer can't make the test flaky. */
async function until(what, test) {
  for (const end = Date.now() + 10000; Date.now() < end; await wait(20)) if (test()) return;
  throw new Error(`timed out waiting for: ${what}`);
}
const granule = (s) => {
  const b = Buffer.concat(s?.audio || []);
  const at = b.lastIndexOf('OggS');
  return at < 0 ? 0 : Number(b.readBigUInt64LE(at + 6)); // samples sent so far, at 48 kHz
};
const ok = (m) => console.log(`  ok  ${m}`);

(async () => {
  let answer = true;
  const streams = [];
  const wss = new WebSocketServer({ port: 0 });
  wss.on('connection', (ws) => {
    const s = { ws, audio: [], config: null };
    streams.push(s);
    ws.on('message', (d, bin) => {
      if (bin) { s.audio.push(d); return; }
      const m = d.length ? JSON.parse(d) : {};
      if (m.model) s.config = m;
      if (m.type === 'ping' && answer) ws.send(JSON.stringify({ type: 'pong', id: m.id }));
    });
  });
  const url = `ws://127.0.0.1:${wss.address().port}`;
  const make = (o) => new SonioxEngine({ apiKey: 'test', url, ...o });
  const health = (e) => connectionHealth({ engineName: 'soniox', state: e.state, lagMs: e.lagMs(), sending: true });

  const eng = make();
  const gate = new RecorderGate(() => ({ prerollMs: 400, hangoverMs: 50, idleDisconnectSec: 90 }));
  gate.setEngine(eng);
  gate.setLocked(true);
  for (let i = 0; i < 20; i++) gate.audio(chunk()); // 2 s, partly queued while connecting
  await until('2 s of audio and a pong', () => granule(streams[0]) === 96000 && eng.rtt != null);
  const sent = Buffer.concat(streams[0].audio);
  assert.strictEqual(streams[0].config.audio_format, 'auto');
  assert.strictEqual(sent.toString('latin1', 0, 4), 'OggS');
  assert(sent.length < 20 * 3200 / 5, `not compressed enough: ${sent.length}`);
  assert.strictEqual(health(eng).level, 'good');
  ok('audio is sent as compact Ogg/Opus and the light is green');

  answer = false; // pings now get stuck, as they do behind a backed-up upload
  await until('an unanswered ping', () => eng.pings.size > 0);
  const now = Date.now();
  const at = (ms) => connectionHealth({ engineName: 'soniox', state: 'open', lagMs: eng.lagMs(now + ms), sending: true }).level;
  assert.deepStrictEqual([at(1500), at(5000)], ['slow', 'bad']);
  const why = (sending, ms) => failureReason({ engine: eng, stallSeconds: 8, sending, now: now + ms });
  eng.heard(); // old words still trickling in must not hide the backlog
  assert.match(why(true, 9000), /behind/);
  assert.match(why(false, 9000), /behind/);
  assert.strictEqual(why(true, 2000), null);
  ok('a backed-up upload turns the light yellow, then red, then fails over');

  answer = true;
  streams[0].ws.terminate();
  await until('the drop to be noticed', () => eng.state === 'closed');
  assert.strictEqual(health(eng).level, 'bad');
  for (let i = 0; i < 10; i++) gate.audio(chunk());
  await until('the queued second of audio', () => granule(streams[1]) === 48000);
  assert.strictEqual(eng.state, 'open');
  const again = Buffer.concat(streams[1].audio);
  assert(again.includes('OpusHead'), 'new stream needs its own header');
  assert.strictEqual(health(eng).level, 'good');
  ok('a dropped stream reconnects at once and keeps the audio');

  const raw = make({ compressAudio: false });
  await raw.connect();
  raw.sendAudio(chunk());
  await until('raw audio', () => streams[2]?.audio.length);
  assert.strictEqual(streams[2].config.audio_format, 'pcm_s16le');
  assert.strictEqual(streams[2].audio[0].length, 3200);
  ok('raw audio still works when compression is off');
  process.exit(0);
})().catch((e) => { console.log('  FAIL', e.message); process.exit(1); });
