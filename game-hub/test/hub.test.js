const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { io: connect } = require('socket.io-client');
const { sign } = require('../src/auth');
const { createApp } = require('../src/server');
const SECRET = 'test-secret-test-secret-test-secret';
const now = () => Math.floor(Date.now() / 1000);

async function boot(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const reports = [];
  const app = createApp({ GAME_HUB_SECRET: SECRET, DATA_DIR: dir, ...extra });
  app.reporter.fetchFn = async (url, o) => { reports.push(...JSON.parse(o.body).matches); return { ok: true }; };
  app.reporter.url = 'http://x';
  await new Promise((r) => app.httpServer.listen(0, r));
  return { app, dir, reports, url: `http://localhost:${app.httpServer.address().port}` };
}
const client = (url, uid, claims = {}, exp = now() + 3600) =>
  connect(url, { transports: ['websocket'], forceNew: true, auth: { token: sign({ sub: uid, name: 'P' + uid, exp, ...claims }, SECRET) } });
const emit = (s, ev, p) => new Promise((r) => s.emit(ev, p, r));
const once = (s, ev) => new Promise((r) => s.once(ev, r));
const ready = (s) => new Promise((res, rej) => { s.once('hub:ready', res); s.once('connect_error', rej); });

test('auth: bad / expired tokens are refused', async () => {
  const { app, url } = await boot();
  const bad = connect(url, { transports: ['websocket'], forceNew: true, auth: { token: 'nope' } });
  assert.match((await once(bad, 'connect_error')).message, /unauthorized/);
  const old = client(url, 'a', {}, now() - 10);
  assert.match((await once(old, 'connect_error')).message, /expired/);
  bad.close(); old.close(); await app.close();
});

test('xo full game through sockets + match report', async () => {
  const { app, url, reports } = await boot();
  const a = client(url, 'a'), b = client(url, 'b');
  await Promise.all([ready(a), ready(b)]);
  const { code } = await emit(a, 'room:create', { game: 'xo' });
  assert.equal((await emit(b, 'room:join', { code })).ok, true);
  assert.equal((await emit(b, 'room:start', {})).error, 'not_host');
  const st = once(a, 'game:state'); await emit(a, 'room:start', {}); const first = await st;
  let turn = first.turnSeat; const sockBySeat = [a, b];
  const over = once(a, 'game:over');
  for (const cell of [0, 3, 1, 4, 2]) { assert.equal((await emit(sockBySeat[turn], 'game:act', { action: { type: 'place', cell } })).ok, true); turn = 1 - turn; }
  const res = await over;
  assert.equal(res.winnerUid, 'a');
  await app.reporter.flush();
  assert.equal(reports.length, 1); assert.equal(reports[0].winner_uid, 'a'); assert.equal(reports[0].players.length, 2);
  a.close(); b.close(); await app.close();
});

test('quick match pairs two xo players and blocks are respected', async () => {
  const { app, url } = await boot();
  const a = client(url, 'a', { blk: ['b'] }), b = client(url, 'b'), c = client(url, 'c');
  await Promise.all([ready(a), ready(b), ready(c)]);
  await emit(a, 'quick:join', { game: 'xo' }); await emit(b, 'quick:join', { game: 'xo' });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(app.hub.stats().rooms, 0); // a blocked b: not matched
  const pa = once(a, 'match:found'), mc = once(c, 'match:found');
  await emit(c, 'quick:join', { game: 'xo' });
  const [fa, fc] = await Promise.all([pa, mc]);
  assert.equal(fa.code, fc.code);
  const code = fa.code; const d = client(url, 'd'); await ready(d);
  assert.equal((await emit(d, 'room:join', { code })).error, 'already_started');
  [a, b, c, d].forEach((s) => s.close()); await app.close();
});

test('blocked player cannot join a lobby; duplicate login kicks the old socket; resume after reconnect', async () => {
  const { app, url } = await boot();
  const h = client(url, 'h'), x = client(url, 'x', { blk: ['h'] });
  await Promise.all([ready(h), ready(x)]);
  const { code } = await emit(h, 'room:create', { game: 'ludo' });
  assert.equal((await emit(x, 'room:join', { code })).error, 'blocked');
  const kicked = once(h, 'hub:kicked');
  const h2 = client(url, 'h'); const r2 = await ready(h2);
  await kicked; assert.equal(r2.resumed, code); // same room restored for the new socket
  h2.close(); x.close(); await app.close();
});

test('snapshot survives restart (room restored, player can resume)', async () => {
  const one = await boot();
  const a = client(one.url, 'a'), b = client(one.url, 'b'); await Promise.all([ready(a), ready(b)]);
  const { code } = await emit(a, 'room:create', { game: 'snakes' }); await emit(b, 'room:join', { code }); await emit(a, 'room:start', {});
  await one.app.close(); a.close(); b.close();
  const two = createApp({ GAME_HUB_SECRET: SECRET, DATA_DIR: one.dir });
  await new Promise((r) => two.httpServer.listen(0, r));
  const a2 = client(`http://localhost:${two.httpServer.address().port}`, 'a');
  const rd = await ready(a2); assert.equal(rd.resumed, code);
  const st = await once(a2, 'game:state'); assert.equal(st.code, code); assert.equal(st.state.n, 2);
  a2.close(); await two.close();
});

test('carrom through sockets: shoot returns frames to both players', async () => {
  const { app, url } = await boot();
  const a = client(url, 'a'), b = client(url, 'b'); await Promise.all([ready(a), ready(b)]);
  const { code } = await emit(a, 'room:create', { game: 'carrom' }); await emit(b, 'room:join', { code });
  const first = once(b, 'game:state'); await emit(a, 'room:start', {}); const st0 = await first;
  assert.equal(st0.state.coins.length, 19); assert.equal(st0.state.cfg.size, 1000);
  const shooter = st0.turnSeat === 0 ? a : b, other = shooter === a ? b : a;
  const got = once(other, 'game:state');
  const r = await emit(shooter, 'game:act', { action: { type: 'shoot', x: 500, angle: 0.1, power: 0.7 } });
  assert.equal(r.ok, true); const st1 = await got;
  assert.equal(st1.state.shotNo, 1); assert.ok(st1.state.last.frames.length > 3);
  assert.equal((await emit(shooter, 'game:act', { action: { type: 'shoot', x: 500, angle: 0, power: 0.5 } })).error, st1.turnSeat === st0.turnSeat ? undefined : 'not_your_turn');
  a.close(); b.close(); await app.close();
});

test('hub:hello reports version + features; unknown events get an "unsupported" ack instead of hanging; /stats shows auth failures', async () => {
  const { app, url } = await boot();
  const a = client(url, 'a'); await ready(a);
  const hi = await emit(a, 'hub:hello', { client: 'android' });
  assert.equal(hi.ok, true); assert.ok(hi.version >= 3); assert.ok(hi.features.includes('vroom') && hi.features.includes('stories'));
  assert.equal((await emit(a, 'totally:new:event', {})).error, 'unsupported');
  const bad = connect(url, { transports: ['websocket'], forceNew: true, auth: { token: 'junk' } });
  await new Promise((r) => bad.once('connect_error', r));
  const st = app.hub.stats();
  assert.equal(st.unsupported_events.last, 'totally:new:event'); assert.equal(st.auth_fail.count, 1); assert.ok(st.connections_total >= 1);
  bad.close(); a.close(); await app.close();
});
