// Real "what's installed" answers — reads Windows' own Uninstall registry keys.
// No LLM involved, so it can't invent programs that aren't there.
const { execFile } = require('child_process');

function detectIntent(message) {
  const m = (message || '').trim();
  if (/стим|steam/i.test(m)) return null; // Steam-specific questions belong to steam.js
  if (/что (у меня )?установлен|какие программы|что стоит на компе|что у меня стоит|список программ/i.test(m)) {
    return { type: 'list' };
  }
  return null;
}

function listInstalledPrograms() {
  return new Promise((resolve, reject) => {
    const psCmd =
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " +
      "Get-ItemProperty 'HKLM:\\Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'," +
      "'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'," +
      "'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | " +
      'Where-Object { $_.DisplayName -and -not $_.SystemComponent } | ' +
      'Select-Object -ExpandProperty DisplayName -Unique | Sort-Object';
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        resolve(stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
      }
    );
  });
}

async function handle(intent) {
  let programs;
  try {
    programs = await listInstalledPrograms();
  } catch (err) {
    return `Не смог прочитать реестр программ, сэр: ${err.message}`;
  }
  if (!programs.length) return 'Не нашёл установленных программ в реестре, сэр.';
  return `Установлено ${programs.length} программ, сэр:\n` + programs.map((p) => `- ${p}`).join('\n');
}

module.exports = { detectIntent, handle };
