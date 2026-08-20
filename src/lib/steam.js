// Real Steam integration:
//  - install/run: resolves a name via Steam's public store search, hands off to
//    Steam's own client via steam:// — Steam does the actual downloading.
//  - list: reads the LOCAL Steam install (steamapps manifests) directly off disk —
//    no API key, no network, always matches what's actually installed.
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const groq = require('./groq');

function findSteamPath() {
  const candidates = ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'];
  return candidates.find((p) => fs.existsSync(path.join(p, 'steamapps'))) || null;
}

function readLibraryFolders(steamPath) {
  const vdfPath = path.join(steamPath, 'steamapps', 'libraryfolders.vdf');
  const libs = [steamPath];
  try {
    const text = fs.readFileSync(vdfPath, 'utf8');
    const matches = [...text.matchAll(/"path"\s*"([^"]+)"/g)];
    for (const m of matches) {
      const p = m[1].replace(/\\\\/g, '\\');
      if (!libs.includes(p)) libs.push(p);
    }
  } catch (_) {}
  return libs;
}

function listInstalledGamesDetailed() {
  const steamPath = findSteamPath();
  if (!steamPath) return null; // Steam not found locally
  const libs = readLibraryFolders(steamPath);
  const games = [];
  for (const lib of libs) {
    const appsDir = path.join(lib, 'steamapps');
    let files;
    try {
      files = fs.readdirSync(appsDir).filter((f) => /^appmanifest_\d+\.acf$/.test(f));
    } catch (_) {
      continue;
    }
    for (const f of files) {
      try {
        const text = fs.readFileSync(path.join(appsDir, f), 'utf8');
        const nameMatch = text.match(/"name"\s*"([^"]+)"/);
        const appidMatch = f.match(/^appmanifest_(\d+)\.acf$/);
        if (nameMatch && appidMatch) games.push({ name: nameMatch[1], appid: appidMatch[1] });
      } catch (_) {}
    }
  }
  return games;
}

function listInstalledGames() {
  const games = listInstalledGamesDetailed();
  return games === null ? null : games.map((g) => g.name);
}

// Resolves an informal/nickname mention ("бхоп яичко") against the REAL installed
// list. Cheap-model call constrained to pick an exact name from the list or say
// "none" — can't invent a game that isn't actually installed.
async function resolveGameByFuzzyName(query) {
  const games = listInstalledGamesDetailed();
  if (!games || games.length === 0) return null;

  const exact = games.find((g) => g.name.toLowerCase() === query.toLowerCase());
  if (exact) return exact;
  const substring = games.find((g) => g.name.toLowerCase().includes(query.toLowerCase()));
  if (substring) return substring;

  let answer;
  try {
    answer = await groq.complete({
      system:
        'Сопоставь неформальное упоминание игры с ТОЧНЫМ названием из списка установленных игр. ' +
        'Матчи разрешены ТОЛЬКО если это буквально та же самая игра, названная неформально/сокращённо/с опечаткой ' +
        '(например "БФ 6" = "Battlefield 6", "кс2" = "Counter-Strike 2"). ' +
        'КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО сопоставлять по тематике или смыслу — если это не то же самое, а просто похожая ' +
        'область (например "твитч" — это НЕ игра и НЕ "OBS Studio", это сайт, даже если оба про стриминг) — отвечай "none". ' +
        'При любом сомнении отвечай "none". Ответ — ровно "none" или ТОЧНО одно название из списка, без пояснений.',
      prompt: `Список установленных игр:\n${games.map((g) => g.name).join('\n')}\n\nПользователь имел в виду: "${query}"`,
      forceModel: 'default',
      maxTokens: 40,
    });
  } catch (_) {
    return null;
  }

  const picked = games.find((g) => g.name.toLowerCase() === (answer || '').trim().toLowerCase());
  return picked || null; // reject anything the model returns that isn't literally in the list
}

async function search(query) {
  const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&cc=us&l=russian`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Steam API error ${res.status}`);
  const data = await res.json();
  return (data.items || []).filter((i) => i.type === 'app');
}

function stripSteamNoise(text) {
  return text
    .replace(/\b(в|через|на)\s*стим[еа]?\b/gi, '')
    .replace(/\bstea?m\b/gi, '')
    .replace(/[.!?]+$/, '')
    .trim();
}

// Broad on purpose — ANY message mentioning "стим"/"steam" is handled for real here,
// never left for the LLM to guess at. Install/run verbs win when present; everything
// else (questions, follow-ups, "а в стиме?") safely defaults to the real local library
// list instead of risking a hallucinated answer.
function detectIntent(message) {
  const m = (message || '').trim();
  if (!/стим|steam/i.test(m)) return null;

  const installVerb = m.match(/(?:скачай|установи)\s+(.+)/i);
  if (installVerb) return { type: 'install', query: stripSteamNoise(installVerb[1]) };

  const runVerb = m.match(/(?:запусти|открой|включи)\s+(.+)/i);
  if (runVerb) return { type: 'run', query: stripSteamNoise(runVerb[1]) };

  return { type: 'list' };
}

async function handle(intent) {
  if (intent.type === 'list') {
    const games = listInstalledGames();
    if (games === null) return 'Не нашёл локальную установку Steam на этом ПК, сэр.';
    if (games.length === 0) return 'В Steam на этом ПК ничего не установлено, сэр.';
    return `Установлено ${games.length} игр, сэр:\n` + games.map((g) => `- ${g}`).join('\n');
  }

  let items;
  try {
    items = await search(intent.query);
  } catch (err) {
    return `Не смог обратиться к Steam, сэр: ${err.message}`;
  }

  if (!items.length) return `Не нашёл "${intent.query}" в Steam, сэр. Может, опечатка?`;
  const match = items[0]; // storesearch already ranks by relevance

  const uri = intent.type === 'install' ? `steam://install/${match.id}` : `steam://run/${match.id}`;
  exec(`start "" "${uri}"`, { shell: 'cmd.exe' }, () => {});

  return intent.type === 'install'
    ? `Открываю Steam и запускаю установку "${match.name}", сэр. Дальше сам Steam покажет прогресс.`
    : `Запускаю "${match.name}" через Steam, сэр.`;
}

module.exports = { detectIntent, handle, resolveGameByFuzzyName };
