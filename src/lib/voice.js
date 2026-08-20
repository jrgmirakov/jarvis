// Fully local voice: Piper for TTS, whisper.cpp (large-v3, CUDA build) for STT.
// Nothing here touches the network — everything runs off E:\JarvisModels.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const MODELS_ROOT = 'E:\\JarvisModels';
const WHISPER_BIN = path.join(MODELS_ROOT, 'whisper', 'bin', 'Release', 'whisper-cli.exe');
const WHISPER_MODEL = path.join(MODELS_ROOT, 'whisper', 'ggml-large-v3.bin');
const PIPER_BIN = path.join(MODELS_ROOT, 'piper', 'bin', 'piper', 'piper.exe');
const VOICES = {
  ru: path.join(MODELS_ROOT, 'piper', 'voices', 'ru_RU-dmitri-medium.onnx'),
  en: path.join(MODELS_ROOT, 'piper', 'voices', 'en_GB-alan-medium.onnx'),
};

function isReady() {
  return fs.existsSync(WHISPER_MODEL) && fs.existsSync(PIPER_BIN);
}

function detectLang(text) {
  return /[а-яё]/i.test(text) ? 'ru' : 'en';
}

function speak(text) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(PIPER_BIN)) return reject(new Error('piper not installed yet'));
    const voice = VOICES[detectLang(text)];
    if (!fs.existsSync(voice)) return reject(new Error(`voice model missing: ${voice}`));

    const outWav = path.join(os.tmpdir(), `jarvis-tts-${Date.now()}.wav`);
    const proc = execFile(PIPER_BIN, ['--model', voice, '--output_file', outWav], { timeout: 20000 }, (err) => {
      if (err) return reject(err);
      resolve(outWav);
    });
    proc.stdin.write(text);
    proc.stdin.end();
  });
}

function transcribe(wavPath) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(WHISPER_BIN)) return reject(new Error('whisper.cpp not installed yet'));
    execFile(
      WHISPER_BIN,
      ['-m', WHISPER_MODEL, '-f', wavPath, '-l', 'auto', '-nt', '-np'],
      { timeout: 30000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        resolve(stdout.trim());
      }
    );
  });
}

module.exports = { isReady, speak, transcribe };
