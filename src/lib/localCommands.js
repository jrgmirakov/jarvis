// Zero-token answers: patterns handled here never touch Groq. Kept deliberately
// small — anything that needs real-world knowledge (app names, URLs, Steam,
// search) now goes through Groq's tool-calling in groq.js/tools.js instead of
// a growing pile of regexes here.
const activityTracker = require('./activityTracker');

function tryHandle(message) {
  if (!message) return null;
  const m = message.trim();

  if (/^(который час|сколько времени)\??$/i.test(m)) {
    const now = new Date();
    return `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}, сэр.`;
  }

  if (/^(какое сегодня число|какая сегодня дата)\??$/i.test(m)) {
    const now = new Date();
    return now.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  const playedMatch = m.match(/сколько (?:я )?(?:сегодня )?(?:играл|сидел|провел|провёл)(?: в| на)?\s+(.+)/i);
  if (playedMatch) {
    const minutes = activityTracker.getMinutesToday(playedMatch[1].trim());
    if (minutes === null) return `Пока не вижу активности по "${playedMatch[1].trim()}" сегодня, сэр.`;
    const h = Math.floor(minutes / 60);
    const mm = minutes % 60;
    return h > 0 ? `${h}ч ${mm}м сегодня, сэр.` : `${mm}м сегодня, сэр.`;
  }

  const recentMatch = m.match(/что\s+(?:я\s+)?дела[лю]\S*\s+(?:за\s+)?последн\S*\s*(\d+)?\s*минут/i);
  if (recentMatch) {
    const minutes = recentMatch[1] ? parseInt(recentMatch[1], 10) : 10;
    return activityTracker.getRecentActivityText(minutes);
  }

  return null; // fall through to Groq (now with real tool-calling)
}

module.exports = { tryHandle };
