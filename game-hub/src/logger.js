// Console logging for the Altare "Logs" panel (stdout). One plain line per event, no secrets:
// user ids are shortened by the callers and tokens are never logged. LOG_LEVEL = error | warn | info (default) | debug.
const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

function makeLogger(out = console.log, level = 'info', now = () => Date.now()) {
  const max = LEVELS[level] !== undefined ? LEVELS[level] : LEVELS.info;
  const windows = new Map();
  const line = (lv, msg) => out(`${new Date(now()).toISOString()} ${lv.toUpperCase().padEnd(5)} ${msg}`);
  const api = { level };
  for (const lv of Object.keys(LEVELS)) api[lv] = (msg) => { if (LEVELS[lv] <= max) line(lv, msg); };
  // At most `limit` lines per minute per key; the rest are counted and reported in one line afterwards.
  api.limited = (lv, key, msg, limit = 20) => {
    if (LEVELS[lv] > max) return;
    const t = now(); let w = windows.get(key);
    if (!w || t - w.start >= 60000) {
      if (w && w.dropped) line('info', `${key}: ${w.dropped} more lines suppressed`);
      w = { start: t, n: 0, dropped: 0 }; windows.set(key, w);
    }
    if (w.n < limit) { w.n++; line(lv, msg); } else w.dropped++;
  };
  return api;
}
module.exports = { makeLogger };
