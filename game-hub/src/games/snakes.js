const rng = require('../rng');
const LADDERS = { 4: 14, 9: 31, 20: 38, 28: 84, 40: 59, 51: 67, 63: 81, 71: 91 };
const SNAKES = { 17: 7, 54: 34, 62: 19, 64: 60, 87: 24, 93: 73, 95: 75, 98: 79 };

function finish(s, winner) {
  s.over = true; s.winner = winner;
  const rest = s.pos.map((p, i) => i).filter((i) => i !== winner).sort((a, b) => s.pos[b] - s.pos[a]);
  s.result = { winnerSeat: winner, ranking: [winner, ...rest] };
}
function next(s) {
  do { s.turn = (s.turn + 1) % s.n; } while (s.out[s.turn]);
  s.sixes = 0;
}
module.exports = {
  id: 'snakes', min: 2, max: 4, turnSeconds: 12, LADDERS, SNAKES,
  init(players, opts = {}) {
    const n = players.length;
    return { n, pos: Array(n).fill(0), out: Array(n).fill(false), turn: (opts.round || 0) % n, sixes: 0,
      dice: null, last: null, over: false, winner: null, result: null };
  },
  turnSeat: (s) => (s.over ? -1 : s.turn),
  act(s, seat, a) {
    if (s.over) return { error: 'game_over' };
    if (seat !== s.turn) return { error: 'not_your_turn' };
    if (!a || a.type !== 'roll') return { error: 'bad_action' };
    const dice = rng.int(1, 7);
    s.dice = dice;
    s.sixes = dice === 6 ? s.sixes + 1 : 0;
    const from = s.pos[seat];
    if (s.sixes >= 3) { s.last = { seat, dice, from, to: from, event: 'three_sixes' }; next(s); return { ok: true }; }
    let to = from + dice, via = null;
    if (to > 100) to = from; // exact roll needed for 100
    else if (LADDERS[to]) { via = 'ladder'; to = LADDERS[to]; }
    else if (SNAKES[to]) { via = 'snake'; to = SNAKES[to]; }
    s.pos[seat] = to;
    s.last = { seat, dice, from, to, via, event: 'moved' };
    if (to === 100) { finish(s, seat); return { ok: true }; }
    if (dice !== 6) next(s);
    return { ok: true };
  },
  timeout(s, seat) { return this.act(s, seat, { type: 'roll' }); },
  leave(s, seat) {
    if (s.over) return;
    s.out[seat] = true;
    const left = s.out.map((o, i) => (o ? -1 : i)).filter((i) => i >= 0);
    if (left.length === 1) finish(s, left[0]);
    else if (s.turn === seat) next(s);
  },
  view: (s) => ({ n: s.n, pos: s.pos, out: s.out, turn: s.turn, dice: s.dice, last: s.last, over: s.over, winner: s.winner }),
};
