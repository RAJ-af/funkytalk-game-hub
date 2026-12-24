const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { io: connect } = require('socket.io-client');
const { sign, ROOM_AUD } = require('../src/auth');
const { createApp } = require('../src/server');
const { RoomSongs } = require('../src/songs');
const SECRET = 'test-secret-test-secret-test-secret';
const now = () => Math.floor(Date.now() / 1000);
const URL1 = 'https://cdn.example.com/songs/u1/a.mp3', URL2 = 'https://cdn.example.com/songs/u1/b.mp3';

test('RoomSongs: play, pause, resume, seek keep one shared timeline', () => {
  let t = 1_000_000; const out = [];
  const io = { to: () => ({ emit: (ev, st) => out.push(st) }) };
  const s = new RoomSongs({ io, now: () => t, prefix: 'https://cdn.example.com/songs/' });
  assert.equal(s.apply('R', 'play_now', { track: { song_url: 'https://evil.com/x.mp3', title: 'x', duration_ms: 60000 } }, 'h').error, 'bad_track');
  assert.equal(s.apply('R', 'play_now', { track: { song_url: URL1, title: 'A', duration_ms: 500 } }, 'h').error, 'bad_track'); // too short
  assert.equal(s.apply('R', 'play_now', { track: { song_url: URL1, title: 'A', duration_ms: 60000 } }, 'h').ok, true);
  t += 10000;
  assert.equal(s.pos(s.get('R')), 10000);
  s.apply('R', 'pause'); assert.equal(s.get('R').status, 'paused'); assert.equal(s.get('R').position_ms, 10000);
  t += 5000; assert.equal(s.pos(s.get('R')), 10000, 'paused time does not move');
  s.apply('R', 'play'); t += 2000; assert.equal(s.pos(s.get('R')), 12000);
  s.apply('R', 'seek', { position_ms: 40000 }); assert.equal(s.pos(s.get('R')), 40000);
  s.apply('R', 'seek', { position_ms: 9e9 }); assert.equal(s.get('R').position_ms, 59500);
  assert.equal(out.length, 5, 'one broadcast per change, nothing else');
  s.shutdown();
});

test('RoomSongs: queue, skip, end of track, stop', () => {
  let t = 0; const out = [];
  const io = { to: () => ({ emit: (ev, st) => out.push(st) }) };
  const s = new RoomSongs({ io, now: () => t });
  s.apply('R', 'play_now', { track: { song_url: URL1, title: 'A', duration_ms: 30000 } }, 'h');
  assert.equal(s.apply('R', 'enqueue', { track: { song_url: URL2, title: 'B', duration_ms: 20000 } }, 'h').ok, true);
  assert.equal(s.get('R').queue.length, 1);
  assert.equal(out.at(-1).queue[0].song_url, undefined, 'queue broadcast has no urls');
  const id = s.get('R').track_id;
  assert.equal(s.ended('R', id), false, 'client cannot end a song early');
  t = 29000; assert.equal(s.ended('R', id), true);
  assert.equal(s.get('R').title, 'B'); assert.equal(s.get('R').status, 'playing');
  assert.equal(s.ended('R', id), false, 'old track id is ignored');
  s.apply('R', 'skip'); assert.equal(s.get('R').status, 'stopped'); assert.equal(s.get('R').song_url, null);
  s.apply('R', 'play_now', { track: { song_url: URL1, title: 'A', duration_ms: 30000 } }, 'h'); s.apply('R', 'stop');
  assert.equal(s.get('R').status, 'stopped'); assert.equal(s.count(), 0);
  s.shutdown();
});

test('RoomSongs: the track timer advances the queue without any client', async () => {
  const out = [];
  const io = { to: () => ({ emit: (ev, st) => out.push(st) }) };
  const s = new RoomSongs({ io });
  s.apply('R', 'play_now', { track: { song_url: URL1, title: 'A', duration_ms: 1000 } }, 'h');
  s.apply('R', 'enqueue', { track: { song_url: URL2, title: 'B', duration_ms: 5000 } }, 'h');
  await new Promise((r) => setTimeout(r, 1700));
  assert.equal(s.get('R').title, 'B'); assert.equal(s.get('R').status, 'playing');
  s.shutdown();
});

test('RoomSongs: restore keeps a playing song on the same timeline after a restart', () => {
  let t = 0; const io = { to: () => ({ emit() {} }) };
  const a = new RoomSongs({ io, now: () => t });
  a.apply('R', 'play_now', { track: { song_url: URL1, title: 'A', duration_ms: 60000 } }, 'h');
  const snap = JSON.parse(JSON.stringify(a.toJSON())); a.shutdown();
  t = 20000; const b = new RoomSongs({ io, now: () => t }); b.restore(snap);
  assert.equal(b.pos(b.get('R')), 20000); b.shutdown();
});

