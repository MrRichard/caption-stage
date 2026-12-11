#!/usr/bin/env node
// Lays out a ready-to-run Caption Stage folder on a USB drive (or any folder).
//
//   npm run dist:win                         build the portable .exe first
//   npm run usb -- --out=E:\CaptionStage     then fill the drive
//
// Options:
//   --lexicon=FILE   copy FILE in as the story of the day (data/lexicon.yaml)
//   --model=NAME     offline model: base.en (default, fast on any PC), small.en, medium.en
//   --cuda           use the NVIDIA GPU build of Whisper for Windows (~770 MB instead of ~9 MB)
//   --no-whisper     skip the offline engine entirely
//
// Safe to run again: it updates the program and Whisper but never overwrites
// the drive's .env (your key), lexicon (unless --lexicon), logs or map memory.
const fs = require('fs');
const path = require('path');
const { setupWhisper } = require('../src/main/whisper-setup');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = opt('out');
if (!out || args.includes('--help')) {
  console.log('Usage: npm run usb -- --out=E:\\CaptionStage [--lexicon=story.yaml] [--model=base.en] [--cuda] [--no-whisper]');
  process.exit(out ? 0 : 1);
}
const dest = path.resolve(out);
const dist = path.join(ROOT, 'dist');
const version = require('../package.json').version;
const say = (m) => console.log(m);

function newest(pattern) {
  if (!fs.existsSync(dist)) return null;
  const hits = fs.readdirSync(dist).filter((n) => pattern.test(n)).map((n) => path.join(dist, n));
  return hits.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
}

const ENV_TEMPLATE = `# Caption Stage - settings for this drive.
# Paste your Soniox key after the = (or use the "Cloud API keys" panel in the app).
# Tip: make a separate key just for this drive so you can revoke it if the drive is lost.
SONIOX_API_KEY=
ENGINE=soniox
`;

const README = `CAPTION STAGE - PORTABLE DRIVE
==============================

Everything runs from this drive. Nothing is installed on the computer, and the
key, story file, logs and map memory stay here.

WINDOWS
  Double-click "Caption Stage.exe". The first start takes a few seconds.
  If Windows says "Windows protected your PC": click "More info", then "Run anyway".

LINUX
  Double-click Caption-Stage.AppImage. If nothing happens, copy it to your
  home folder, right-click > Properties > "Allow executing as program".
  Ubuntu 22.04+ may need:  sudo apt install libfuse2

BEFORE THE GAME
  1. Put your Soniox key in .env (or paste it in the app under "Cloud API keys").
  2. Replace data\\lexicon.yaml with the story of the day (see docs on GitHub:
     docs/CUSTOM-TERMS.md). The app reloads it when the file changes.
  3. Plug in the mic, pick it in the app, drag the stage window to the big screen.

WHAT'S HERE
  .env                 your API key (plain text, keep the drive safe)
  data\\lexicon.yaml    story of the day
  data\\sessions\\      transcripts of each session
  data\\world.json      map memory (what's been discussed)
  whisper\\             offline engine, used if the internet drops

Clearing map memory between campaigns: "Reset map memory" in the app.
`;

async function main() {
  const exe = newest(/^Caption-Stage-Portable-.*\.exe$/);
  const appImage = newest(/\.AppImage$/);
  if (!exe && !appImage) {
    console.error('No portable build found in dist/. Run "npm run dist:win" first (or download the build from GitHub Actions into dist/).');
    process.exit(1);
  }

  fs.mkdirSync(path.join(dest, 'data', 'sessions'), { recursive: true });
  say(`Drive folder: ${dest}`);

  if (exe) {
    if (!path.basename(exe).includes(version)) say(`  note: ${path.basename(exe)} is not version ${version}; rebuild with npm run dist:win`);
    fs.copyFileSync(exe, path.join(dest, 'Caption Stage.exe'));
    say(`  Windows program  <- ${path.basename(exe)}`);
  } else {
    say('  Windows program  skipped (no portable .exe in dist/)');
  }
  if (appImage) {
    fs.copyFileSync(appImage, path.join(dest, 'Caption-Stage.AppImage'));
    try { fs.chmodSync(path.join(dest, 'Caption-Stage.AppImage'), 0o755); } catch {}
    say(`  Linux program    <- ${path.basename(appImage)}`);
  } else {
    say('  Linux program    skipped (build it on Linux or take the AppImage from GitHub Actions)');
  }

  const envFile = path.join(dest, '.env');
  if (!fs.existsSync(envFile)) { fs.writeFileSync(envFile, ENV_TEMPLATE); say('  .env             created (paste your key into it)'); }
  else say('  .env             kept (already there)');

  const lexDest = path.join(dest, 'data', 'lexicon.yaml');
  const lexArg = opt('lexicon');
  if (lexArg) { fs.copyFileSync(path.resolve(lexArg), lexDest); say(`  lexicon          <- ${lexArg}`); }
  else if (!fs.existsSync(lexDest)) { fs.copyFileSync(path.join(ROOT, 'data', 'lexicon.example.yaml'), lexDest); say('  lexicon          example story (replace with yours)'); }
  else say('  lexicon          kept (already there)');

  fs.writeFileSync(path.join(dest, 'README.txt'), README.replace(/\n/g, '\r\n'));

  if (!args.includes('--no-whisper')) {
    const model = opt('model') || 'base.en';
    let lastPct = -1;
    const onProgress = ({ label, done, total }) => {
      const pct = total ? Math.floor((done / total) * 10) * 10 : -1;
      if (pct !== lastPct && pct >= 0) { lastPct = pct; process.stdout.write(`\r    ${label}: ${pct}%   `); }
    };
    const log = (m) => { if (lastPct >= 0) process.stdout.write('\n'); lastPct = -1; say(`    ${m}`); };
    say('  Offline engine (Windows):');
    await setupWhisper({ dest, platform: 'win32', variant: args.includes('--cuda') ? 'cuda' : 'cpu', model, onProgress, log });
    if (lastPct >= 0) process.stdout.write('\n');
    lastPct = -1;
    say('  Offline engine (Linux):');
    await setupWhisper({ dest, platform: 'linux', model, onProgress, log });
    if (lastPct >= 0) process.stdout.write('\n');
  }

  say('\nReady. Plug the drive into the game PC and run "Caption Stage.exe" from it.');
}

main().catch((err) => { console.error(`\nFailed: ${err.message}`); process.exit(1); });
