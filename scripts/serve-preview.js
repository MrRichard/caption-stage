// Serves src/renderer over http://localhost:5178 so the display can be previewed
// in a normal browser (it runs a built-in demo when Electron isn't present).
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', 'src', 'renderer');
const port = Number(process.env.PORT || 5178);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/') { res.writeHead(302, { Location: '/display/index.html' }).end(); return; }
  const file = path.join(root, url === '/' ? 'display/index.html' : url);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`preview on http://localhost:${port}/display/index.html`));
