const fs = require('fs');
const path = require('path');
const config = require('./config');

function usagePath() {
  return path.join(config.userDataDir(), 'usage.json');
}

function record(usage) {
  if (!usage) return;
  let data = { totalPromptTokens: 0, totalCompletionTokens: 0, calls: 0, sinceEpoch: Date.now() };
  try {
    data = JSON.parse(fs.readFileSync(usagePath(), 'utf8'));
  } catch (_) {}
  data.totalPromptTokens += usage.prompt_tokens || 0;
  data.totalCompletionTokens += usage.completion_tokens || 0;
  data.calls += 1;
  fs.writeFileSync(usagePath(), JSON.stringify(data, null, 2), 'utf8');
}

function get() {
  try {
    return JSON.parse(fs.readFileSync(usagePath(), 'utf8'));
  } catch (_) {
    return { totalPromptTokens: 0, totalCompletionTokens: 0, calls: 0 };
  }
}

module.exports = { record, get };
