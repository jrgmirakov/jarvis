// Real function-calling: instead of hand-written regex per phrasing, Groq itself
// picks which of these safe, fixed functions to call and with what arguments —
// using its own knowledge (URLs, common abbreviations) instead of my guesswork.
// Execution is still 100% local, still limited to this exact list — the model
// cannot execute arbitrary code or reach anything outside these functions.
const { shell, clipboard, desktopCapturer, screen } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const steam = require('./steam');
const installedPrograms = require('./installedPrograms');
const activityTracker = require('./activityTracker');
const localVision = require('./localVision');
const state = require('./state');

const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'open_url',
      description: 'Open a website in the default browser. Use ONLY when you are confident of the exact URL (Twitch, YouTube, GitHub, Gmail, VK, etc.). If you are not sure of the exact URL, use find_and_open instead of guessing.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Full URL, must start with https:// or http://' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Open a search-results page for a query.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          engine: { type: 'string', enum: ['google', 'youtube'] },
        },
        required: ['query', 'engine'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_and_open',
      description: 'Actually search the web for the real official site/page of something you are NOT sure about (unusual app, niche website, ambiguous name) and open the real top result — use this instead of guessing a URL or giving up.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_app',
      description: 'Try to launch a locally installed desktop application by name (VS Code, Notepad, Discord, Calculator, etc.). ' +
        'ONLY for things that are clearly native desktop software. If the name could plausibly be a website, streaming ' +
        'platform, or online service (Kick, Twitch, any "X.com"-sounding thing) — use open_url instead, you know the URL.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'steam_list_installed',
      description: "List the games actually installed in the user's local Steam library. Use for any question about what Steam games the user has.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'steam_launch_or_install',
      description: 'Launch a Steam game the user already owns, or install one they do not — resolves nicknames/abbreviations against the real local library first.',
      parameters: {
        type: 'object',
        properties: {
          game: { type: 'string', description: 'Game name as the user said it, even informal' },
          action: { type: 'string', enum: ['run', 'install'] },
        },
        required: ['game', 'action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_installed_programs',
      description: "List all software installed on the user's PC (from Windows). Use for general 'what's installed' questions not specific to Steam.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_web_and_read',
      description: 'Actually search the web and read a real answer back (not just open a browser tab) — use this when the user wants information/an answer, e.g. "что такое X", "загугли X и скажи". Tries Wikipedia, falls back to a general web summary.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recent_activity',
      description: 'What windows/apps the user was actually using over the last N minutes.',
      parameters: { type: 'object', properties: { minutes: { type: 'number' } }, required: ['minutes'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_screen',
      description: "OCR the user's current screen (whatever is visible right now, no manual selection needed) and return the text on it. Use when the user asks about an error/text currently on screen without selecting a region themselves.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_clipboard',
      description: 'Read the text currently in the clipboard — use when the user refers to something they copied.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculate',
      description: 'Evaluate an arithmetic expression precisely (avoids doing mental math wrong).',
      parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get real current weather for a city (no API key needed, real data).',
      parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'system_info',
      description: "Real battery/disk/CPU/RAM status of the user's PC.",
      parameters: { type: 'object', properties: {} },
    },
  },
];

// Real lookup for "what's the actual URL of X" — no guessing. Scrapes DuckDuckGo's
// keyless HTML search (same one people curl for scripts, no API key needed) and
// returns the first real result, decoded from DDG's redirect wrapper.
async function findRealUrl(name) {
  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(name + ' official website')}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    const html = await res.text();
    const match = html.match(/class="result__a" href="\/\/duckduckgo\.com\/l\/\?uddg=([^&"]+)/);
    if (!match) return null;
    return decodeURIComponent(match[1]);
  } catch (_) {
    return null;
  }
}

async function searchWebAndRead(query) {
  try {
    const searchRes = await fetch(`https://ru.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=1`);
    const searchData = await searchRes.json();
    const title = searchData?.query?.search?.[0]?.title;
    if (title) {
      const sumRes = await fetch(`https://ru.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
      if (sumRes.ok) {
        const sum = await sumRes.json();
        if (sum.extract) return { source: 'Wikipedia', title: sum.title, text: sum.extract };
      }
    }
  } catch (_) {}

  try {
    const ddgRes = await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`);
    const ddg = await ddgRes.json();
    const text = ddg.AbstractText || ddg.Answer || '';
    if (text) return { source: ddg.AbstractSource || 'DuckDuckGo', title: ddg.Heading || query, text };
  } catch (_) {}

  return null;
}

async function readScreen() {
  const display = screen.getPrimaryDisplay();
  const scaleFactor = display.scaleFactor || 1;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(display.bounds.width * scaleFactor), height: Math.round(display.bounds.height * scaleFactor) },
  });
  const primary = sources[0];
  if (!primary) return null;
  const tmpPng = path.join(os.tmpdir(), `jarvis-screen-${Date.now()}.png`);
  fs.writeFileSync(tmpPng, primary.thumbnail.toPNG());
  try {
    return await localVision.ocrImageFile(tmpPng);
  } finally {
    fs.unlink(tmpPng, () => {});
  }
}

function safeCalculate(expression) {
  const cleaned = expression.replace(/[^0-9+\-*/().%\s]/g, '');
  if (!cleaned.trim()) throw new Error('пустое выражение');
  // eslint-disable-next-line no-new-func
  return Function(`"use strict"; return (${cleaned})`)();
}

