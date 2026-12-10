const rng = require('../rng');
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];

function finish(s, winner) {
  s.over = true; s.winner = winner;
  s.result = { winnerSeat: winner, ranking: winner === null ? [0, 1] : [winner, 1 - winner] };
}
module.exports = {
  id: 'xo', min: 2, max: 2, turnSeconds: 15,
  init(players, opts = {}) {
    return { board: Array(9).fill(null), turn: (opts.round || 0) % 2, over: false, winner: null, line: null, result: null };
  },
  turnSeat: (s) => (s.over ? -1 : s.turn),
  act(s, seat, a) {
    if (s.over) return { error: 'game_over' };
    if (seat !== s.turn) return { error: 'not_your_turn' };
    if (!a || a.type !== 'place') return { error: 'bad_action' };
    const c = a.cell;
    if (!Number.isInteger(c) || c < 0 || c > 8 || s.board[c] !== null) return { error: 'bad_cell' };
    s.board[c] = seat;
    const line = LINES.find((l) => l.every((i) => s.board[i] === seat));
    if (line) { s.line = line; finish(s, seat); }
    else if (s.board.every((v) => v !== null)) finish(s, null);
    else s.turn = 1 - seat;
    return { ok: true };
  },
  timeout(s, seat) {
    const free = s.board.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
    return this.act(s, seat, { type: 'place', cell: free[rng.int(0, free.length)] });
  },
  leave(s, seat) { if (!s.over) finish(s, 1 - seat); },
  view: (s) => ({ board: s.board, turn: s.turn, over: s.over, winner: s.winner, line: s.line }),
};
