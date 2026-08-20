const fs = require('fs');
const path = require('path');
const config = require('./config');

let activeWin = null;
try {
  activeWin = require('active-win');
} catch (_) {
  // optional dep may not be installed yet in dev
}

const NUDGE_PHRASES = [
  'Сэр, вы уже {H} ч. в {app}. Может, поработаем?',
  'Засиделись в {app} на {H} ч. — не пора ли делом заняться, сэр?',
  '{H} часа непрерывно в {app}, сэр. Продолжаем чилить или переключаемся на работу?',
];

let paused = false;
let pollTimer = null;
let onNudgeCb = null;

let current = { app: null, title: null, since: 0 };
let continuousNonWorkSince = null;
let lastNudgeAt = 0;
let snoozedUntil = 0;

// In-memory only (never written to disk) — just enough for "what was I doing
// N minutes ago" without keeping a permanent timestamped log around.
const RECENT_LOG_MAX_MS = 60 * 60 * 1000; // 1h is plenty, then it falls off
let recentLog = [];

function dayFile(date = new Date()) {
  const dir = path.join(config.userDataDir(), 'activity');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const key = date.toISOString().slice(0, 10);
  return path.join(dir, `${key}.json`);
}

function readDay(date) {
  try {
    return JSON.parse(fs.readFileSync(dayFile(date), 'utf8'));
  } catch (_) {
    return { appTotals: {} };
  }
}

function writeDay(data, date) {
  fs.writeFileSync(dayFile(date), JSON.stringify(data, null, 2), 'utf8');
}

function addSeconds(appName, title, seconds) {
  if (!appName || seconds <= 0) return;
  const cfg = config.getFull();
  if (cfg.blocklist.includes(appName)) return;
  if (/incognito|inprivate|приватн/i.test(title || '')) return;

  const data = readDay();
  if (!data.appTotals[appName]) data.appTotals[appName] = { seconds: 0, lastTitle: title };
  data.appTotals[appName].seconds += seconds;
  data.appTotals[appName].lastTitle = title;
  writeDay(data);
}

function isWorkApp(appName) {
  const cfg = config.getFull();
  return cfg.workApps.some((w) => w.toLowerCase() === (appName || '').toLowerCase());
}

function withinWorkHours(cfg, now = new Date()) {
  const day = now.getDay(); // 0 Sun .. 6 Sat
  if (!cfg.workHours.days.includes(day)) return false;
  const [sh, sm] = cfg.workHours.start.split(':').map(Number);
  const [eh, em] = cfg.workHours.end.split(':').map(Number);
  const minutes = now.getHours() * 60 + now.getMinutes();
  return minutes >= sh * 60 + sm && minutes <= eh * 60 + em;
}

function checkNudge(now) {
  if (paused || !onNudgeCb) return;
  const cfg = config.getFull();
  if (!withinWorkHours(cfg, now)) return;
  if (now.getTime() < snoozedUntil) return;
  if (isWorkApp(current.app)) {
    continuousNonWorkSince = null;
    return;
  }
  if (!continuousNonWorkSince) {
    continuousNonWorkSince = now.getTime();
    return;
  }
  const elapsedMin = (now.getTime() - continuousNonWorkSince) / 60000;
  if (elapsedMin < cfg.nudgeThresholdMinutes) return;
  if (now.getTime() - lastNudgeAt < cfg.nudgeThresholdMinutes * 60000) return; // don't spam

  lastNudgeAt = now.getTime();
  const hours = (elapsedMin / 60).toFixed(1);
  const phrase = NUDGE_PHRASES[Math.floor(Math.random() * NUDGE_PHRASES.length)];
  const text = phrase.replace('{H}', hours).replace('{app}', current.app || 'этом приложении');
  onNudgeCb(text);
}

async function poll() {
  if (paused || !activeWin) return;
  let win;
  try {
    win = await activeWin();
  } catch (_) {
    return;
  }
  const now = new Date();
  const appName = win?.owner?.name || null;
  const title = win?.title || null;

  if (current.app) {
    const elapsed = (Date.now() - current.since) / 1000;
    addSeconds(current.app, current.title, elapsed);
  }
  current = { app: appName, title, since: Date.now() };

  if (appName) {
    recentLog.push({ app: appName, title, at: Date.now() });
    const cutoff = Date.now() - RECENT_LOG_MAX_MS;
    recentLog = recentLog.filter((e) => e.at >= cutoff);
  }

  checkNudge(now);
}

function start({ onNudge } = {}) {
  onNudgeCb = onNudge || null;
  const cfg = config.getFull();
  pollTimer = setInterval(poll, cfg.pollIntervalMs);
}

function stop() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

function setPaused(value) {
  paused = value;
  if (paused) {
    current = { app: null, title: null, since: 0 };
    continuousNonWorkSince = null;
    recentLog = [];
  }
}

function getRecentActivityText(minutes) {
  const cutoff = Date.now() - minutes * 60000;
  const entries = recentLog.filter((e) => e.at >= cutoff);
  if (entries.length === 0) return 'За это время не заметил активности, сэр (или мониторинг был на паузе).';

  const seen = [];
  for (const e of entries) {
    if (seen[seen.length - 1] !== e.app) seen.push(e.app);
  }
  return `За последние ${minutes} мин. переключался между: ${seen.join(' → ')}, сэр.`;
}

function snooze(minutes) {
  snoozedUntil = Date.now() + minutes * 60000;
  continuousNonWorkSince = null;
}

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (h > 0) return `${h}ч ${m}м`;
  return `${m}м`;
}

async function getTodaySummaryText() {
  const data = readDay();
  const entries = Object.entries(data.appTotals || {}).sort((a, b) => b[1].seconds - a[1].seconds);
  if (entries.length === 0) return 'Сегодня ещё нет данных по активности, сэр.';
  const lines = entries.slice(0, 10).map(([app, v]) => `${app} — ${formatDuration(v.seconds)}`);
  return `Сводка за сегодня:\n${lines.join('\n')}`;
}

function getMinutesToday(query) {
  const data = readDay();
  const q = (query || '').toLowerCase();
  for (const [app, v] of Object.entries(data.appTotals || {})) {
    if (app.toLowerCase().includes(q) || (v.lastTitle || '').toLowerCase().includes(q)) {
      return Math.round(v.seconds / 60);
    }
  }
  return null;
}

module.exports = {
  start,
  stop,
  setPaused,
  snooze,
  getTodaySummaryText,
  getMinutesToday,
  getRecentActivityText,
  readDay,
  dayFile,
};
