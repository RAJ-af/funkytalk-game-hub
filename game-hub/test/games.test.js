const test = require('node:test');
const assert = require('node:assert');
const rng = require('../src/rng');
const xo = require('../src/games/xo');
const snakes = require('../src/games/snakes');
const ludo = require('../src/games/ludo');
const P = (n) => Array.from({ length: n }, (_, i) => ({ uid: 'u' + i }));
const dice = (...v) => { const q = [...v]; rng.int = () => q.shift(); };
const realInt = rng.int;
test.afterEach(() => { rng.int = realInt; });

test('xo: row win, turn order, bad moves', () => {
  const s = xo.init(P(2), { round: 0 });
  assert.equal(xo.act(s, 1, { type: 'place', cell: 0 }).error, 'not_your_turn');
  for (const [seat, cell] of [[0, 0], [1, 3], [0, 1], [1, 4]]) assert.ok(xo.act(s, seat, { type: 'place', cell }).ok);
  assert.equal(xo.act(s, 0, { type: 'place', cell: 0 }).error, 'bad_cell');
  xo.act(s, 0, { type: 'place', cell: 2 });
  assert.equal(s.over, true); assert.equal(s.result.winnerSeat, 0); assert.deepEqual(s.line, [0, 1, 2]);
  assert.equal(xo.act(s, 1, { type: 'place', cell: 5 }).error, 'game_over');
});
test('xo: draw and leave', () => {
  const s = xo.init(P(2));
  for (const [seat, cell] of [[0,0],[1,1],[0,2],[1,4],[0,3],[1,5],[0,7],[1,6],[0,8]]) xo.act(s, seat, { type: 'place', cell });
  assert.equal(s.result.winnerSeat, null);
  const t = xo.init(P(2)); xo.leave(t, 0); assert.equal(t.result.winnerSeat, 1);
});
test('snakes: ladder, snake, exact finish, three sixes', () => {
  const s = snakes.init(P(2)); s.pos[0] = 1; dice(3); snakes.act(s, 0, { type: 'roll' });
  assert.equal(s.pos[0], 14); // ladder 4 -> 14
  s.turn = 0; s.pos[0] = 11; dice(6); snakes.act(s, 0, { type: 'roll' });
  assert.equal(s.pos[0], 7); assert.equal(s.turn, 0); // snake 17 -> 7, six = extra turn
  s.pos[0] = 98; s.turn = 0; s.sixes = 0; dice(5); snakes.act(s, 0, { type: 'roll' });
  assert.equal(s.pos[0], 98); // overshoot stays
  s.turn = 0; dice(2); snakes.act(s, 0, { type: 'roll' });
  assert.equal(s.over, true); assert.equal(s.result.winnerSeat, 0);
  const t = snakes.init(P(3)); dice(6, 6, 6);
  snakes.act(t, 0, { type: 'roll' }); snakes.act(t, 0, { type: 'roll' }); const before = t.pos[0];
  snakes.act(t, 0, { type: 'roll' }); assert.equal(t.pos[0], before); assert.equal(t.turn, 1);
});
test('ludo: needs a six to leave base, then moves', () => {
  const s = ludo.init(P(2)); assert.deepEqual(s.colors, [0, 2]);
  dice(3); ludo.act(s, 0, { type: 'roll' }); assert.equal(s.turn, 1); assert.equal(s.last.event, 'no_move');
  dice(6); ludo.act(s, 1, { type: 'roll' }); // all 4 tokens equal -> auto-played, six = roll again
  assert.deepEqual(s.tokens[1].filter((p) => p === 0).length, 1); assert.equal(s.turn, 1); assert.equal(s.phase, 'roll');
});
test('ludo: capture on normal cell, none on safe cell', () => {
  const s = ludo.init(P(2)); // colors 0 and 2: seat1 start = abs 26
  s.tokens[0][0] = 20; s.tokens[1][0] = 0; // seat1 token on abs 26... seat0 s=26 would be abs 26 (safe start)
  s.tokens[0][1] = 30; s.tokens[1][1] = 10; // seat1 s=10 -> abs 36; seat0 s=30 -> abs 30; move seat0 +6 -> abs 36
  s.turn = 0; dice(6); ludo.act(s, 0, { type: 'roll' });
  assert.equal(s.phase, 'move'); ludo.act(s, 0, { type: 'move', token: 1 });
  assert.equal(s.tokens[1][1], -1); assert.equal(s.last.captured.length, 1); assert.equal(s.turn, 0); // capture = extra turn
  // safe cell: seat0 s=26 -> abs 26 holds seat1 start token, no capture
  s.tokens[0] = [-1, 22, -1, -1]; s.tokens[1] = [0, -1, -1, -1]; s.turn = 0; s.phase = 'roll';
  dice(4); ludo.act(s, 0, { type: 'roll' }); assert.equal(s.tokens[0][1], 26); assert.equal(s.tokens[1][0], 0);
});
test('ludo: exact finish needed, win ends game', () => {
  const s = ludo.init(P(2));
  s.tokens[0] = [57, 57, 57, 54]; s.turn = 0;
  dice(4); ludo.act(s, 0, { type: 'roll' }); assert.equal(s.tokens[0][3], 54); assert.equal(s.turn, 1); // overshoot -> no move
  s.turn = 0; s.phase = 'roll'; dice(3); ludo.act(s, 0, { type: 'roll' });
  assert.equal(s.over, true); assert.equal(s.result.winnerSeat, 0); assert.deepEqual(s.result.ranking, [0, 1]);
});
test('ludo: three sixes pass turn, illegal move rejected, leave', () => {
  const s = ludo.init(P(2)); s.tokens[0] = [10, 20, 57, 57]; dice(6);
  ludo.act(s, 0, { type: 'roll' }); assert.equal(s.phase, 'move');
  assert.equal(ludo.act(s, 0, { type: 'move', token: 2 }).error, 'illegal_move'); // finished token
  assert.equal(ludo.act(s, 1, { type: 'move', token: 0 }).error, 'not_your_turn');
  assert.ok(ludo.act(s, 0, { type: 'move', token: 0 }).ok); assert.equal(s.tokens[0][0], 16); assert.equal(s.turn, 0); // six = roll again
  dice(6, 6); s.phase = 'roll'; s.sixes = 1;
  ludo.act(s, 0, { type: 'roll' }); assert.equal(s.phase, 'move'); ludo.act(s, 0, { type: 'move', token: 1 });
  ludo.act(s, 0, { type: 'roll' }); assert.equal(s.last.event, 'three_sixes'); assert.equal(s.turn, 1);
  ludo.leave(s, 0); assert.equal(s.over, true); assert.equal(s.result.winnerSeat, 1);
});
