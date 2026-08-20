const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  workHours: { days: [1, 2, 3, 4, 5], start: '09:00', end: '22:00' },
  nudgeThresholdMinutes: 120,
  snoozeMinutes: 60,
  workApps: ['Code.exe', 'WindowsTerminal.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe'],
  blocklist: ['KeePass.exe', 'KeePassXC.exe', '1Password.exe', 'Bitwarden.exe'],
  logRetentionDays: 30,
  maxHistoryMessages: 6,
  maxReplyTokens: 400,
  pollIntervalMs: 5000,
  wakeWordEnabled: true,
  ttsEnabled: true,
  models: {
    // gpt-oss models are the only ones on this account with reliable structured
    // tool-calling (verified directly against the API) — llama-3.1/3.3 either
    // fake it as plain text or error out with tool_use_failed.
    // Defaulting to 120b: quality of reasoning/tool routing matters more than
    // shaving cost on the main chat path now.
    default: 'openai/gpt-oss-120b',
    heavy: 'openai/gpt-oss-120b',
    vision: 'llama-4-scout-17b-16e-instruct', // unavailable on this account for now — see friendlyError
    coder: 'openai/gpt-oss-120b',
  },
  reminderActions: {
    yes: { openApps: ['code', 'yandexmusic'] },
  },
  appPaths: {
    yandexMusic: 'C:\\Users\\Said\\AppData\\Local\\Programs\\YandexMusic\\Яндекс Музыка.exe',
  },
};

let cache = null;

function userDataDir() {
  const dir = app.getPath('userData');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function configPath() {
  return path.join(userDataDir(), 'jarvis-config.json');
}

function secretPath() {
  return path.join(userDataDir(), 'jarvis-secret.bin');
}

function load() {
  if (cache) return cache;
  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch (_) {
    // no config yet — use defaults
  }
  cache = { ...DEFAULTS, ...stored };
  return cache;
}

function save() {
  fs.writeFileSync(configPath(), JSON.stringify(cache, null, 2), 'utf8');
}

function bootstrapApiKeyFromEnv() {
  if (getApiKey()) return;
  const envPath = path.join(__dirname, '..', '..', '.env');
  let key = process.env.GROQ_API_KEY;
  if (!key && fs.existsSync(envPath)) {
    const line = fs.readFileSync(envPath, 'utf8').split('\n').find((l) => l.startsWith('GROQ_API_KEY='));
    if (line) key = line.split('=').slice(1).join('=').trim();
  }
  if (key) setApiKey(key);
}

function setApiKey(key) {
  const dir = userDataDir();
  if (safeStorage.isEncryptionAvailable()) {
    fs.writeFileSync(secretPath(), safeStorage.encryptString(key));
  } else {
    fs.writeFileSync(secretPath(), Buffer.from(key, 'utf8'));
  }
}

function getApiKey() {
  try {
    const buf = fs.readFileSync(secretPath());
    if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(buf);
    return buf.toString('utf8');
  } catch (_) {
    return null;
  }
}

function getPublicConfig() {
  const c = load();
  const { models, ...rest } = c;
  return rest; // don't leak model routing internals or secrets to renderer needlessly
}

function updateConfig(patch) {
  const c = load();
  cache = { ...c, ...patch };
  save();
  return getPublicConfig();
}

function getFull() {
  return load();
}

module.exports = {
  load,
  getFull,
  getPublicConfig,
  updateConfig,
  getApiKey,
  setApiKey,
  bootstrapApiKeyFromEnv,
  userDataDir,
};
