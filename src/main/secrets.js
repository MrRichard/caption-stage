// API keys entered in the app (for installed builds where there's no .env).
// Encrypted with the OS keychain via Electron safeStorage (DPAPI on Windows,
// libsecret/kwallet on Linux) and stored in data/secrets.json. A key in .env or
// the environment always wins, so development keeps working as before.
const fs = require('fs');
const path = require('path');
const { safeStorage } = require('electron');

const ENV_NAMES = { soniox: 'SONIOX_API_KEY', deepgram: 'DEEPGRAM_API_KEY' };

class Secrets {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'secrets.json');
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
    this.fromEnv = new Set(Object.values(ENV_NAMES).filter((n) => process.env[n]));
  }

  /** Put stored keys into process.env (unless .env/environment already set them). */
  apply() {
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
    if (!key) {
      delete this.data[engine];
      if (!this.fromEnv.has(envName)) delete process.env[envName];
    } else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is not available; put the key in .env instead');
      this.data[engine] = safeStorage.encryptString(key.trim()).toString('base64');
      if (!this.fromEnv.has(envName)) process.env[envName] = key.trim();
    }
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }

  /** Which engines have a key, and where it came from. Never returns the key itself. */
  status() {
    return Object.fromEntries(Object.entries(ENV_NAMES).map(([engine, envName]) => [
      engine,
      this.fromEnv.has(envName) ? 'env' : this.data[engine] ? 'saved' : null,
    ]));
  }
}

module.exports = { Secrets, ENV_NAMES };
