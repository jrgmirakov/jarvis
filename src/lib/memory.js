const fs = require('fs');
const path = require('path');
const config = require('./config');
const groq = require('./groq');

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // check every 6h, cheap
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function memoryPath() {
  return path.join(config.userDataDir(), 'memory.json');
}

function activityDir() {
  return path.join(config.userDataDir(), 'activity');
}

function readMemory() {
  try {
    return JSON.parse(fs.readFileSync(memoryPath(), 'utf8'));
  } catch (_) {
    return { digest: '', lastCompressedAt: Date.now() };
  }
}

function writeMemory(mem) {
  fs.writeFileSync(memoryPath(), JSON.stringify(mem, null, 2), 'utf8');
}

function getDigest() {
  return readMemory().digest || '';
}

function collectActivityText() {
  const dir = activityDir();
  if (!fs.existsSync(dir)) return { text: '', files: [] };
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const totals = {};
  for (const f of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      for (const [app, v] of Object.entries(data.appTotals || {})) {
        totals[app] = (totals[app] || 0) + v.seconds;
      }
    } catch (_) {}
  }
  const lines = Object.entries(totals)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([app, sec]) => `${app}: ${Math.round(sec / 60)} мин`);
  return { text: lines.join('\n'), files };
}

async function compress() {
  const { text, files } = collectActivityText();
  if (!text) {
    writeMemory({ ...readMemory(), lastCompressedAt: Date.now() });
    return;
  }

  const prevDigest = getDigest();
  const prompt =
    `Вот агрегированная активность пользователя за последние ~30 дней (приложение: минуты):\n${text}\n\n` +
    (prevDigest ? `Предыдущая память о пользователе: ${prevDigest}\n\n` : '') +
    'Выдели 3-5 кратких устойчивых фактов/паттернов о привычках пользователя (не пересказывай цифры дословно, только выводы). Максимально сжато, по-русски, списком.';

  let digest = prevDigest;
  try {
    digest = await groq.complete({
      system: 'Ты сжимаешь данные активности в краткие устойчивые факты о пользователе для долгосрочной памяти ассистента.',
      prompt,
      forceModel: 'default',
      maxTokens: 200,
    });
  } catch (err) {
    console.error('memory compress failed, keeping old digest', err);
  }

  writeMemory({ digest, lastCompressedAt: Date.now() });

  // hard purge of raw logs that were folded in
  for (const f of files) {
    try {
      fs.unlinkSync(path.join(activityDir(), f));
    } catch (_) {}
  }
}

function maybeRunCompression() {
  const mem = readMemory();
  if (Date.now() - (mem.lastCompressedAt || 0) >= THIRTY_DAYS_MS) {
    compress().catch((err) => console.error('memory compression error', err));
  }
}

function init() {
  if (!fs.existsSync(memoryPath())) writeMemory({ digest: '', lastCompressedAt: Date.now() });
  maybeRunCompression();
  setInterval(maybeRunCompression, CHECK_INTERVAL_MS);
}

module.exports = { init, getDigest, compress };
