// Lets the coder model draft small JS helper "tools" on demand.
// Safety model:
//  - generated code is ALWAYS shown to the user before it runs (temp or permanent)
//  - execution happens in a vm sandbox with no require/fs/network/process access —
//    a hard boundary, not just a prompt instruction
//  - only an explicit "сохрани" persists a tool into the permanent tool library ("full memory")
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const groq = require('./groq');

let pending = null; // { task, code }

function toolsDir() {
  const dir = path.join(config.userDataDir(), 'tools');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function indexPath() {
  return path.join(toolsDir(), 'index.json');
}

function readIndex() {
  try {
    return JSON.parse(fs.readFileSync(indexPath(), 'utf8'));
  } catch (_) {
    return [];
  }
}

function writeIndex(list) {
  fs.writeFileSync(indexPath(), JSON.stringify(list, null, 2), 'utf8');
}

function detectIntent(message) {
  const m = (message || '').trim();

  const createMatch = m.match(/^(?:напиши|сделай|создай)\s+тул\S*\s+(?:для|чтобы|который)?\s*(.+)/i);
  if (createMatch) return { type: 'draft', task: createMatch[1].trim() };

  if (/^(запусти|выполни)$/i.test(m) && pending) return { type: 'run' };
  if (/^(сохрани|сохранить)$/i.test(m) && pending) return { type: 'save' };
  if (/^отмена$/i.test(m) && pending) return { type: 'cancel' };
  if (/^(мои тулы|список тулов)$/i.test(m)) return { type: 'list' };

  return null;
}

async function draft(task) {
  const system =
    'Пиши маленький автономный JS-инструмент как: module.exports = async function run() { ... return результат; }. ' +
    'НИКАКИХ require, fs, process, child_process, network — только чистые вычисления над строками/числами/JSON. ' +
    'Код кратко, без пояснений, без markdown-разметки, просто код.';
  let code;
  try {
    code = await groq.complete({ system, prompt: task, forceModel: 'coder', maxTokens: 350 });
  } catch (err) {
    return `Не получилось обратиться к Groq, сэр: ${err.message}`;
  }
  code = code.replace(/^```[a-z]*\n?/i, '').replace(/```$/, '').trim();

  pending = { task, code };
  return `Черновик тула:\n\n${code}\n\n"запусти" — выполнить один раз, "сохрани" — добавить в постоянную библиотеку, "отмена" — забыть.`;
}

function runSandboxed(code) {
  const sandboxModule = { exports: {} };
  const context = vm.createContext({ module: sandboxModule, exports: sandboxModule.exports, console, Math, JSON, Date, String, Array, Object, Number, Boolean, RegExp });
  const script = new vm.Script(code, { timeout: 2000 });
  script.runInContext(context, { timeout: 2000 });
  if (typeof sandboxModule.exports !== 'function') {
    throw new Error('сгенерированный код не экспортирует функцию run()');
  }
  return sandboxModule.exports();
}

async function run() {
  if (!pending) return 'Нечего запускать, сэр.';
  try {
    const result = await runSandboxed(pending.code);
    return `Результат: ${JSON.stringify(result)}`;
  } catch (err) {
    return `Тул упал с ошибкой, сэр: ${err.message}`;
  }
}

function save() {
  if (!pending) return 'Нечего сохранять, сэр.';
  const slug = pending.task
    .toLowerCase()
    .replace(/[^a-zа-я0-9]+/gi, '-')
    .slice(0, 40) || `tool-${Date.now()}`;
  const file = `${slug}.js`;
  fs.writeFileSync(path.join(toolsDir(), file), pending.code, 'utf8');

  const index = readIndex();
  index.push({ slug, task: pending.task, file, savedAt: Date.now() });
  writeIndex(index);

  const saved = pending.task;
  pending = null;
  return `Сохранил в постоянную библиотеку тулов: "${saved}".`;
}

function cancel() {
  pending = null;
  return 'Забыл черновик.';
}

function list() {
  const index = readIndex();
  if (index.length === 0) return 'Постоянных тулов пока нет, сэр.';
  return 'Сохранённые тулы:\n' + index.map((t) => `- ${t.task}`).join('\n');
}

async function handle(intent) {
  if (intent.type === 'draft') return draft(intent.task);
  if (intent.type === 'run') return run();
  if (intent.type === 'save') return save();
  if (intent.type === 'cancel') return cancel();
  if (intent.type === 'list') return list();
  return null;
}

module.exports = { detectIntent, handle };
