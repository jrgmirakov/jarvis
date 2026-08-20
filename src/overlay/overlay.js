const panel = document.getElementById('panel');
const messagesEl = document.getElementById('messages');
const form = document.getElementById('inputForm');
const input = document.getElementById('textInput');
const statusDot = document.getElementById('statusDot');
const micBtn = document.getElementById('micBtn');

const reminderBar = document.getElementById('reminderBar');
const reminderText = document.getElementById('reminderText');

const imageWrap = document.getElementById('imagePreviewWrap');
const imagePreview = document.getElementById('imagePreview');
const imageClear = document.getElementById('imageClear');

let history = []; // sliding window sent to main; main trims further anyway
let pendingImage = null;
let pendingOcrText = null;
let ocrLoading = false;
let privacyModeState = false;
let wakeWordEnabled = true;
let ttsEnabled = true;
let isRecording = false;
let currentAudio = null;

function stopSpeaking() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.currentTime = 0;
    currentAudio = null;
  }
}

function addMessage(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

function setPrivacyDot(on) {
  statusDot.classList.toggle('privacy', !!on);
}

function clearImage() {
  pendingImage = null;
  pendingOcrText = null;
  ocrLoading = false;
  imageWrap.classList.add('hidden');
  imagePreview.src = '';
}

imageClear.addEventListener('click', clearImage);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text && !pendingImage) return;

  if (/^(заткнись|молчи|тихо|замолчи)!*\??$/i.test(text)) {
    stopSpeaking();
    ttsEnabled = false;
    window.jarvis.updateConfig({ ttsEnabled: false });
    addMessage('user', text);
    addMessage('system', 'Молчу, сэр. Включить обратно — в трее "Включить озвучку ответов".');
    input.value = '';
    return;
  }

  addMessage('user', text || '(изображение)');
  history.push({ role: 'user', content: text || 'Объясни, что на скриншоте.' });
  input.value = '';

  const ocrText = pendingOcrText;
  clearImage();

  const thinking = addMessage('assistant', ocrLoading ? 'читаю текст на скриншоте…' : '…');

  try {
    const { reply, source } = await window.jarvis.ask({ message: text, ocrText, history });
    thinking.textContent = reply;
    const isVerifiedFact = source && source !== 'groq' && source !== 'error';
    history.push({ role: 'assistant', content: (isVerifiedFact ? '[ПРОВЕРЕННЫЙ ФАКТ] ' : '') + reply });
    playReply(reply);
  } catch (err) {
    thinking.textContent = 'Ошибка запроса, сэр: ' + (err?.message || err);
  }
});

async function playReply(text) {
  if (!ttsEnabled) return;
  try {
    const { path: wavPath } = await window.jarvis.speak(text);
    if (!wavPath) return;
    stopSpeaking(); // barge-in: new reply cuts off whatever was still playing
    currentAudio = new Audio('file:///' + wavPath.replace(/\\/g, '/'));
    currentAudio.addEventListener('ended', () => { currentAudio = null; });
    currentAudio.play().catch(() => {});
  } catch (_) {
    // voice models not installed yet — silent, chat text is still shown
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    stopSpeaking();
    window.jarvis.closeOverlay();
  }
});

window.jarvis.onShow(({ prefill, privacyMode } = {}) => {
  panel.classList.add('open');
  privacyModeState = !!privacyMode;
  setPrivacyDot(privacyMode);
  setTimeout(() => input.focus(), 50);
  if (prefill) input.value = prefill;
});

window.jarvis.onHide(() => {
  panel.classList.remove('open');
});

window.jarvis.onPrivacyChanged(({ privacyMode }) => {
  privacyModeState = !!privacyMode;
  setPrivacyDot(privacyMode);
});

window.jarvis.onWakewordToggled(({ enabled }) => { wakeWordEnabled = enabled; });
window.jarvis.onTtsToggled(({ enabled }) => { ttsEnabled = enabled; if (!enabled) stopSpeaking(); });

window.jarvis.onCaptureImage(({ dataUrl }) => {
  pendingImage = dataUrl;
  ocrLoading = true;
  imagePreview.src = dataUrl;
  imageWrap.classList.remove('hidden');
  input.placeholder = 'Читаю текст со скриншота…';
  input.focus();
});

window.jarvis.onOcrResult(({ ocrText, error }) => {
  ocrLoading = false;
  pendingOcrText = ocrText || '';
  input.placeholder = error || !ocrText
    ? 'Текста не нашёл — просто спроси, что на картинке'
    : 'Что объяснить в этом тексте?';
});

window.jarvis.onSystemNote(({ text }) => addMessage('system', text));

window.jarvis.onReminder(({ text }) => {
  reminderText.textContent = text;
  reminderBar.classList.remove('hidden');
});

document.getElementById('reminderYes').addEventListener('click', () => {
  window.jarvis.respondToReminder('yes');
  reminderBar.classList.add('hidden');
  addMessage('system', 'Открываю VS Code и музыку. Продуктивной работы, сэр.');
});

document.getElementById('reminderNo').addEventListener('click', () => {
  window.jarvis.respondToReminder('no');
  reminderBar.classList.add('hidden');
  addMessage('system', 'Понял, не буду мешать ближайший час.');
});

micBtn.addEventListener('click', async () => {
  if (isRecording) return;
  isRecording = true;
  const prevPlaceholder = input.placeholder;
  input.placeholder = 'Слушаю… (4с)';
  micBtn.style.opacity = '0.5';
  try {
    const wav = await recordWav(4000);
    input.placeholder = 'Распознаю…';
    const { text, notReady, error } = await window.jarvis.transcribe(wav);
    if (notReady) {
      addMessage('system', 'Голосовая модель ещё не скачана — жду разрешения/окончания загрузки.');
    } else if (error) {
      addMessage('system', 'Не удалось распознать речь: ' + error);
    } else if (text) {
      input.value = text;
    }
  } catch (err) {
    addMessage('system', 'Микрофон недоступен: ' + (err?.message || err));
  } finally {
    isRecording = false;
    input.placeholder = prevPlaceholder;
    micBtn.style.opacity = '1';
    input.focus();
  }
});

// ---- wake-word loop: short mic bursts, checked locally against "jarvis"/"джарвис" ----
async function wakeWordLoop() {
  while (true) {
    if (!wakeWordEnabled || privacyModeState || isRecording || panel.classList.contains('open')) {
      await sleep(1500);
      continue;
    }
    try {
      const wav = await recordWav(2500);
      const { text, notReady } = await window.jarvis.transcribe(wav);
      if (notReady) { await sleep(5000); continue; }
      if (text && /джарвис|jarvis/i.test(text)) {
        window.jarvis.notifyWake();
        await sleep(3000); // avoid immediate re-trigger
      }
    } catch (_) {
      await sleep(3000);
    }
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

window.jarvis.getConfig().then((cfg) => {
  wakeWordEnabled = !!cfg.wakeWordEnabled;
  ttsEnabled = !!cfg.ttsEnabled;
  wakeWordLoop();
});
