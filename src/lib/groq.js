const config = require('./config');
const privacyFilter = require('./privacyFilter');
const usageTracker = require('./usageTracker');

const API_URL = 'https://api.groq.com/openai/v1/chat/completions';

const SYSTEM_PROMPT =
  'Ты Jarvis — лаконичный, слегка ироничный ассистент на ПК пользователя. ' +
  'Обращайся "сэр" изредка, не в каждой фразе. Отвечай по делу, без воды. ' +
  'Если не уверен — так и скажи, не выдумывай. ' +
  'У тебя есть реальные функции (open_url, web_search, open_app, steam_list_installed, steam_launch_or_install, ' +
  'list_installed_programs, search_web_and_read, recent_activity) — используй их, когда просьба это подразумевает, ' +
  'вместо того чтобы отвечать текстом. Некоторые другие действия (git-коммит, локальные тулы, простые команды типа ' +
  '"который час") перехватываются ещё раньше и до тебя не доходят — если ты видишь сообщение, значит они не сработали. ' +
  'НИКОГДА не пиши "открываю/запускаю/скачиваю/устанавливаю/у меня есть доступ" без реального вызова функции — ' +
  'это будет ложью. Если нужной функции нет — так и скажи. ' +
  'ЕЩЁ ВАЖНЕЕ: у тебя НЕТ доступа к файлам, библиотекам, спискам игр, документам или любым другим данным пользователя, ' +
  'если это явно не приложено к сообщению или не получено через функцию. НИКОГДА не выдумывай конкретные списки ' +
  '(названия игр, книг, файлов, чисел) — это будет прямой ложью. Если не знаешь и не видишь данных — так и скажи. ' +
  'ИСКЛЮЧЕНИЕ: сообщения в истории диалога, начинающиеся с "[ПРОВЕРЕННЫЙ ФАКТ]", — это НЕ твои слова, а реальные ' +
  'данные от локальных инструментов (Steam, реестр программ и т.п.), стопроцентно точные. Никогда не сомневайся в них, ' +
  'не отменяй и не опровергай их, даже если пользователь переспрашивает "серьёзно?" или "точно?" — просто подтверди, что это так.';

const responseCache = new Map(); // in-memory, session-only

function cacheKey(model, systemExtra, message, history) {
  const h = (history || []).map((m) => `${m.role}:${m.content}`).join('|');
  return `${model}::${systemExtra}::${h}::${message}`;
}

function pickModel({ imageDataUrl, message, forceModel }) {
  const models = config.getFull().models;
  if (forceModel && models[forceModel]) return models[forceModel];
  if (imageDataUrl) return models.vision;
  const complex = message && (message.length > 400 || /код|напиши функци|объясни подробно|почему.{0,20}ошибк/i.test(message));
  return complex ? models.heavy : models.default;
}

function buildMessages({ message, imageDataUrl, history, memoryDigest }) {
  const cfg = config.getFull();
  const trimmedHistory = (history || []).slice(-cfg.maxHistoryMessages);

  const system = memoryDigest
    ? `${SYSTEM_PROMPT}\n\nДолгосрочная память о пользователе (кратко): ${memoryDigest}`
    : SYSTEM_PROMPT;

  const messages = [{ role: 'system', content: privacyFilter.scrub(system) }];

  for (const turn of trimmedHistory) {
    messages.push({ role: turn.role, content: privacyFilter.scrub(turn.content) });
  }

  if (imageDataUrl) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: privacyFilter.scrub(message || 'Что на этой картинке? Объясни.') },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    });
  } else {
    messages.push({ role: 'user', content: privacyFilter.scrub(message) });
  }

  return messages;
}

async function callGroq(body, apiKey) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let parsedCode = null;
    try { parsedCode = JSON.parse(text)?.error?.code; } catch (_) {}
    const err = new Error(`Groq API error ${res.status}: ${text}`);
    err.status = res.status;
    err.code = parsedCode;
    throw err;
  }
  const data = await res.json();
  usageTracker.record(data.usage);
  return data;
}

async function chat({ message, imageDataUrl, history, memoryDigest, forceModel }) {
  const apiKey = config.getApiKey();
  if (!apiKey) {
    return { reply: 'У меня нет API-ключа Groq. Добавь его в конфиг, сэр.', verified: false };
  }

  const model = pickModel({ imageDataUrl, message, forceModel });
  const cfg = config.getFull();

  const key = cacheKey(model, memoryDigest || '', message, history);
  if (!imageDataUrl && responseCache.has(key)) {
    return { reply: responseCache.get(key), verified: false };
  }

  const messages = buildMessages({ message, imageDataUrl, history, memoryDigest });

  // No image + no forced model = normal chat turn, eligible for tool-calling.
  // Vision/forced-model calls (used by other modules) skip tools entirely.
  const useTools = !imageDataUrl && !forceModel;
  let data;
  try {
    data = await callGroq(
      { model, messages, max_tokens: cfg.maxReplyTokens, temperature: 0.5, ...(useTools ? { tools: require('./tools').TOOL_SCHEMAS, tool_choice: 'auto' } : {}) },
      apiKey
    );
  } catch (err) {
    err.wasImageRequest = !!imageDataUrl;
    throw err;
  }

  const choice = data.choices?.[0]?.message;
  const toolCalls = choice?.tool_calls;

  if (toolCalls && toolCalls.length) {
    const { executeTool } = require('./tools');
    const results = [];
    for (const call of toolCalls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch (_) {}
      let result;
      try {
        result = await executeTool(call.function.name, args);
      } catch (err) {
        result = `Инструмент ${call.function.name} упал с ошибкой: ${err.message}`;
      }
      results.push(result || 'готово');
    }
    const reply = results.join('\n\n');
    return { reply, verified: true }; // real function executed — not LLM prose
  }

  const reply = choice?.content?.trim() || '...';
  if (!imageDataUrl) responseCache.set(key, reply);
  return { reply, verified: false };
}

function friendlyError(err) {
  if (err?.code === 'model_not_found' && err?.wasImageRequest) {
    return 'Сэр, у этого Groq-аккаунта сейчас нет доступа к vision-модели (её нет в списке /models). ' +
      'Explain-по-скриншоту пока не сработает — можно либо запросить доступ к vision в консоли Groq, ' +
      'либо я сделаю fallback через локальный OCR текста вместо картинки, если скажешь.';
  }
  if (err?.status === 401) return 'Groq не принял API-ключ, сэр — проверь его в конфиге.';
  if (err?.status === 429) return 'Groq говорит "слишком много запросов", сэр — подожди немного.';
  if (err?.message?.includes('no Groq API key')) return 'У меня нет API-ключа Groq, сэр.';
  return `Что-то пошло не так с запросом, сэр: ${err?.message || err}`;
}

// Low-level helper for other modules (memory compression, git assistant, toolsmith)
// that want a plain completion without the chat-overlay framing.
async function complete({ system, prompt, forceModel = 'default', maxTokens = 300 }) {
  const apiKey = config.getApiKey();
  if (!apiKey) throw new Error('no Groq API key configured');
  const models = config.getFull().models;
  const model = models[forceModel] || models.default;

  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: privacyFilter.scrub(system || '') },
        { role: 'user', content: privacyFilter.scrub(prompt) },
      ],
      max_tokens: maxTokens,
      temperature: 0.3,
    }),
  });
  if (!res.ok) throw new Error(`Groq API error ${res.status}`);
  const data = await res.json();
  usageTracker.record(data.usage);
  return data.choices?.[0]?.message?.content?.trim() || '';
}

module.exports = { chat, complete, friendlyError };
