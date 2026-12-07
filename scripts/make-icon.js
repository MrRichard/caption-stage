// Renders build/icon.png (1024x1024) from the SVG below. Run: npm run icon
// electron-builder turns it into the Windows .ico and Linux icon sizes.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#16202e"/><stop offset="1" stop-color="#05070b"/>
    </linearGradient>
  </defs>
  <rect x="32" y="32" width="960" height="960" rx="200" fill="url(#bg)"/>
  <!-- fading caption lines -->
  <rect x="190" y="250" width="440" height="44" rx="22" fill="#fff" opacity="0.18"/>
  <rect x="190" y="340" width="560" height="52" rx="26" fill="#fff" opacity="0.38"/>
  <rect x="190" y="440" width="500" height="64" rx="32" fill="#fff" opacity="0.7"/>
  <rect x="190" y="560" width="644" height="84" rx="42" fill="#fff"/>
  <!-- map nodes -->
  <line x1="300" y1="790" x2="520" y2="740" stroke="#9fb0c8" stroke-width="14" opacity="0.7"/>
  <line x1="520" y1="740" x2="730" y2="800" stroke="#9fb0c8" stroke-width="14" opacity="0.7"/>
  <circle cx="300" cy="790" r="46" fill="#ffd166"/>
  <circle cx="520" cy="740" r="56" fill="#4cc9f0"/>
  <circle cx="730" cy="800" r="40" fill="#ff6b6b"/>
</svg>`;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  // Offscreen rendering: works without a visible window or GPU.
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, useContentSize: true,
    webPreferences: { offscreen: true } });
  const tmp = path.join(app.getPath('temp'), 'caption-stage-icon.html');
  fs.writeFileSync(tmp, `<body style="margin:0;background:transparent;overflow:hidden">${SVG}</body>`);
  const frame = new Promise((resolve) => win.webContents.on('paint', (_e, _dirty, image) => resolve(image)));
  await win.loadFile(tmp);
  const img = await frame;
  const out = path.join(__dirname, '..', 'build', 'icon.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, img.resize({ width: 1024, height: 1024 }).toPNG());
  console.log('wrote', out, img.getSize());
  app.quit();
}).catch((err) => { console.error(err); app.exit(1); });
