// Carrom, 2 players. The SERVER simulates every shot (a few ms of CPU) and sends compact frames
// that the phones just replay, so no desync and no cheating. Seat 0 = white (shoots from the bottom),
// seat 1 = black (top). Board is 1000 x 1000 units, y grows downward. Phones render seat 1 rotated 180 degrees.
const rng = require('../rng');
const W = 1000, RC = 21, RS = 28, POCKET_R = 48, BASE = [865, 135], XMIN = 210, XMAX = 790, CENTER = 500;
const DT = 1 / 240, EVERY = 8, MAX_STEPS = 2400, DRAG = 1.05, DECEL = 55, STOP = 6, E_COIN = 0.92, E_WALL = 0.78, M_COIN = 1, M_STRIKER = 1.8;
const POCKETS = [[0, 0], [W, 0], [0, W], [W, W]];
const NC = 19, QUEEN = 18, STRIKER = 19, MAX_SHOTS = 300;
const CFG = { size: W, coinR: RC, strikerR: RS, pocketR: POCKET_R, baseY: BASE, xMin: XMIN, xMax: XMAX, maxAngle: 1.4, frameHz: 240 / EVERY };

function layout() { // ids 0-8 white, 9-17 black, 18 queen
  const pos = new Array(NC), next = [0, 9];
  pos[QUEEN] = { c: 2, x: CENTER, y: CENTER };
  const put = (c, x, y) => { const id = next[c]++; pos[id] = { c, x, y }; };
  for (let i = 0; i < 6; i++) { const a = (i * 60) * Math.PI / 180; put(i % 2, CENTER + 42.5 * Math.cos(a), CENTER + 42.5 * Math.sin(a)); }
  for (let j = 0; j < 12; j++) { const a = (j * 30) * Math.PI / 180; put(j % 2, CENTER + 86 * Math.cos(a), CENTER + 86 * Math.sin(a)); }
  return pos;
}

