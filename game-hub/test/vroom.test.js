const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { io: connect } = require('socket.io-client');
const { sign, ROOM_AUD } = require('../src/auth');
const { createApp } = require('../src/server');
const SECRET = 'test-secret-test-secret-test-secret';
const now = () => Math.floor(Date.now() / 1000);
async function boot() {
  const app = createApp({ GAME_HUB_SECRET: SECRET, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'hub-')) });
  await new Promise((r) => app.httpServer.listen(0, r));
  return { app, url: `http://localhost:${app.httpServer.address().port}` };
}
const client = (url, uid) => connect(url, { transports: ['websocket'], forceNew: true, auth: { token: sign({ sub: uid, name: 'P' + uid, exp: now() + 3600 }, SECRET) } });
const pass = (uid, room, role, over = {}) => sign({ sub: uid, room, role, aud: ROOM_AUD, exp: now() + 7200, ...over }, SECRET);
const emit = (s, ev, p) => new Promise((r) => s.emit(ev, p, r));
const once = (s, ev) => new Promise((r) => s.once(ev, r));
const ready = (s) => new Promise((res, rej) => { s.once('hub:ready', res); s.once('connect_error', rej); });

test('voice-room games: pass checks, role rules, banner for watchers, join/spectate need the pass', async () => {
  const { app, url } = await boot();
  const h = client(url, 'h'), l = client(url, 'l'), x = client(url, 'x'), sp = client(url, 'sp');
  await Promise.all([ready(h), ready(l), ready(x), ready(sp)]);
  assert.equal((await emit(h, 'vroom:watch', { pass: 'junk' })).error, 'bad_pass');
  assert.equal((await emit(h, 'vroom:watch', { pass: pass('someone-else', 'R1', 'host') })).error, 'bad_pass'); // pass belongs to another user
  assert.equal((await emit(h, 'vroom:watch', { pass: sign({ sub: 'h', room: 'R1', exp: now() + 60 }, SECRET) })).error, 'bad_pass'); // game token is not a room pass
  assert.equal((await emit(h, 'room:create', { game: 'ludo', link: 'R1' })).error, 'not_in_voice_room');
  assert.ok((await emit(h, 'vroom:watch', { pass: pass('h', 'R1', 'host') })).ok);
  assert.ok((await emit(l, 'vroom:watch', { pass: pass('l', 'R1', 'listener') })).ok);
  assert.ok((await emit(sp, 'vroom:watch', { pass: pass('sp', 'R1', 'speaker') })).ok);
  assert.equal((await emit(l, 'room:create', { game: 'ludo', link: 'R1' })).error, 'not_allowed'); // listeners cannot open a game
  assert.equal((await emit(sp, 'room:create', { game: 'ludo', link: 'R1' })).error, 'not_allowed'); // nor speakers: host only, like start_room_game
  const banner = once(l, 'vroom:game');
  const mk = await emit(h, 'room:create', { game: 'ludo', link: 'R1' });
  assert.ok(mk.ok); const b = await banner;
  assert.deepEqual([b.game, b.status, b.hostUid, b.players.length, b.link], ['ludo', 'lobby', 'h', 1, 'R1']);
  assert.equal((await emit(h, 'room:create', { game: 'xo', link: 'R1' })).error, 'game_already_open');
  assert.equal((await emit(x, 'room:join', { code: mk.code })).error, 'not_in_voice_room'); // not in that voice room
  assert.equal((await emit(x, 'room:spectate', { code: mk.code })).error, 'not_in_voice_room');
  assert.ok((await emit(l, 'room:join', { code: mk.code })).ok);
  assert.ok((await emit(sp, 'room:spectate', { code: mk.code })).ok);
  assert.equal(app.hub.snap(app.hub.rooms.get(mk.code)).spectators, 1);
  const st = once(sp, 'game:state'); assert.ok((await emit(h, 'room:start', {})).ok); const first = await st;
  assert.equal(first.state.n, 2);
  assert.equal((await emit(sp, 'game:act', { action: { type: 'roll' } })).error, 'not_playing'); // spectators cannot play
  assert.ok((await emit(sp, 'room:emote', { e: '🔥' })).ok); // but they can cheer
  const closedBanner = once(l, 'vroom:game');
  assert.ok((await emit(h, 'room:close', {})).ok);
  assert.equal((await closedBanner).closed, true); assert.equal(app.hub.rooms.size, 0);
  [h, l, x, sp].forEach((s) => s.close()); await app.close();
});

test('leaving the voice room (unwatch) leaves the lobby and stops spectating', async () => {
  const { app, url } = await boot();
  const h = client(url, 'h'), v = client(url, 'v'); await Promise.all([ready(h), ready(v)]);
  await emit(h, 'vroom:watch', { pass: pass('h', 'R2', 'host') }); await emit(v, 'vroom:watch', { pass: pass('v', 'R2', 'listener') });
  const { code } = await emit(h, 'room:create', { game: 'xo', link: 'R2' });
  await emit(v, 'room:spectate', { code }); assert.equal(app.hub.rooms.get(code).specs.size, 1);
  await emit(v, 'vroom:unwatch', { room: 'R2' }); assert.equal(app.hub.rooms.get(code).specs.size, 0);
  await emit(h, 'vroom:unwatch', { room: 'R2' }); assert.equal(app.hub.rooms.size, 0); // host left the voice room: empty lobby is gone
  h.close(); v.close(); await app.close();
});
