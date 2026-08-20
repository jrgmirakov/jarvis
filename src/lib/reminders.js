const { exec } = require('child_process');
const fs = require('fs');
const config = require('./config');

let tracker = null;

function init({ activityTracker }) {
  tracker = activityTracker;
}

function launchApp(name) {
  const cfg = config.getFull();
  if (name === 'code') {
    exec('code', () => {});
    return;
  }
  if (name === 'yandexmusic') {
    const exePath = cfg.appPaths?.yandexMusic;
    if (exePath && fs.existsSync(exePath)) {
      exec(`"${exePath}"`, () => {});
    }
    return;
  }
}

function handleUserResponse(action) {
  const cfg = config.getFull();
  if (action === 'yes') {
    for (const app of cfg.reminderActions.yes.openApps) launchApp(app);
  } else {
    if (tracker) tracker.snooze(cfg.snoozeMinutes);
  }
}

module.exports = { init, handleUserResponse, launchApp };
