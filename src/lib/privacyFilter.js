// Strips things that look like secrets before any text leaves the machine.
// Deliberately conservative (over-redact rather than leak).

const PATTERNS = [
  /gsk_[A-Za-z0-9]{20,}/g, // Groq keys
  /sk-[A-Za-z0-9_-]{20,}/g, // OpenAI-style keys
  /AIza[0-9A-Za-z\-_]{35}/g, // Google API keys
  /xox[baprs]-[A-Za-z0-9-]{10,}/g, // Slack tokens
  /ghp_[A-Za-z0-9]{30,}/g, // GitHub PAT
  /(?:password|пароль|pwd|pass)\s*[:=]\s*\S+/gi,
  /\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, // card-like numbers
  /\b[A-Za-z0-9_-]{32,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}\b/g, // JWT-ish
];

function scrub(text) {
  if (!text) return text;
  let out = text;
  for (const re of PATTERNS) {
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

module.exports = { scrub };
