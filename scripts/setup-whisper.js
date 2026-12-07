#!/usr/bin/env node
// Installs the offline Whisper engine into ./whisper (git-ignored).
//
//   npm run setup-whisper                    auto: CUDA build if an NVIDIA GPU is found, else CPU
//   npm run setup-whisper -- --cpu           force the small CPU build
//   npm run setup-whisper -- --model=base.en smaller/faster model (base.en, small.en, medium.en)
//   npm run setup-whisper -- --force         re-download even if already installed
const path = require('path');
const { setupWhisper, MODELS, DEFAULT_MODEL } = require('../src/main/whisper-setup');

const args = process.argv.slice(2);
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
if (args.includes('--help')) {
  console.log(`Usage: npm run setup-whisper -- [--cpu|--cuda] [--model=${Object.keys(MODELS).join('|')}] [--force] [--dest=DIR]`);
  process.exit(0);
}

const mb = (n) => (n / 1048576).toFixed(0);
let lastLine = '';
setupWhisper({
  dest: path.resolve(opt('dest') || path.join(__dirname, '..')),
  variant: args.includes('--cpu') ? 'cpu' : args.includes('--cuda') ? 'cuda' : 'auto',
  model: opt('model') || DEFAULT_MODEL,
  force: args.includes('--force'),
  log: (m) => { if (lastLine) process.stdout.write('\n'); lastLine = ''; console.log(m); },
  onProgress: ({ label, done, total }) => {
    lastLine = `  ${label}: ${mb(done)}${total ? ` / ${mb(total)} MB (${Math.round((done / total) * 100)}%)` : ' MB'}`;
    process.stdout.write(`\r${lastLine}   `);
  },
}).then(({ exe, model }) => {
  if (lastLine) process.stdout.write('\n');
  console.log(`\nDone.\n  server: ${exe}\n  model:  ${model}\nPick "Local Whisper" in the app, or start with: npm start -- --engine=whisper`);
}).catch((err) => {
  console.error(`\nSetup failed: ${err.message}`);
  process.exit(1);
});