// ---- physics ----------------------------------------------------------------------------
function simulate(coins, sx, sy, vx0, vy0) {
  const N = NC + 1, X = new Float64Array(N), Y = new Float64Array(N), VX = new Float64Array(N), VY = new Float64Array(N);
  const R = new Float64Array(N), M = new Float64Array(N), alive = new Uint8Array(N), last = new Int32Array(N * 2);
  for (let i = 0; i < NC; i++) { X[i] = coins[i].x; Y[i] = coins[i].y; alive[i] = coins[i].alive ? 1 : 0; R[i] = RC; M[i] = M_COIN; last[i * 2] = alive[i] ? Math.round(X[i] * 10) : -1; last[i * 2 + 1] = alive[i] ? Math.round(Y[i] * 10) : -1; }
  X[STRIKER] = sx; Y[STRIKER] = sy; VX[STRIKER] = vx0; VY[STRIKER] = vy0; R[STRIKER] = RS; M[STRIKER] = M_STRIKER; alive[STRIKER] = 1; last[STRIKER * 2] = -1; last[STRIKER * 2 + 1] = -1;
  const frames = [], pockets = []; let strikerPocket = null, step = 0;
  const emit = (f) => {
    const row = [];
    for (let i = 0; i < N; i++) {
      const xi = alive[i] ? Math.round(X[i] * 10) : -1, yi = alive[i] ? Math.round(Y[i] * 10) : -1;
      if (xi !== last[i * 2] || yi !== last[i * 2 + 1]) { row.push(i, xi, yi); last[i * 2] = xi; last[i * 2 + 1] = yi; }
    }
    if (row.length) frames.push([f, row]);
  };
  for (step = 1; step <= MAX_STEPS; step++) {
    let moving = false;
    for (let i = 0; i < N; i++) {
      if (!alive[i]) continue;
      if (VX[i] !== 0 || VY[i] !== 0) {
        X[i] += VX[i] * DT; Y[i] += VY[i] * DT;
        const sp = Math.hypot(VX[i], VY[i]), ns = sp * (1 - DRAG * DT) - DECEL * DT;
        if (ns < STOP) { VX[i] = 0; VY[i] = 0; } else { const k = ns / sp; VX[i] *= k; VY[i] *= k; moving = true; }
      }
    }
    for (let i = 0; i < N; i++) { // pockets
      if (!alive[i]) continue;
      for (let p = 0; p < 4; p++) {
        if (Math.hypot(X[i] - POCKETS[p][0], Y[i] - POCKETS[p][1]) < POCKET_R) {
          alive[i] = 0; VX[i] = 0; VY[i] = 0; const f = Math.ceil(step / EVERY);
          if (i === STRIKER) strikerPocket = { pocket: p, f }; else pockets.push({ i, pocket: p, f });
          break;
        }
      }
    }
    for (let i = 0; i < N; i++) { // walls
      if (!alive[i]) continue;
      const r = R[i];
      if (X[i] < r) { X[i] = r; VX[i] = Math.abs(VX[i]) * E_WALL; } else if (X[i] > W - r) { X[i] = W - r; VX[i] = -Math.abs(VX[i]) * E_WALL; }
      if (Y[i] < r) { Y[i] = r; VY[i] = Math.abs(VY[i]) * E_WALL; } else if (Y[i] > W - r) { Y[i] = W - r; VY[i] = -Math.abs(VY[i]) * E_WALL; }
    }
    for (let i = 0; i < N; i++) { // coin collisions
      if (!alive[i]) continue;
      for (let j = i + 1; j < N; j++) {
        if (!alive[j]) continue;
        const dx = X[j] - X[i], dy = Y[j] - Y[i], min = R[i] + R[j];
        if (dx > min || dx < -min || dy > min || dy < -min) continue;
        const d = Math.hypot(dx, dy);
        if (d >= min || d === 0) continue;
        const nx = dx / d, ny = dy / d, wi = 1 / M[i], wj = 1 / M[j], ov = min - d;
        X[i] -= nx * ov * wi / (wi + wj); Y[i] -= ny * ov * wi / (wi + wj); X[j] += nx * ov * wj / (wi + wj); Y[j] += ny * ov * wj / (wi + wj);
        const rvn = (VX[j] - VX[i]) * nx + (VY[j] - VY[i]) * ny;
        if (rvn < 0) { const J = -(1 + E_COIN) * rvn / (wi + wj); VX[i] -= J * wi * nx; VY[i] -= J * wi * ny; VX[j] += J * wj * nx; VY[j] += J * wj * ny; moving = true; }
      }
    }
    if (step % EVERY === 0) emit(step / EVERY);
    if (!moving) { let any = false; for (let i = 0; i < N; i++) if (alive[i] && (VX[i] || VY[i])) { any = true; break; } if (!any) break; }
  }
  if (step % EVERY !== 0) emit(Math.ceil(step / EVERY));
  const ax = [], ay = [], al = [];
  for (let i = 0; i < NC; i++) { al.push(!!alive[i]); ax.push(X[i]); ay.push(Y[i]); }
  return { frames, pockets, strikerPocket, strikerPocketed: !!strikerPocket, alive: al, x: ax, y: ay, steps: step };
}
const hooks = { simulate }; // tests replace this to force outcomes

// ---- rules ------------------------------------------------------------------------------
const free = (s, x, y, r) => s.coins.every((c) => !c.alive || Math.hypot(c.x - x, c.y - y) >= r + RC + 1);
function placeNear(s, id) { // returns a coin to the board: centre, else nearest free spot around it
  const c = s.coins[id];
  for (let ring = 0; ring < 12; ring++) {
    const n = ring === 0 ? 1 : ring * 8;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2, x = CENTER + Math.cos(a) * ring * 45, y = CENTER + Math.sin(a) * ring * 45;
      if (free(s, x, y, RC)) { c.alive = true; c.x = x; c.y = y; return; }
    }
  }
  c.alive = true; c.x = CENTER; c.y = CENTER;
}
function finish(s, winner) {
  s.over = true; s.winner = winner;
  s.result = { winnerSeat: winner, ranking: winner === null ? [0, 1] : [winner, 1 - winner] };
}
function score(s, seat) { return s.done[seat].length + (s.queen.st === 'pocketed' && s.queen.by === seat ? 3 : 0); }