async function boot(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const app = createApp({ GAME_HUB_SECRET: SECRET, DATA_DIR: dir, SONG_URL_PREFIX: 'https://cdn.example.com/songs/', SONG_HOST_GRACE_MS: '300', ...extra });
  await new Promise((r) => app.httpServer.listen(0, r));
  return { app, url: `http://localhost:${app.httpServer.address().port}` };
}
const client = (url, uid) => connect(url, { transports: ['websocket'], forceNew: true, auth: { token: sign({ sub: uid, name: uid, exp: now() + 3600 }, SECRET) } });
const emit = (s, ev, p) => new Promise((r) => s.emit(ev, p, r));
const ready = (s) => new Promise((res, rej) => { s.once('hub:ready', res); s.once('connect_error', rej); });
const pass = (uid, room, role, over = {}) => sign({ sub: uid, room, role, aud: ROOM_AUD, exp: now() + 7200, ...over }, SECRET);
const once = (s, ev) => new Promise((r) => s.once(ev, r));

test('room songs over sockets: host and staff control, listeners follow, late joiner syncs, host gone stops it', async () => {
  const { app, url } = await boot();
  const h = client(url, 'h'), l = client(url, 'l'), m = client(url, 'm');
  await Promise.all([ready(h), ready(l), ready(m)]);
  assert.ok((await emit(h, 'vroom:watch', { pass: pass('h', 'R1', 'host') })).ok);
  assert.ok((await emit(l, 'vroom:watch', { pass: pass('l', 'R1', 'listener') })).ok);
  const track = { song_url: URL1, title: 'Hello', duration_ms: 120000 };
  assert.equal((await emit(l, 'song:control', { room_id: 'R1', action: 'play_now', track })).error, 'not_allowed');
  assert.equal((await emit(h, 'song:control', { room_id: 'R1', action: 'play_now', track: { ...track, song_url: 'https://evil.com/a.mp3' } })).error, 'bad_track');
  const gotL = once(l, 'song:state');
  assert.ok((await emit(h, 'song:control', { room_id: 'R1', action: 'play_now', track })).ok);
  const st = await gotL;
  assert.equal(st.status, 'playing'); assert.equal(st.title, 'Hello'); assert.ok(st.server_now_ms >= st.updated_at_ms);
  // late joiner (staff) gets the state right after watching, and may control
  const gotM = once(m, 'song:state');
  assert.ok((await emit(m, 'vroom:watch', { pass: pass('m', 'R1', 'listener', { staff: true }) })).ok);
  assert.equal((await gotM).status, 'playing');
  assert.ok((await emit(m, 'song:control', { room_id: 'R1', action: 'pause' })).ok);
  assert.equal((await emit(l, 'song:sync', { room_id: 'R1' })).state.status, 'paused');
  assert.equal((await emit(l, 'song:control', { room_id: 'R1', action: 'play' })).error, 'not_allowed');
  // host leaves and does not come back: song stops for the others
  const gone = once(l, 'song:state');
  await emit(h, 'vroom:unwatch', { room: 'R1' });
  const s2 = await gone; assert.equal(s2.status, 'stopped'); assert.equal(s2.reason, 'host_gone');
  h.close(); l.close(); m.close(); await app.close();
});

test('/internal/room-song needs the hub secret and only accepts known actions', async () => {
  const { app, url } = await boot();
  const post = (headers, body) => fetch(url + '/internal/room-song', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const body = { room_id: 'R9', song_url: URL1, title: 'T', duration_ms: 90000, started_by: 'u', action: 'play_now' };
  assert.equal((await post({}, body)).status, 401);
  assert.equal((await post({ 'x-hub-secret': 'wrong-secret-wrong-secret-wrong' }, body)).status, 403);
  assert.equal((await fetch(url + '/internal/room-song')).status, 405);
  assert.equal((await post({ 'x-hub-secret': SECRET }, { ...body, action: 'explode' })).status, 400);
  assert.equal((await post({ 'x-hub-secret': SECRET }, { ...body, song_url: 'https://evil.com/a.mp3' })).status, 400);
  const ok = await post({ 'x-hub-secret': SECRET }, body); assert.equal(ok.status, 200);
  assert.equal((await ok.json()).state.title, 'T');
  assert.equal((await (await fetch(url + '/stats')).json()).song_rooms, 1);
  assert.equal((await post({ 'x-hub-secret': SECRET }, { room_id: 'R9', action: 'clear' })).status, 200);
  assert.equal((await (await fetch(url + '/stats')).json()).song_rooms, 0);
  await app.close();
});
