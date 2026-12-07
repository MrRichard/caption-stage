// Exercises the local Whisper engine against a fake whisper-server, so the
// speech chunking and final/partial flow can be checked without a model.
const assert = require('assert');
const http = require('http');
const { WhisperEngine } = require('../src/main/engines/whisper');

const CHUNK = 1600; // 100 ms @ 16 kHz
const tone = (amp) => {
  const b = Buffer.alloc(CHUNK * 2);
  for (let i = 0; i < CHUNK; i++) b.writeInt16LE(Math.round(Math.sin(i / 8) * amp), i * 2);
  return b;
};

(async () => {
  let calls = 0;
  let lastPrompt = '';
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') return res.end('ok');
    let body = '';
    req.on('data', (d) => (body += d.toString('latin1')));
    req.on('end', () => {
      calls++;
      lastPrompt = (body.match(/name="prompt"\r\n\r\n([^\r]*)/) || [])[1] || '';
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ text: calls === 1 ? ' [BLANK_AUDIO]' : ' Kael Varn reached Olympus Station.' }));
    });
  }).listen(0);
  const port = server.address().port;

  const eng = new WhisperEngine({ terms: ['Kael Varn', 'Olympus Station'], whisper: { port, autoStart: false } });
  const finals = [];
  let partials = 0;
  eng.on('final', (f) => finals.push(f.text));
  eng.on('partial', () => partials++);
  await eng.connect();
  assert.strictEqual(eng.state, 'open');

  for (let i = 0; i < 10; i++) eng.sendAudio(tone(50));     // 1 s quiet room
  for (let i = 0; i < 25; i++) eng.sendAudio(tone(6000));   // 2.5 s speech
  for (let i = 0; i < 10; i++) eng.sendAudio(tone(50));     // 1 s pause -> utterance ends
  await new Promise((r) => setTimeout(r, 400));

  console.log({ calls, partials, finals });
  assert(finals.includes('Kael Varn reached Olympus Station.'), 'final text missing');
  assert(lastPrompt.includes('Kael Varn'), 'lexicon prompt not sent');
  console.log('  ok  whisper engine chunks speech and returns finals');
  server.close();
})().catch((e) => { console.log('  FAIL', e.message); process.exit(1); });
