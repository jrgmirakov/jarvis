const { exec } = require('child_process');
const util = require('util');
const fs = require('fs');
const execAsync = util.promisify(exec);
const groq = require('./groq');

let pending = null; // { repoPath, message }

function detectIntent(message) {
  const m = (message || '').trim();

  const commitMatch = m.match(/^(?:jarvis,?\s*)?закоммить(?:\s+(.+))?$/i) || m.match(/^закоммить\s+(.+)$/i);
  if (commitMatch) return { type: 'draft', path: (commitMatch[1] || '').trim() || null };

  if (/^(подтверждаю|коммить|да,? коммить)$/i.test(m) && pending) return { type: 'confirm' };
  if (/^(отмена|не надо|стоп)$/i.test(m) && pending) return { type: 'cancel' };
  if (/^(запушь|push|запуш)$/i.test(m) && pending?.committed) return { type: 'push' };

  return null;
}

async function draft(repoPath) {
  if (!repoPath || !fs.existsSync(repoPath)) {
    return 'Укажи путь к репозиторию, сэр: "закоммить D:\\путь\\к\\проекту".';
  }
  let diff;
  try {
    const { stdout } = await execAsync('git diff HEAD', { cwd: repoPath, maxBuffer: 5 * 1024 * 1024 });
    diff = stdout;
  } catch (err) {
    return `Не похоже на git-репозиторий, сэр: ${err.message}`;
  }
  if (!diff || !diff.trim()) {
    return 'Изменений не вижу, коммитить нечего, сэр.';
  }

  const truncated = diff.length > 6000 ? diff.slice(0, 6000) + '\n...[обрезано]' : diff;
  let message;
  try {
    message = await groq.complete({
      system: 'Пиши короткие осмысленные commit message на русском в повелительном наклонении (например "Исправить..."), без префиксов вроде commit:.',
      prompt: `Diff:\n${truncated}\n\nОдно короткое commit message:`,
      forceModel: 'coder',
      maxTokens: 60,
    });
  } catch (err) {
    return `Не смог обратиться к Groq, сэр: ${err.message}`;
  }

  pending = { repoPath, message: message.trim(), committed: false };
  return `Черновик коммита: "${pending.message}"\nПодтверди — напиши "подтверждаю", или "отмена".`;
}

async function confirmCommit() {
  if (!pending) return 'Нечего подтверждать, сэр.';
  try {
    await execAsync('git add -A', { cwd: pending.repoPath });
    await execAsync(`git commit -m "${pending.message.replace(/"/g, '\\"')}"`, { cwd: pending.repoPath });
    pending.committed = true;
    return `Закоммичено: "${pending.message}". Сказать "запушь", если нужно отправить в remote.`;
  } catch (err) {
    return `Коммит не удался, сэр: ${err.message}`;
  }
}

async function push() {
  if (!pending?.committed) return 'Сначала закоммить, сэр.';
  try {
    await execAsync('git push', { cwd: pending.repoPath });
    const repo = pending.repoPath;
    pending = null;
    return `Запушено в remote, сэр (${repo}).`;
  } catch (err) {
    return `Push не удался, сэр: ${err.message}`;
  }
}

function cancel() {
  pending = null;
  return 'Отменил, ничего не коммичу.';
}

async function handle(intent) {
  if (intent.type === 'draft') return draft(intent.path);
  if (intent.type === 'confirm') return confirmCommit();
  if (intent.type === 'push') return push();
  if (intent.type === 'cancel') return cancel();
  return null;
}

module.exports = { detectIntent, handle };
