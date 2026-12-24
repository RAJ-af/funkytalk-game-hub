const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { io: connect } = require('socket.io-client');
const { sign } = require('../src/auth');
const { createApp } = require('../src/server');
const { normalizeAction, describeAction } = require('../src/actions');
const { makeLogger } = require('../src/logger');
const SECRET = 'test-secret-test-secret-test-secret';
const now = () => Math.floor(Date.now() / 1000);

test('normalizeAction understands what the client meant', () => {
  assert.deepEqual(normalizeAction({ type: 'roll' }, 'ludo'), { type: 'roll' });
  assert.deepEqual(normalizeAction({ type: 'ROLL' }, 'ludo'), { type: 'roll' });
  assert.deepEqual(normalizeAction({ type: 'RollDice' }, 'snakes'), { type: 'roll' });
  assert.deepEqual(normalizeAction({ kind: 'roll_dice' }, 'ludo'), { type: 'roll' });
  assert.deepEqual(normalizeAction('roll', 'ludo'), { type: 'roll' });
  assert.deepEqual(normalizeAction('{"type":"roll"}', 'snakes'), { type: 'roll' });
  assert.deepEqual(normalizeAction({ type: 'MOVE_TOKEN', tokenIndex: '2' }, 'ludo'), { type: 'move', token: 2 });
  assert.deepEqual(normalizeAction({ move: { token: 3 } }, 'ludo'), { type: 'move', token: 3 });
  assert.deepEqual(normalizeAction({ type: 'tap', index: 4 }, 'xo'), { type: 'place', cell: 4 });
  assert.deepEqual(normalizeAction({ type: 'tap', token: 1 }, 'ludo'), { type: 'move', token: 1 });
  assert.deepEqual(normalizeAction({ type: 'Shoot', x: '10', angle: 0.2, power: 0.5 }, 'carrom'), { type: 'shoot', x: 10, angle: 0.2, power: 0.5 });
  // things that must stay refused
  assert.equal(normalizeAction({ foo: 1 }, 'ludo'), null);
  assert.equal(normalizeAction({ type: 'place' }, 'ludo'), null);
  assert.equal(normalizeAction({ type: 'roll' }, 'xo'), null);
  assert.equal(normalizeAction(null, 'ludo'), null);
  assert.equal(normalizeAction([1], 'ludo'), null);
});

test('describeAction never prints free text', () => {
  assert.equal(describeAction({ type: 'ROLL', foo: 1 }), '{type,foo type=ROLL}');
  assert.equal(describeAction(undefined), 'missing');
  assert.match(describeAction('hello\nworld'), /^string\(hello\?world\)$/);
});

test('logger limits repeated lines per minute', () => {
  const out = []; let t = 0;
  const lg = makeLogger((l) => out.push(l), 'info', () => t);
  for (let i = 0; i < 15; i++) lg.limited('warn', 'k', 'same', 3);
  assert.equal(out.length, 3);
  t = 61000; lg.limited('warn', 'k', 'again', 3);
  assert.equal(out.length, 5); assert.match(out[3], /12 more lines suppressed/);
  const quiet = []; makeLogger((l) => quiet.push(l), 'warn').info('x'); assert.equal(quiet.length, 0);
});

async function boot(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const app = createApp({ GAME_HUB_SECRET: SECRET, DATA_DIR: dir, ...extra });
  await new Promise((r) => app.httpServer.listen(0, r));
  return { app, url: `http://localhost:${app.httpServer.address().port}` };
}
const client = (url, uid) => connect(url, { transports: ['websocket'], forceNew: true, auth: { token: sign({ sub: uid, name: 'P' + uid, exp: now() + 3600 }, SECRET) } });
const emit = (s, ev, p) => new Promise((r) => s.emit(ev, p, r));
const ready = (s) => new Promise((res, rej) => { s.once('hub:ready', res); s.once('connect_error', rej); });

test('game:act accepts odd spellings, refuses garbage with a hint, and logs it', async () => {
  const lines = [];
  const { app, url } = await boot({ LOG_SINK: (l) => lines.push(l) });
  const a = client(url, 'a'), b = client(url, 'b');
  await Promise.all([ready(a), ready(b)]);
  const { code } = await emit(a, 'room:create', { game: 'xo' });
  await emit(b, 'room:join', { code });
  assert.equal((await emit(a, 'room:start', {})).ok, true);
  // a (seat 0) moves with a different spelling
  assert.equal((await emit(a, 'game:act', { action: { type: 'PLACE', index: '4' } })).ok, true);
  // b's turn: garbage object
  const bad = await emit(b, 'game:act', { action: { foo: 1 } });
  assert.equal(bad.ok, false); assert.equal(bad.error, 'bad_action');
  assert.match(bad.hint, /place/); assert.equal(bad.got, '{foo}');
  // top-level action fields (no wrapper) also work
  assert.equal((await emit(b, 'game:act', { type: 'place', cell: 0 })).ok, true);
  const stats = await (await fetch(url + '/stats')).json();
  assert.equal(stats.build, '4.4');
  assert.ok(stats.recent_rejects.some((r) => r.error === 'bad_action' && r.payload.action === 'object{foo}'));
  assert.ok(lines.some((l) => /WARN\s+reject ev=game:act error=bad_action .*action=\{foo\}/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /INFO\s+connect uid=/.test(l)));
  assert.ok(!lines.some((l) => /eyJ|token=/.test(l)), 'no tokens in logs');
  a.close(); b.close(); await app.close();
});

test('ludo roll works with ROLL_DICE and the hub says so with debug logs', async () => {
  const lines = [];
  const { app, url } = await boot({ LOG_SINK: (l) => lines.push(l), LOG_LEVEL: 'debug' });
  const a = client(url, 'a'), b = client(url, 'b');
  await Promise.all([ready(a), ready(b)]);
  const { code } = await emit(a, 'room:create', { game: 'ludo', max: 2 });
  await emit(b, 'room:join', { code });
  await emit(a, 'room:start', {});
  const r = await emit(a, 'game:act', { action: { type: 'ROLL_DICE' } });
  assert.equal(r.ok, true);
  assert.ok(lines.some((l) => /DEBUG\s+act uid=.* ok action=\{type type=ROLL_DICE\}/.test(l)), lines.join('\n'));
  a.close(); b.close(); await app.close();
});
