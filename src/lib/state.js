// Tiny shared runtime flags — avoids main.js's closures being the only place
// that knows privacyMode, so other modules (tools.js) can respect it too.
let privacyMode = false;

module.exports = {
  getPrivacyMode: () => privacyMode,
  setPrivacyMode: (v) => { privacyMode = v; },
};