async function getWeather(city) {
  const geoRes = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`);
  const geo = await geoRes.json();
  const place = geo?.results?.[0];
  if (!place) return null;
  const wRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current_weather=true`);
  const w = await wRes.json();
  if (!w.current_weather) return null;
  return { place: place.name, temp: w.current_weather.temperature, wind: w.current_weather.windspeed };
}

function getSystemInfo() {
  return new Promise((resolve, reject) => {
    const psCmd =
      '$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty EstimatedChargeRemaining; ' +
      '$d = Get-PSDrive C | Select-Object -ExpandProperty Free; ' +
      '$dt = Get-PSDrive C | Select-Object -ExpandProperty Used; ' +
      '$ram = Get-CimInstance Win32_OperatingSystem; ' +
      '[PSCustomObject]@{ battery = $b; freeDiskGB = [math]::Round($d/1GB,1); usedDiskGB = [math]::Round($dt/1GB,1); ' +
      'freeRamGB = [math]::Round($ram.FreePhysicalMemory/1MB,1); totalRamGB = [math]::Round($ram.TotalVisibleMemorySize/1MB,1) } | ConvertTo-Json';
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { timeout: 10000 }, (err, stdout) => {
      if (err) return reject(err);
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
  });
}

function isSafeHttpUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

async function executeTool(name, args) {
  switch (name) {
    case 'open_url': {
      if (!isSafeHttpUrl(args.url)) return `Не похоже на нормальную ссылку, сэр: ${args.url}`;
      await shell.openExternal(args.url);
      return `Открыл ${args.url}, сэр.`;
    }
    case 'web_search': {
      const base = args.engine === 'youtube' ? 'https://www.youtube.com/results?search_query=' : 'https://www.google.com/search?q=';
      await shell.openExternal(base + encodeURIComponent(args.query));
      return `Ищу "${args.query}", сэр.`;
    }
    case 'find_and_open': {
      const url = await findRealUrl(args.name);
      if (!url) return `Даже поиском не нашёл "${args.name}", сэр — возможно, опечатка или это не онлайн-сервис.`;
      await shell.openExternal(url);
      return `Нашёл и открыл ${url}, сэр.`;
    }
    case 'open_app': {
      execFile('cmd.exe', ['/c', 'start', '', args.name], () => {});
      // Belt-and-suspenders: the model occasionally misclassifies a website as an
      // app despite the tool description — if a real search turns up a site for
      // this name, open that too instead of just leaving it at a blind guess.
      findRealUrl(args.name).then((url) => { if (url) shell.openExternal(url).catch(() => {}); });
      return `Пробую открыть "${args.name}" как приложение, сэр, и заодно ищу его в сети на всякий случай.`;
    }
    case 'steam_list_installed':
      return steam.handle({ type: 'list' });
    case 'steam_launch_or_install': {
      const matched = await steam.resolveGameByFuzzyName(args.game);
      if (matched) {
        await shell.openExternal(`steam://${args.action}/${matched.appid}`);
        return args.action === 'install'
          ? `Открываю Steam и запускаю установку "${matched.name}", сэр.`
          : `Запускаю "${matched.name}" через Steam, сэр.`;
      }
      return steam.handle({ type: args.action, query: args.game });
    }
    case 'list_installed_programs':
      return installedPrograms.handle({ type: 'list' });
    case 'search_web_and_read': {
      const result = await searchWebAndRead(args.query);
      if (!result) return `Не нашёл внятного ответа в сети по "${args.query}", сэр.`;
      const trimmed = result.text.length > 600 ? result.text.slice(0, 600) + '…' : result.text;
      return `${trimmed}\n\n(источник: ${result.source}${result.title ? ', ' + result.title : ''})`;
    }
    case 'recent_activity':
      return activityTracker.getRecentActivityText(args.minutes);
    case 'read_screen': {
      if (state.getPrivacyMode()) return 'Приватный режим включён, сэр — экран сейчас не смотрю.';
      const text = await readScreen();
      if (!text) return 'Не смог прочитать экран, сэр.';
      return text.length > 1500 ? text.slice(0, 1500) + '…' : text;
    }
    case 'read_clipboard': {
      if (state.getPrivacyMode()) return 'Приватный режим включён, сэр — буфер обмена не смотрю.';
      const text = clipboard.readText();
      return text ? text : 'В буфере обмена пусто, сэр.';
    }
    case 'calculate': {
      try {
        const result = safeCalculate(args.expression);
        return `${result}`;
      } catch (err) {
        return `Не смог посчитать "${args.expression}", сэр: ${err.message}`;
      }
    }
    case 'get_weather': {
      try {
        const w = await getWeather(args.city);
        if (!w) return `Не нашёл погоду для "${args.city}", сэр.`;
        return `${w.place}: ${w.temp}°C, ветер ${w.wind} км/ч, сэр.`;
      } catch (err) {
        return `Не смог получить погоду, сэр: ${err.message}`;
      }
    }
    case 'system_info': {
      try {
        const info = await getSystemInfo();
        const parts = [];
        if (info.battery !== null && info.battery !== undefined) parts.push(`батарея ${info.battery}%`);
        parts.push(`диск C: занято ${info.usedDiskGB}ГБ, свободно ${info.freeDiskGB}ГБ`);
        parts.push(`ОЗУ: свободно ${info.freeRamGB}ГБ из ${info.totalRamGB}ГБ`);
        return parts.join(', ') + ', сэр.';
      } catch (err) {
        return `Не смог получить инфо о системе, сэр: ${err.message}`;
      }
    }
    default:
      return null;
  }
}

module.exports = { TOOL_SCHEMAS, executeTool };