function resolve(s, seat, res, params) {
  const own = seat, opp = 1 - seat;
  s.shotNo++; s.shots++;
  const prior = s.done[own].slice();
  for (let i = 0; i < NC; i++) { const c = s.coins[i]; c.alive = res.alive[i]; c.x = res.x[i]; c.y = res.y[i]; }
  const pk = res.pockets.map((p) => p.i);
  const ownP = pk.filter((i) => s.coins[i].c === own), oppP = pk.filter((i) => s.coins[i].c === opp), queenP = pk.includes(QUEEN);
  const events = []; let continues = false; const foul = !!res.strikerPocketed;
  ownP.forEach((i) => s.done[own].push(i)); oppP.forEach((i) => s.done[opp].push(i));
  if (foul) {
    events.push('foul');
    if (queenP) { placeNear(s, QUEEN); events.push('queen_returned'); }
    if (s.queen.st === 'pending' && s.queen.by === seat) { placeNear(s, QUEEN); s.queen = { st: 'board', by: null }; events.push('queen_returned'); }
    if (prior.length) { const back = prior[0]; placeNear(s, back); s.done[own] = s.done[own].filter((x) => x !== back); events.push('coin_returned'); }
  } else {
    if (queenP) s.queen = { st: 'pending', by: seat };
    if (s.queen.st === 'pending' && s.queen.by === seat) {
      if (ownP.length > 0 || s.done[own].length === 9) { s.queen = { st: 'pocketed', by: seat }; events.push('queen_covered'); }
      else if (queenP) { events.push('queen_pending'); continues = true; }
      else { placeNear(s, QUEEN); s.queen = { st: 'board', by: null }; events.push('queen_returned'); }
    }
    if (ownP.length > 0) continues = true;
    if (s.done[own].length === 9 && s.queen.st !== 'pocketed') { // last coin before the queen is not allowed
      const back = ownP[ownP.length - 1]; placeNear(s, back); s.done[own] = s.done[own].filter((x) => x !== back);
      events.push('last_coin_returned'); continues = false;
    }
  }
  const q = s.queen.st === 'pocketed';
  s.last = { seat, shotNo: s.shotNo, ...params, frames: res.frames, pockets: res.pockets.map((p) => ({ id: p.i, c: s.coins[p.i].c, pocket: p.pocket, f: p.f })), strikerPocket: res.strikerPocket || null, events, continues };
  if (q && !foul && s.done[own].length === 9) finish(s, own);
  else if (q && s.done[opp].length === 9) finish(s, opp);
  else if (s.shots >= MAX_SHOTS) { const a = score(s, 0), b = score(s, 1); finish(s, a === b ? null : a > b ? 0 : 1); }
  if (!s.over) s.turn = continues ? seat : opp;
  return { ok: true };
}

module.exports = {
  id: 'carrom', min: 2, max: 2, turnSeconds: 25, CFG, hooks, layout, simulate, placeNear,
  init(players, opts = {}) {
    const pos = layout();
    return { coins: pos.map((p, id) => ({ id, c: p.c, x: p.x, y: p.y, alive: true })), done: [[], []], queen: { st: 'board', by: null },
      turn: (opts.round || 0) % 2, shots: 0, shotNo: 0, last: null, over: false, winner: null, result: null };
  },
  turnSeat: (s) => (s.over ? -1 : s.turn),
  act(s, seat, a) {
    if (s.over) return { error: 'game_over' };
    if (seat !== s.turn) return { error: 'not_your_turn' };
    if (!a || a.type !== 'shoot') return { error: 'bad_action' };
    const { x, angle, power } = a;
    if (![x, angle, power].every(Number.isFinite) || x < XMIN || x > XMAX || Math.abs(angle) > CFG.maxAngle || power < 0 || power > 1) return { error: 'bad_shot' };
    const sy = BASE[seat];
    if (!free(s, x, sy, RS)) return { error: 'blocked' };
    const speed = 250 + Math.max(0.03, power) * 2250;
    const dx = seat === 0 ? Math.sin(angle) : -Math.sin(angle), dy = seat === 0 ? -Math.cos(angle) : Math.cos(angle);
    const res = hooks.simulate(s.coins, x, sy, dx * speed, dy * speed);
    return resolve(s, seat, res, { x, angle, power, sy });
  },
  timeout(s, seat) {
    for (let k = 0; k < 30; k++) for (const sgn of [1, -1]) {
      const x = CENTER + sgn * k * 20;
      if (x >= XMIN && x <= XMAX && free(s, x, BASE[seat], RS)) return this.act(s, seat, { type: 'shoot', x, angle: (rng.int(-20, 21)) / 100, power: 0.35 });
    }
    s.turn = 1 - s.turn; return { ok: true };
  },
  leave(s, seat) { if (!s.over) finish(s, 1 - seat); },
  view(s) {
    return { cfg: CFG, coins: s.coins.filter((c) => c.alive).map((c) => [c.id, c.c, Math.round(c.x * 10) / 10, Math.round(c.y * 10) / 10]),
      done: s.done, queen: s.queen, turn: s.turn, shots: s.shots, shotNo: s.shotNo, last: s.last, over: s.over, winner: s.winner };
  },
};
