const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { io: connect } = require('socket.io-client');
const { sign } = require('../src/auth');
const { createApp } = require('../src/server');
const games = require('../src/games');
const { decide } = require('../src/bots');
const SECRET = 'test-secret-test-secret-test-secret';
const now = () => Math.floor(Date.now() / 1000);

test('bot vs bot finishes every game with only legal actions', () => {
  for (const [id, n, cap] of [['xo', 2, 20], ['snakes', 4, 4000], ['ludo', 4, 6000], ['ludo', 2, 6000], ['carrom', 2, 320]]) {
    const g = games[id], s = g.init(Array.from({ length: n }, (_, i) => ({ uid: 'b' + i })), { round: 0 });
    let moves = 0, illegal = 0;
    while (!s.over && moves < cap) {
      const seat = g.turnSeat(s), res = g.act(s, seat, decide(id, s, seat));
      if (res.error) { illegal++; g.timeout(s, seat); }
      moves++;
    }
    assert.ok(s.over, `${id}/${n}p did not finish in ${cap} moves`);
    assert.equal(illegal, 0, `${id} bot made ${illegal} illegal moves`);
  }
});

test('solo game against a practice bot through sockets (host only, lobby only, no match report)', async () => {
  const app = createApp({ GAME_HUB_SECRET: SECRET, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'hub-')) });
  const reports = []; app.reporter.url = 'http://x'; app.reporter.fetchFn = async (u, o) => { reports.push(...JSON.parse(o.body).matches); return { ok: true }; };
  app.hub.botDelay = 15;
  await new Promise((r) => app.httpServer.listen(0, r));
  const url = `http://localhost:${app.httpServer.address().port}`;
  const mk = (uid) => connect(url, { transports: ['websocket'], forceNew: true, auth: { token: sign({ sub: uid, name: uid, exp: now() + 3600 }, SECRET) } });
  const emit = (s, ev, p) => new Promise((r) => s.emit(ev, p, r));
  const a = mk('a'), b = mk('b');
  await Promise.all([a, b].map((s) => new Promise((r) => s.once('hub:ready', r))));
  const { code } = await emit(a, 'room:create', { game: 'xo' });
  assert.equal((await emit(b, 'room:add_bot', {})).error, 'no_room');
  assert.equal((await emit(a, 'room:start', {})).error, 'not_enough_players');
  assert.ok((await emit(a, 'room:add_bot', {})).ok);
  assert.equal((await emit(a, 'room:add_bot', {})).error, 'room_full');
  const snap = app.hub.snap(app.hub.rooms.get(code)); assert.equal(snap.players[1].bot, true); assert.equal(snap.players[1].online, true);
  let last = null; a.on('game:state', (m) => { last = m; });
  const over = new Promise((r) => a.once('game:over', r));
  assert.ok((await emit(a, 'room:start', {})).ok);
  for (let guard = 0; guard < 40 && !(last && last.state.over); guard++) {
    await new Promise((r) => setTimeout(r, 40));
    if (last && !last.state.over && last.turnSeat === 0) { const cell = last.state.board.findIndex((v) => v === null); await emit(a, 'game:act', { action: { type: 'place', cell } }); }
  }
  const res = await over; assert.ok(res.ranking.length === 2);
  assert.equal(app.hub.rooms.get(code).status, 'ended');
  await app.reporter.flush(); assert.equal(reports.length, 0); // bot games give no XP
  assert.ok((await emit(a, 'room:start', {})).ok); // play again keeps the bot
  assert.ok((await emit(a, 'room:leave', {})).ok); await new Promise((r) => setTimeout(r, 100));
  assert.equal(app.hub.rooms.size, 0); // no humans left: room is gone
  a.close(); b.close(); await app.close();
});
