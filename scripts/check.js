// Syntax-checks every JS file in src/ and scripts/ (no dependencies needed).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const files = [];
(function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory() && f.name !== 'node_modules') walk(p);
    else if (f.name.endsWith('.js')) files.push(p);
  }
})(path.join(root, 'src'));
fs.readdirSync(__dirname).filter((f) => f.endsWith('.js')).forEach((f) => files.push(path.join(__dirname, f)));

let bad = 0;
for (const f of files) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { bad++; console.log(`✗ ${path.relative(root, f)}\n${e.stderr}`); }
}
console.log(`${files.length - bad}/${files.length} files OK`);
process.exit(bad ? 1 : 0);
