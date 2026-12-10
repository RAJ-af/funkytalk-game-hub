// Ludo, 2-4 players. Server rolls the dice and validates every move.
// Token position `s`: -1 = in base, 0..51 = main track (0 = own start square),
// 52..56 = home column, 57 = finished. A token needs an exact roll to finish.
const rng = require('../rng');
const SAFE = new Set([0, 13, 26, 39, 8, 21, 34, 47]);
const END = 57;
const abs = (color, s) => (color * 13 + s) % 52;

function legal(s, seat, dice) {
  const out = [];
  s.tokens[seat].forEach((p, i) => {
    if (p === -1) { if (dice === 6) out.push(i); }
    else if (p < END && p + dice <= END) out.push(i);
  });
  return out;
}
function distinct(s, seat, idxs) {
  const seen = new Set();
  return idxs.filter((i) => { const p = s.tokens[seat][i]; if (seen.has(p)) return false; seen.add(p); return true; });
}
function next(s) {
  do { s.turn = (s.turn + 1) % s.n; } while (s.out[s.turn]);
  s.sixes = 0; s.phase = 'roll'; s.legal = [];
}
function finish(s, winner) {
  s.over = true; s.winner = winner; s.phase = 'over'; s.legal = [];
  const prog = (i) => s.tokens[i].reduce((a, p) => a + p + 1, 0);
  const rest = s.tokens.map((t, i) => i).filter((i) => i !== winner).sort((a, b) => prog(b) - prog(a));
  s.result = { winnerSeat: winner, ranking: [winner, ...rest] };
}
function doMove(s, seat, i) {
  const t = s.tokens[seat];
  const from = t[i];
  const to = from === -1 ? 0 : from + s.dice;
  t[i] = to;
  const captured = [];
  if (to <= 51) {
    const cell = abs(s.colors[seat], to);
    if (!SAFE.has(cell)) {
      for (let o = 0; o < s.n; o++) {
        if (o === seat || s.out[o]) continue;
        s.tokens[o].forEach((p, j) => {
          if (p >= 0 && p <= 51 && abs(s.colors[o], p) === cell) { s.tokens[o][j] = -1; captured.push({ seat: o, token: j }); }
        });
      }
    }
  }
  const finished = to === END;
  s.last = { seat, dice: s.dice, event: 'moved', token: i, from, to, captured, finished };
  if (t.every((p) => p === END)) { finish(s, seat); return { ok: true }; }
  if (s.dice === 6 || captured.length || finished) { s.phase = 'roll'; s.legal = []; }
  else next(s);
  return { ok: true };
}

module.exports = {
  id: 'ludo', min: 2, max: 4, turnSeconds: 20, SAFE, END,
  init(players, opts = {}) {
    const n = players.length;
    return { n, colors: n === 2 ? [0, 2] : [0, 1, 2, 3].slice(0, n),
      tokens: Array.from({ length: n }, () => [-1, -1, -1, -1]), out: Array(n).fill(false),
      turn: (opts.round || 0) % n, phase: 'roll', dice: null, legal: [], sixes: 0, last: null,
      over: false, winner: null, result: null };
  },
  turnSeat: (s) => (s.over ? -1 : s.turn),
  act(s, seat, a) {
    if (s.over) return { error: 'game_over' };
    if (seat !== s.turn) return { error: 'not_your_turn' };
    if (!a) return { error: 'bad_action' };
    if (a.type === 'roll') {
      if (s.phase !== 'roll') return { error: 'bad_phase' };
      const dice = rng.int(1, 7);
      s.dice = dice;
      s.sixes = dice === 6 ? s.sixes + 1 : 0;
      if (s.sixes >= 3) { s.last = { seat, dice, event: 'three_sixes' }; next(s); return { ok: true }; }
      const l = distinct(s, seat, legal(s, seat, dice));
      if (!l.length) { s.last = { seat, dice, event: 'no_move' }; next(s); return { ok: true }; }
      s.legal = l;
      if (l.length === 1) return doMove(s, seat, l[0]); // only one choice: play it
      s.last = { seat, dice, event: 'rolled' };
      s.phase = 'move';
      return { ok: true };
    }
    if (a.type === 'move') {
      if (s.phase !== 'move') return { error: 'bad_phase' };
      const t = s.tokens[seat];
      const i = a.token;
      if (!Number.isInteger(i) || i < 0 || i > 3) return { error: 'illegal_move' };
      if (!s.legal.some((k) => t[k] === t[i])) return { error: 'illegal_move' };
      return doMove(s, seat, i);
    }
    return { error: 'bad_action' };
  },
  timeout(s, seat) {
    return s.phase === 'roll' ? this.act(s, seat, { type: 'roll' }) : this.act(s, seat, { type: 'move', token: s.legal[0] });
  },
  leave(s, seat) {
    if (s.over) return;
    s.out[seat] = true; s.tokens[seat] = [-1, -1, -1, -1];
    const left = s.out.map((o, i) => (o ? -1 : i)).filter((i) => i >= 0);
    if (left.length === 1) finish(s, left[0]);
    else if (s.turn === seat) next(s);
  },
  view: (s) => ({ n: s.n, colors: s.colors, tokens: s.tokens, out: s.out, turn: s.turn, phase: s.phase, dice: s.dice,
    legal: s.legal, last: s.last, over: s.over, winner: s.winner }),
};
