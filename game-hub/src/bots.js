// Practice bots so one person can test or play alone. Server side, same rules as humans (they only use legal actions).
const rng = require('./rng');
const carrom = require('./games/carrom');
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const SAFE = new Set([0, 13, 26, 39, 8, 21, 34, 47]);
const pickRandom = (a) => a[rng.int(0, a.length)];

function xo(s, seat) {
  const me = seat, opp = 1 - seat;
  const need = (p) => { for (const l of LINES) { const v = l.map((i) => s.board[i]); if (v.filter((x) => x === p).length === 2 && v.includes(null)) return l[v.indexOf(null)]; } return -1; };
  let c = need(me); if (c < 0) c = need(opp);
  const free = s.board.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
  if (c < 0 && rng.int(0, 100) < 80) { // mostly sensible, sometimes a human-like slip
    if (s.board[4] === null) c = 4; else { const corners = [0, 2, 6, 8].filter((i) => s.board[i] === null); if (corners.length) c = pickRandom(corners); }
  }
  if (c < 0) c = pickRandom(free);
  return { type: 'place', cell: c };
}
function ludo(s, seat) {
  if (s.phase === 'roll') return { type: 'roll' };
  const t = s.tokens[seat]; let best = s.legal[0], bestScore = -1;
  for (const i of s.legal) {
    const from = t[i], to = from === -1 ? 0 : from + s.dice; let sc = 10 + to / 8 + rng.int(0, 3);
    if (to === 57) sc = 100;
    else if (to <= 51 && !SAFE.has((s.colors[seat] * 13 + to) % 52)) {
      const cell = (s.colors[seat] * 13 + to) % 52;
      for (let o = 0; o < s.n; o++) if (o !== seat && !s.out[o] && s.tokens[o].some((p) => p >= 0 && p <= 51 && (s.colors[o] * 13 + p) % 52 === cell)) sc = 80;
    }
    if (from === -1 && sc < 60) sc = 60;
    if (sc > bestScore) { bestScore = sc; best = i; }
  }
  return { type: 'move', token: best };
}
function carromBot(s, seat) {
  const cfg = carrom.CFG, baseY = cfg.baseY[seat];
  const alive = s.coins.filter((c) => c.alive);
  const mine = alive.filter((c) => c.c === seat), queen = alive.filter((c) => c.c === 2);
  const targets = mine.length ? mine.concat(queen) : (queen.length ? queen : alive);
  const free = (x) => alive.every((c) => Math.hypot(c.x - x, c.y - baseY) >= cfg.strikerR + cfg.coinR + 1);
  const xs = []; for (let x = 300; x <= 700; x += 25) if (free(x)) xs.push(x);
  const x = xs.length ? pickRandom(xs) : 500;
  let tgt = targets[0], bd = Infinity;
  for (const c of targets) { const d = Math.hypot(c.x - x, c.y - baseY); if (d < bd) { bd = d; tgt = c; } }
  const dx = tgt.x - x, dy = tgt.y - baseY;
  let a = seat === 0 ? Math.atan2(dx, -dy) : Math.atan2(-dx, dy);
  a += (rng.int(-8, 9)) / 100;
  a = Math.max(-1.35, Math.min(1.35, a));
  return { type: 'shoot', x, angle: a, power: 0.55 + rng.int(0, 31) / 100 };
}
const BOTS = { xo, snakes: () => ({ type: 'roll' }), ludo, carrom: carromBot };
module.exports = { decide: (game, state, seat) => BOTS[game](state, seat) };
