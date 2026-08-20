const { app, BrowserWindow, Tray, Menu, ipcMain, screen, desktopCapturer, nativeImage, shell, safeStorage, session } = require('electron');
const path = require('path');
const { uIOhook, UiohookKey } = require('uiohook-napi');

const config = require('./src/lib/config');
const groq = require('./src/lib/groq');
const localCommands = require('./src/lib/localCommands');
const activityTracker = require('./src/lib/activityTracker');
const reminders = require('./src/lib/reminders');
const memory = require('./src/lib/memory');
const gitAssistant = require('./src/lib/gitAssistant');
const toolsmith = require('./src/lib/toolsmith');
const localVision = require('./src/lib/localVision');
const voice = require('./src/lib/voice');
const state = require('./src/lib/state');
const fs = require('fs');
const os = require('os');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let chatWindow = null;
let captureWindow = null;
let tray = null;

let privacyMode = false;

// ---- hotkey state ----
let insertDown = false;
let insertDownAt = 0;
let insertUsedForCombo = false;
let regionCapturing = false;
let dragStart = null;

const TAP_MAX_MS = 500;

function createChatWindow() {
  const display = screen.getPrimaryDisplay();
  const width = 360;
  const height = 420;
  const x = Math.round((display.workAreaSize.width - width) / 2);

  chatWindow = new BrowserWindow({
    width,
    height,
    x,
    y: 0,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  chatWindow.setAlwaysOnTop(true, 'screen-saver');
  chatWindow.loadFile(path.join(__dirname, 'src/overlay/index.html'));

  chatWindow.on('blur', () => {
    // keep open on blur; user closes explicitly (Esc) to avoid losing typed text accidentally
  });

  return chatWindow;
}

function showChatOverlay(prefill) {
  if (!chatWindow || chatWindow.isDestroyed()) createChatWindow();
  chatWindow.show();
  chatWindow.focus();
  chatWindow.webContents.send('overlay:show', { prefill: prefill || null, privacyMode });
}

function toggleChatOverlay(prefill) {
  if (!chatWindow || chatWindow.isDestroyed()) createChatWindow();

  if (chatWindow.isVisible()) {
    chatWindow.webContents.send('overlay:hide');
    setTimeout(() => chatWindow.hide(), 180);
  } else {
    showChatOverlay(prefill);
  }
}

function createCaptureWindow() {
  const display = screen.getPrimaryDisplay();
  captureWindow = new BrowserWindow({
    x: 0,
    y: 0,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  captureWindow.setAlwaysOnTop(true, 'screen-saver');
  captureWindow.setIgnoreMouseEvents(true);
  captureWindow.loadFile(path.join(__dirname, 'src/capture/capture.html'));
  return captureWindow;
}

function startRegionCapture(x, y) {
  if (!captureWindow || captureWindow.isDestroyed()) createCaptureWindow();
  regionCapturing = true;
  dragStart = { x, y };
  captureWindow.show();
  captureWindow.webContents.send('capture:start', { x, y });
}

function updateRegionCapture(x, y) {
  if (!regionCapturing || !captureWindow) return;
  captureWindow.webContents.send('capture:update', { x, y });
}

async function finishRegionCapture(x, y) {
  if (!regionCapturing) return;
  regionCapturing = false;
  const rect = normalizeRect(dragStart, { x, y });
  dragStart = null;
  if (captureWindow) captureWindow.hide();

  if (rect.width < 10 || rect.height < 10) return; // treat as accidental click, not a real selection

  try {
    const display = screen.getPrimaryDisplay();
    const scaleFactor = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.bounds.width * scaleFactor),
        height: Math.round(display.bounds.height * scaleFactor),
      },
    });
    const primarySource = sources[0];
    if (!primarySource) return;

    const cropRect = {
      x: Math.round(rect.x * scaleFactor),
      y: Math.round(rect.y * scaleFactor),
      width: Math.round(rect.width * scaleFactor),
      height: Math.round(rect.height * scaleFactor),
    };
    let cropped = primarySource.thumbnail.crop(cropRect);

    // token economy: cap the longest side so vision payload stays small
    const MAX_SIDE = 900;
    const size = cropped.getSize();
    if (size.width > MAX_SIDE || size.height > MAX_SIDE) {
      const ratio = Math.min(MAX_SIDE / size.width, MAX_SIDE / size.height);
      cropped = cropped.resize({ width: Math.round(size.width * ratio), height: Math.round(size.height * ratio) });
    }

    const jpegBuffer = cropped.toJPEG(70);
    const dataUrl = `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;

    showChatOverlay();
    chatWindow.webContents.send('capture:image', { dataUrl, ocrText: null, ocrPending: true });

    // OCR runs locally (Windows.Media.Ocr) — no image ever leaves the machine.
    const tmpPng = path.join(os.tmpdir(), `jarvis-capture-${Date.now()}.png`);
    fs.writeFileSync(tmpPng, cropped.toPNG());
    try {
      const ocrText = await localVision.ocrImageFile(tmpPng);
      chatWindow.webContents.send('capture:ocr-result', { ocrText });
    } catch (err) {
      console.error('OCR failed', err);
      chatWindow.webContents.send('capture:ocr-result', { ocrText: '', error: true });
    } finally {
      fs.unlink(tmpPng, () => {});
    }
  } catch (err) {
    console.error('region capture failed', err);
  }
}

function normalizeRect(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.abs(a.x - b.x);
  const height = Math.abs(a.y - b.y);
  return { x, y, width, height };
}

function togglePrivacyMode() {
  privacyMode = !privacyMode;
  state.setPrivacyMode(privacyMode);
  activityTracker.setPaused(privacyMode);
  if (tray) tray.setToolTip(privacyMode ? 'Jarvis — приватный режим (мониторинг на паузе)' : 'Jarvis');
  if (chatWindow && !chatWindow.isDestroyed()) {
    chatWindow.webContents.send('privacy:changed', { privacyMode });
  }
}

// ---- global hotkeys (Insert tap / hold+drag / hold+P) ----
function setupHotkeys() {
  uIOhook.on('keydown', (e) => {
    if (e.keycode === UiohookKey.Insert) {
      if (!insertDown) {
        insertDown = true;
        insertDownAt = Date.now();
        insertUsedForCombo = false;
      }
      return;
    }
    if (insertDown && e.keycode === UiohookKey.P) {
      insertUsedForCombo = true;
      togglePrivacyMode();
    }
  });

  uIOhook.on('keyup', (e) => {
    if (e.keycode !== UiohookKey.Insert) return;
    insertDown = false;
    const heldMs = Date.now() - insertDownAt;
    if (regionCapturing) return; // mouseup handler already dealt with it
    if (!insertUsedForCombo && heldMs < TAP_MAX_MS) {
      toggleChatOverlay();
    }
    insertUsedForCombo = false;
  });

  uIOhook.on('mousedown', (e) => {
    if (insertDown && e.button === 1) {
      insertUsedForCombo = true;
      startRegionCapture(e.x, e.y);
    }
  });

  uIOhook.on('mousemove', (e) => {
    if (regionCapturing) updateRegionCapture(e.x, e.y);
  });

  uIOhook.on('mouseup', (e) => {
    if (regionCapturing) finishRegionCapture(e.x, e.y);
  });

  uIOhook.start();
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets/tray-icon.png'));
  tray = new Tray(icon);
  tray.setToolTip('Jarvis');
  const menu = Menu.buildFromTemplate([
    { label: 'Открыть Jarvis', click: () => toggleChatOverlay() },
    { label: privacyMode ? 'Выключить приватный режим' : 'Приватный режим', click: () => { togglePrivacyMode(); createTray(); } },
    { label: config.getFull().wakeWordEnabled ? 'Выключить wake-word "Jarvis"' : 'Включить wake-word "Jarvis"',
      click: () => { config.updateConfig({ wakeWordEnabled: !config.getFull().wakeWordEnabled }); createTray();
        if (chatWindow) chatWindow.webContents.send('voice:wakeword-toggled', { enabled: config.getFull().wakeWordEnabled }); } },
    { label: config.getFull().ttsEnabled ? 'Выключить озвучку ответов' : 'Включить озвучку ответов',
      click: () => { config.updateConfig({ ttsEnabled: !config.getFull().ttsEnabled }); createTray();
        if (chatWindow) chatWindow.webContents.send('voice:tts-toggled', { enabled: config.getFull().ttsEnabled }); } },
    { type: 'separator' },
    { label: 'Сводка за сегодня', click: async () => {
        const summary = await activityTracker.getTodaySummaryText();
        showChatOverlay();
        setTimeout(() => chatWindow.webContents.send('chat:system-note', { text: summary }), 250);
      } },
    { type: 'separator' },
    { label: 'Выход', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

// ---- IPC ----
ipcMain.handle('jarvis:ask', async (evt, payload) => {
  try {
    const { message, ocrText, history } = payload;
    const effectiveMessage = ocrText
      ? `Текст с выделенной области экрана:\n"""${ocrText}"""\n\nВопрос пользователя: ${message || 'Объясни, что это.'}`
      : message;

    const local = localCommands.tryHandle(message);
    if (local) return { source: 'local', reply: local };

    const gitIntent = gitAssistant.detectIntent(message);
    if (gitIntent) {
      const reply = await gitAssistant.handle(gitIntent);
      return { source: 'git', reply };
    }

    const toolIntent = toolsmith.detectIntent(message);
    if (toolIntent) {
      const reply = await toolsmith.handle(toolIntent);
      return { source: 'toolsmith', reply };
    }

    // Everything else (open app/website, Steam, installed programs, real web
    // search) goes through Groq's function-calling — the model picks the right
    // real tool using its own knowledge instead of me guessing every phrasing.
    const { reply, verified } = await groq.chat({ message: effectiveMessage, history, memoryDigest: memory.getDigest() });
    return { source: verified ? 'groq-tool' : 'groq', reply };
  } catch (err) {
    console.error('jarvis:ask failed', err);
    return { source: 'error', reply: groq.friendlyError(err) };
  }
});

ipcMain.handle('jarvis:transcribe', async (evt, wavArrayBuffer) => {
  if (!voice.isReady()) return { text: '', notReady: true };
  const tmpWav = path.join(os.tmpdir(), `jarvis-stt-${Date.now()}.wav`);
  fs.writeFileSync(tmpWav, Buffer.from(wavArrayBuffer));
  try {
    const text = await voice.transcribe(tmpWav);
    return { text };
  } catch (err) {
    console.error('transcribe failed', err);
    return { text: '', error: err.message };
  } finally {
    fs.unlink(tmpWav, () => {});
  }
});

ipcMain.handle('jarvis:speak', async (evt, text) => {
  if (!voice.isReady() || privacyMode || !config.getFull().ttsEnabled) return { path: null };
  try {
    const wavPath = await voice.speak(text);
    return { path: wavPath };
  } catch (err) {
    console.error('speak failed', err);
    return { path: null };
  }
});

ipcMain.on('voice:wake', () => {
  if (!privacyMode) showChatOverlay();
});

ipcMain.handle('jarvis:get-config', () => config.getPublicConfig());
ipcMain.handle('jarvis:update-config', (evt, patch) => config.updateConfig(patch));

ipcMain.on('overlay:close-request', () => {
  if (chatWindow) {
    chatWindow.webContents.send('overlay:hide');
    setTimeout(() => chatWindow && chatWindow.hide(), 180);
  }
});

ipcMain.on('reminder:respond', (evt, { action }) => {
  reminders.handleUserResponse(action);
});

// ---- app lifecycle ----
app.whenReady().then(() => {
  config.bootstrapApiKeyFromEnv();
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media');
  });
  app.dock && app.dock.hide && app.dock.hide();
  createChatWindow();
  createCaptureWindow();
  createTray();
  setupHotkeys();

  activityTracker.start({
    onNudge: (nudgeText) => {
      if (privacyMode) return;
      showChatOverlay();
      setTimeout(() => chatWindow.webContents.send('reminder:show', { text: nudgeText }), 250);
    },
  });

  reminders.init({ activityTracker });
  memory.init();
});

app.on('window-all-closed', (e) => {
  e.preventDefault(); // tray app — never quit on window close
});

app.on('before-quit', () => {
  uIOhook.stop();
  activityTracker.stop();
});
