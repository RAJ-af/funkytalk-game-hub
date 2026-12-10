const test = require('node:test');
const assert = require('node:assert');
const carrom = require('../src/games/carrom');
const real = carrom.hooks.simulate;
test.afterEach(() => { carrom.hooks.simulate = real; });
const P = [{ uid: 'a' }, { uid: 'b' }];
const shoot = (s, seat, o = {}) => carrom.act(s, seat, { type: 'shoot', x: 500, angle: 0, power: 0.5, ...o });
// force a shot outcome: ids pocketed, striker foul or not
function force(ids, foul = false) {
  carrom.hooks.simulate = (coins) => ({ frames: [], pockets: ids.map((i, k) => ({ i, pocket: k % 4, f: 1 })), strikerPocket: foul ? { pocket: 0, f: 1 } : null, strikerPocketed: foul,
    alive: coins.map((c, i) => c.alive && !ids.includes(i)), x: coins.map((c) => c.x), y: coins.map((c) => c.y) });
}
const W = (n) => n, B = (n) => 9 + n, Q = 18; // white ids 0-8, black 9-17

test('layout: 9 white, 9 black, queen in the centre, nothing overlaps', () => {
  const s = carrom.init(P);
  assert.equal(s.coins.filter((c) => c.c === 0).length, 9); assert.equal(s.coins.filter((c) => c.c === 1).length, 9);
  assert.deepEqual([s.coins[Q].x, s.coins[Q].y], [500, 500]);
  for (let i = 0; i < 19; i++) for (let j = i + 1; j < 19; j++) assert.ok(Math.hypot(s.coins[i].x - s.coins[j].x, s.coins[i].y - s.coins[j].y) >= 42);
});
test('physics: shot is finite, stays on the board, frames are compact, a coin rolled into a pocket is pocketed', () => {
  const s = carrom.init(P); assert.ok(shoot(s, 0, { power: 0.9 }).ok);
  assert.ok(s.last.frames.length > 5 && s.last.frames.length < 400);
  for (const c of s.coins) if (c.alive) assert.ok(c.x >= 20 && c.x <= 980 && c.y >= 20 && c.y <= 980 && Number.isFinite(c.x));
  const coins = s.coins.map((c) => ({ ...c, alive: false })); coins[0] = { ...coins[0], alive: true, x: 120, y: 120 };
  const r = carrom.simulate(coins, 500, 865, 0, 0); // coin at rest: nothing happens
  assert.equal(r.pockets.length, 0);
  coins[0].x = 90; coins[0].y = 90; const r2 = carrom.simulate(coins, 190, 190, -400, -400); // striker hits the coin toward the corner
  assert.ok(r2.pockets.some((p) => p.i === 0 && p.pocket === 0));
});
test('validation: turn, numbers, striker blocked on the baseline', () => {
  const s = carrom.init(P);
  assert.equal(shoot(s, 1).error, 'not_your_turn');
  assert.equal(shoot(s, 0, { power: 2 }).error, 'bad_shot'); assert.equal(shoot(s, 0, { x: 100 }).error, 'bad_shot');
  assert.equal(shoot(s, 0, { angle: NaN }).error, 'bad_shot'); assert.equal(carrom.act(s, 0, { type: 'roll' }).error, 'bad_action');
  s.coins[5].x = 500; s.coins[5].y = 865; assert.equal(shoot(s, 0).error, 'blocked'); assert.ok(shoot(s, 0, { x: 300 }).ok);
});
test('rules: own coin keeps the turn, miss or opponent coin passes it', () => {
  let s = carrom.init(P); force([W(0)]); shoot(s, 0); assert.equal(s.turn, 0); assert.deepEqual(s.done[0], [0]);
  s = carrom.init(P); force([]); shoot(s, 0); assert.equal(s.turn, 1);
  s = carrom.init(P); force([B(0)]); shoot(s, 0); assert.equal(s.turn, 1); assert.deepEqual(s.done[1], [9]); // helps the opponent
});
test('rules: striker foul returns one of your coins to the centre and passes the turn', () => {
  const s = carrom.init(P); force([W(0)]); shoot(s, 0); force([], true); shoot(s, 0);
  assert.equal(s.turn, 1); assert.deepEqual(s.done[0], []); assert.ok(s.coins[0].alive); assert.ok(s.last.events.includes('coin_returned'));
});
test('rules: queen needs a cover coin (same shot, or the next shot), else returns to the centre', () => {
  let s = carrom.init(P); force([Q, W(1)]); shoot(s, 0); assert.equal(s.queen.st, 'pocketed'); assert.equal(s.turn, 0);
  s = carrom.init(P); force([Q]); shoot(s, 0); assert.equal(s.queen.st, 'pending'); assert.equal(s.turn, 0);
  force([W(2)]); shoot(s, 0); assert.equal(s.queen.st, 'pocketed'); assert.equal(s.queen.by, 0);
  s = carrom.init(P); force([Q]); shoot(s, 0); force([]); shoot(s, 0);
  assert.equal(s.queen.st, 'board'); assert.ok(s.coins[Q].alive); assert.equal(s.turn, 1);
  s = carrom.init(P); force([Q]); shoot(s, 0); force([], true); shoot(s, 0); assert.equal(s.queen.st, 'board'); // foul cancels the queen
});
test('rules: last own coin before the queen is returned; win needs all 9 and the queen', () => {
  const s = carrom.init(P); s.done[0] = [0, 1, 2, 3, 4, 5, 6, 7]; for (let i = 0; i < 8; i++) s.coins[i].alive = false;
  force([W(8)]); shoot(s, 0);
  assert.equal(s.over, false); assert.ok(s.last.events.includes('last_coin_returned')); assert.equal(s.turn, 1);
  s.turn = 0; s.queen = { st: 'pocketed', by: 1 }; force([W(8)]); shoot(s, 0);
  assert.equal(s.over, true); assert.equal(s.result.winnerSeat, 0); assert.deepEqual(s.result.ranking, [0, 1]);
});
test('rules: pocketing the opponent last coin can finish THEIR game; leave and timeout', () => {
  const s = carrom.init(P); s.queen = { st: 'pocketed', by: 0 }; s.done[1] = [9, 10, 11, 12, 13, 14, 15, 16]; for (let i = 9; i < 17; i++) s.coins[i].alive = false;
  force([B(8)]); shoot(s, 0); assert.equal(s.over, true); assert.equal(s.result.winnerSeat, 1);
  const t = carrom.init(P); carrom.leave(t, 0); assert.equal(t.result.winnerSeat, 1);
  const u = carrom.init(P); assert.ok(carrom.timeout(u, 0).ok); assert.equal(u.shotNo, 1);
});
test('rules: shot limit ends the game by score', () => {
  const s = carrom.init(P); s.shots = 299; s.done[1] = [9, 10]; force([W(0)]); shoot(s, 0); s.over || assert.fail('should be over');
  assert.equal(s.result.winnerSeat, 1 - 1 === 0 && s.done[0].length > s.done[1].length ? 0 : 1);
});
