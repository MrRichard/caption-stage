// API keys entered in the app (for builds where there's no .env).
//
// Installed: encrypted with the OS keychain via Electron safeStorage (DPAPI on
// Windows, libsecret/kwallet on Linux) and stored in data/secrets.json. A key in
// .env or the environment always wins, so development keeps working as before.
//
// Portable (USB drive): OS encryption is tied to one computer, so keys are kept
// in the drive's own .env instead and travel with the drive.
const fs = require('fs');
const path = require('path');
const { safeStorage } = require('electron');

const ENV_NAMES = { soniox: 'SONIOX_API_KEY', deepgram: 'DEEPGRAM_API_KEY' };

/** Set or remove NAME=value in a .env file, keeping its other lines and comments. */
function writeEnvVar(file, name, value) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const i = lines.findIndex((l) => l.trim().startsWith(`${name}=`));
  const line = `${name}=${value || ''}`;
  if (i >= 0) lines[i] = line; else lines.push(line);
  fs.writeFileSync(file, lines.join('\n').replace(/\n*$/, '\n'));
}

class Secrets {
  constructor(dataDir, portableEnvFile = null) {
    this.file = path.join(dataDir, 'secrets.json');
    this.envFile = portableEnvFile;
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
    this.fromEnv = new Set(Object.values(ENV_NAMES).filter((n) => process.env[n]));
  }

  /** Put stored keys into process.env (unless .env/environment already set them). */
  apply() {
    if (this.envFile) return; // portable: the drive's .env was already loaded
    for (const [engine, envName] of Object.entries(ENV_NAMES)) {
      if (this.fromEnv.has(envName) || !this.data[engine]) continue;
      try {
        process.env[envName] = safeStorage.decryptString(Buffer.from(this.data[engine], 'base64'));
      } catch { /* unreadable on this machine/user; ignore */ }
    }
  }

  set(engine, key) {
    const envName = ENV_NAMES[engine];
    if (!envName) throw new Error(`No API key needed for ${engine}`);
    const value = (key || '').trim();
    if (this.envFile) {
      writeEnvVar(this.envFile, envName, value);
      if (value) process.env[envName] = value; else delete process.env[envName];
      return;
    }
    if (!value) {
      delete this.data[engine];
      if (!this.fromEnv.has(envName)) delete process.env[envName];
    } else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is not available; put the key in .env instead');
      this.data[engine] = safeStorage.encryptString(value).toString('base64');
      if (!this.fromEnv.has(envName)) process.env[envName] = value;
    }
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }

  /** Which engines have a key, and where it came from. Never returns the key itself. */
  status() {
    const out = Object.fromEntries(Object.entries(ENV_NAMES).map(([engine, envName]) => [
      engine,
      this.envFile ? (process.env[envName] ? 'drive' : null)
        : this.fromEnv.has(envName) ? 'env' : this.data[engine] ? 'saved' : null,
    ]));
    out.portable = !!this.envFile;
    return out;
  }
}

module.exports = { Secrets, ENV_NAMES, writeEnvVar };
