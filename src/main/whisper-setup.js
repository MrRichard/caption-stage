// Downloads the offline Whisper engine (whisper.cpp server + a model) into
// <dest>/whisper/. Used by `npm run setup-whisper` and by the app's first-run
// "Download offline engine" button. Nothing here is committed to git.
//
// Pinned to a known-good whisper.cpp release so every install gets the same
// files; models are checked against their published SHA-256.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { serverName } = require('./engines/whisper');

const RELEASE = 'b5907';
const RELEASE_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${RELEASE}`;
const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';

const BUILDS = {
  'win32-cuda': { file: 'whisper-bin-win-cuda-12.4.0-x64.zip', size: '~770 MB', note: 'NVIDIA GPU (fast)' },
  'win32-cpu': { file: 'whisper-bin-x64.zip', size: '~9 MB', note: 'CPU only (slower)' },
  'linux-cpu': { file: 'whisper-bin-ubuntu-x64.tar.gz', size: '~10 MB', note: 'CPU only' },
};

const MODELS = {
  'base.en': { size: '148 MB', sha256: 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002' },
  'small.en': { size: '488 MB', sha256: 'c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d' },
  'medium.en': { size: '1.5 GB', sha256: 'cc37e93478338ec7700281a7ac30a10128929eb8f427dda2e865faa8f6da4356' },
};
const DEFAULT_MODEL = 'small.en';

function hasNvidiaGpu() {
  try { execFileSync('nvidia-smi', ['-L'], { stdio: 'ignore', timeout: 5000, windowsHide: true }); return true; } catch { return false; }
}

/** Which server build fits this machine. variant: 'auto' | 'cuda' | 'cpu'. */
function pickBuild(variant = 'auto', platform = process.platform) {
  const native = platform === process.platform;
  if (platform === 'win32') {
    if (native && process.arch !== 'x64') throw new Error('Only 64-bit Intel/AMD Windows is supported for the offline engine');
    const cuda = variant === 'cuda' || (variant === 'auto' && native && hasNvidiaGpu());
    return { key: cuda ? 'win32-cuda' : 'win32-cpu', ...BUILDS[cuda ? 'win32-cuda' : 'win32-cpu'] };
  }
  if (platform === 'linux' && (!native || process.arch === 'x64')) return { key: 'linux-cpu', ...BUILDS['linux-cpu'] };
  throw new Error(`No prebuilt whisper-server for ${platform}/${process.arch}; build whisper.cpp yourself (see README: Local Whisper)`);
}

async function download(url, file, { onProgress, label, sha256 } = {}) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  let done = 0;
  let lastTick = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (chunk) => {
    done += chunk.length;
    hash.update(chunk);
    const now = Date.now();
    if (onProgress && (now - lastTick > 250 || done === total)) {
      lastTick = now;
      onProgress({ label, done, total });
    }
  });
  const tmp = `${file}.part`;
  await pipeline(body, fs.createWriteStream(tmp));
  if (sha256 && hash.digest('hex') !== sha256) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`${label}: checksum mismatch, download was corrupted; try again`);
  }
  fs.renameSync(tmp, file);
  onProgress?.({ label, done, total: total || done });
}

function extract(archive, into) {
  fs.mkdirSync(into, { recursive: true });
  // tar ships with Windows 10+ and reads .zip as well as .tar.gz.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  try {
    execFileSync(tar, ['-xmf', archive, '-C', into], { stdio: 'ignore', windowsHide: true });
  } catch (err) {
    // Windows (and FAT/exFAT drives) can't create the archive's symlinks; fixed below.
    if (!/\.tar\.gz$/.test(archive)) throw err;
  }
  // Linux libraries are linked by name (libwhisper.so.1 -> libwhisper.so.1.9.6).
  // Replace each link with a real copy so the folder works on any drive.
  const links = execFileSync(tar, ['-tvf', archive], { encoding: 'utf8', windowsHide: true })
    .split(/\r?\n/)
    .map((l) => l.match(/^l\S*\s.*\s(\S+) -> (\S+)$/))
    .filter(Boolean)
    .map(([, name, target]) => ({ name: path.join(into, name), target: path.join(into, path.dirname(name), target) }));
  for (let pass = 0; pass < 4 && links.length; pass++) {
    for (let i = links.length - 1; i >= 0; i--) {
      const { name, target } = links[i];
      let isRealFile = false;
      try { isRealFile = fs.lstatSync(name).isFile(); } catch {}
      if (isRealFile) { links.splice(i, 1); continue; }
      if (!fs.existsSync(target)) continue; // target is itself a link not copied yet
      fs.rmSync(name, { force: true });
      fs.copyFileSync(target, name);
      links.splice(i, 1);
    }
  }
}

function findServer(dir, platform = process.platform) {
  if (!fs.existsSync(dir)) return null;
  for (const f of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (f.isFile() && serverName(platform).test(f.name)) return path.join(f.parentPath || f.path, f.name);
  }
  return null;
}

/**
 * Install into <dest>/whisper. Skips parts that are already there unless force.
 * Returns { exe, model, build }.
 */
async function setupWhisper({ dest, variant = 'auto', model = DEFAULT_MODEL, force = false, platform = process.platform, onProgress, log = () => {} } = {}) {
  if (!MODELS[model]) throw new Error(`Unknown model "${model}". Choose: ${Object.keys(MODELS).join(', ')}`);
  const root = path.join(dest, 'whisper');
  const modelsDir = path.join(root, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });

  let exe = force ? null : findServer(root, platform);
  const build = pickBuild(variant, platform);
  if (!exe) {
    log(`Downloading whisper-server ${RELEASE} (${build.note}, ${build.size})…`);
    const archive = path.join(root, build.file);
    await download(`${RELEASE_URL}/${build.file}`, archive, { onProgress, label: 'whisper-server' });
    log('Unpacking…');
    extract(archive, root);
    fs.rmSync(archive, { force: true });
    exe = findServer(root, platform);
    if (!exe) throw new Error('whisper-server was not found in the downloaded archive');
    if (platform !== 'win32') { try { fs.chmodSync(exe, 0o755); } catch { /* FAT/exFAT drives have no exec bit */ } }
  } else {
    log(`whisper-server already installed: ${exe}`);
  }

  const modelFile = path.join(modelsDir, `ggml-${model}.bin`);
  if (force || !fs.existsSync(modelFile)) {
    log(`Downloading model ${model} (${MODELS[model].size})…`);
    await download(`${MODEL_URL}/ggml-${model}.bin`, modelFile, { onProgress, label: `model ${model}`, sha256: MODELS[model].sha256 });
  } else {
    log(`Model already installed: ${modelFile}`);
  }
  return { exe, model: modelFile, build: build.key };
}

module.exports = { setupWhisper, pickBuild, hasNvidiaGpu, MODELS, BUILDS, RELEASE, DEFAULT_MODEL };
