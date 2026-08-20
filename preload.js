const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarvis', {
  ask: (payload) => ipcRenderer.invoke('jarvis:ask', payload),
  getConfig: () => ipcRenderer.invoke('jarvis:get-config'),
  updateConfig: (patch) => ipcRenderer.invoke('jarvis:update-config', patch),
  closeOverlay: () => ipcRenderer.send('overlay:close-request'),
  respondToReminder: (action) => ipcRenderer.send('reminder:respond', { action }),
  transcribe: (wavArrayBuffer) => ipcRenderer.invoke('jarvis:transcribe', wavArrayBuffer),
  speak: (text) => ipcRenderer.invoke('jarvis:speak', text),
  notifyWake: () => ipcRenderer.send('voice:wake'),
  onWakewordToggled: (cb) => ipcRenderer.on('voice:wakeword-toggled', (e, data) => cb(data)),
  onTtsToggled: (cb) => ipcRenderer.on('voice:tts-toggled', (e, data) => cb(data)),

  onShow: (cb) => ipcRenderer.on('overlay:show', (e, data) => cb(data)),
  onHide: (cb) => ipcRenderer.on('overlay:hide', () => cb()),
  onCaptureImage: (cb) => ipcRenderer.on('capture:image', (e, data) => cb(data)),
  onOcrResult: (cb) => ipcRenderer.on('capture:ocr-result', (e, data) => cb(data)),
  onSystemNote: (cb) => ipcRenderer.on('chat:system-note', (e, data) => cb(data)),
  onReminder: (cb) => ipcRenderer.on('reminder:show', (e, data) => cb(data)),
  onPrivacyChanged: (cb) => ipcRenderer.on('privacy:changed', (e, data) => cb(data)),
});

contextBridge.exposeInMainWorld('jarvisCapture', {
  onStart: (cb) => ipcRenderer.on('capture:start', (e, data) => cb(data)),
  onUpdate: (cb) => ipcRenderer.on('capture:update', (e, data) => cb(data)),
});
