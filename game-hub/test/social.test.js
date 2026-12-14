const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { io: connect } = require('socket.io-client');
const { sign } = require('../src/auth');
const { createApp } = require('../src/server');
const { presign } = require('../src/s3');
const SECRET = 'test-secret-test-secret-test-secret';
const now = () => Math.floor(Date.now() / 1000);

test('s3: SigV4 presign matches the official AWS example signature', () => {
  const url = presign({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', region: 'us-east-1', ak: 'AKIAIOSFODNN7EXAMPLE',
    sk: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', now: new Date('2013-05-24T00:00:00Z'), expires: 86400 });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

function fakeMedia() {
  const files = new Map(), deleted = [];
  return { files, deleted, putUrl: (k, ct) => `https://put.example/${k}?ct=${ct}`, publicUrl: (k) => `https://cdn.example/${k}`,
    head: async (k) => files.get(k) || null, del: async (k) => { deleted.push(k); files.delete(k); } };
}
async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const app = createApp({ GAME_HUB_SECRET: SECRET, DATA_DIR: dir });
  app.social.media = fakeMedia();
  await new Promise((r) => app.httpServer.listen(0, r));
  return { app, dir, url: `http://localhost:${app.httpServer.address().port}` };
}
const client = (url, uid, claims = {}) => connect(url, { transports: ['websocket'], forceNew: true, auth: { token: sign({ sub: uid, name: 'P' + uid, avatar: 'a.png', exp: now() + 3600, ...claims }, SECRET) } });
const emit = (s, ev, p) => new Promise((r) => s.emit(ev, p, r));
const ready = (s) => new Promise((res, rej) => { s.once('hub:ready', res); s.once('connect_error', rej); });

test('notes: set, feed, clear, expire after 24h, blocked users cannot see', async () => {
  const { app, url } = await boot();
  const a = client(url, 'a'), b = client(url, 'b'), c = client(url, 'c', { blk: ['a'] });
  await Promise.all([ready(a), ready(b), ready(c)]);
  assert.equal((await emit(a, 'note:set', { text: '   ' })).error, 'bad_text');
  const n = await emit(a, 'note:set', { text: 'Learning Hindi 🇮🇳 '.repeat(10), emoji: '🔥' });
  assert.equal(Array.from(n.note.text).length, 60);
  assert.equal((await emit(b, 'feed:get', { uids: ['a', 'zzz'] })).notes[0].uid, 'a');
  assert.equal((await emit(c, 'feed:get', { uids: ['a'] })).notes.length, 0); // blocked
  const real = app.social.now; app.social.now = () => Date.now() + 25 * 3600 * 1000;
  assert.equal((await emit(b, 'feed:get', { uids: ['a'] })).notes.length, 0); // expired
  app.social.sweep(); assert.equal(app.social.stats().notes, 0); app.social.now = real;
  [a, b, c].forEach((s) => s.close()); await app.close();
});

test('text story + image story flow, views, reactions, delete, expiry removes media', async () => {
  const { app, url } = await boot(); const m = app.social.media;
  const a = client(url, 'a'), b = client(url, 'b'), c = client(url, 'c', { blk: ['a'] });
  await Promise.all([ready(a), ready(b), ready(c)]);
  assert.equal((await emit(a, 'story:post', { type: 'text', text: 'hello', bg: 3 })).ok, true);
  assert.equal((await emit(a, 'story:upload_url', { type: 'image', mime: 'video/mp4', size: 10 })).error, 'bad_type');
  assert.equal((await emit(a, 'story:upload_url', { type: 'image', mime: 'image/heic', size: 10 })).error, 'unsupported_format');
  const alias = await emit(a, 'story:upload_url', { type: 'photo', mime: 'image/jpg', size: 1000 }); // friendly names are accepted
  assert.ok(alias.ok); assert.equal(alias.mime, 'image/jpeg'); assert.equal(alias.headers['Content-Type'], 'image/jpeg');
  assert.ok((await emit(a, 'story:upload_url', { mime: 'video/mp4', size: 5000 })).ok); // type omitted: the mime decides
  assert.equal((await emit(a, 'story:upload_url', { type: 'image', mime: 'image/jpeg', size: 99 * 1048576 })).error, 'too_large');
  assert.equal((await emit(a, 'story:post', { id: 'nope' })).error, 'no_upload');
  const up = await emit(a, 'story:upload_url', { type: 'image', mime: 'image/jpeg', size: 5000 });
  assert.ok(up.ok && up.putUrl.startsWith('https://put.example/stories/a/'));
  assert.equal((await emit(a, 'story:post', { id: up.id })).error, 'upload_missing');
  const key = `stories/a/${up.id}.jpg`; m.files.set(key, { size: 5000, type: 'image/jpeg' });
  const posted = await emit(a, 'story:post', { id: up.id, caption: 'hi' });
  assert.equal(posted.story.url, `https://cdn.example/${key}`);
  const feedB = await emit(b, 'feed:get', { uids: ['a'] });
  assert.equal(feedB.authors[0].items.length, 2); assert.equal(feedB.authors[0].allSeen, false);
  assert.equal((await emit(c, 'feed:get', { uids: ['a'] })).authors.length, 0);
  assert.equal((await emit(c, 'story:view', { uid: 'a', id: up.id })).error, 'not_found');
  assert.ok((await emit(b, 'story:view', { uid: 'a', id: up.id })).ok);
  assert.equal((await emit(b, 'feed:get', { uids: ['a'] })).authors[0].items.find((i) => i.id === up.id).seen, true);
  const got = new Promise((r) => a.once('story:reacted', r));
  assert.ok((await emit(b, 'story:react', { uid: 'a', id: up.id, e: '🔥' })).ok);
  assert.equal((await got).name, 'Pb');
  assert.equal((await emit(b, 'story:react', { uid: 'a', id: up.id, e: '💩' })).error, 'bad_emote');
  const v = await emit(a, 'story:viewers', { id: up.id }); assert.equal(v.viewers[0].uid, 'b'); assert.equal(v.viewers[0].reaction, '🔥');
  assert.equal((await emit(b, 'story:viewers', { id: up.id })).error, 'not_found'); // only the owner
  app.social.now = () => Date.now() + 25 * 3600 * 1000; app.social.sweep();
  assert.ok(m.deleted.includes(key)); assert.equal(app.social.stats().stories, 0);
  [a, b, c].forEach((s) => s.close()); await app.close();
});

test('feed:subscribe pushes live updates; story/notes survive a restart', async () => {
  const one = await boot();
  const a = client(one.url, 'a'), b = client(one.url, 'b'); await Promise.all([ready(a), ready(b)]);
  assert.equal((await emit(b, 'feed:subscribe', { uids: ['a', 'b'] })).count, 1);
  const upd = new Promise((r) => b.once('feed:update', r));
  await emit(a, 'note:set', { text: 'live!' }); assert.equal((await upd).kind, 'note');
  await emit(a, 'story:post', { type: 'text', text: 'persist me' });
  await one.app.close(); a.close(); b.close();
  const two = createApp({ GAME_HUB_SECRET: SECRET, DATA_DIR: one.dir }); await new Promise((r) => two.httpServer.listen(0, r));
  const b2 = client(`http://localhost:${two.httpServer.address().port}`, 'b'); await ready(b2);
  const f = await emit(b2, 'feed:get', { uids: ['a'] });
  assert.equal(f.notes[0].text, 'live!'); assert.equal(f.authors[0].items[0].text, 'persist me');
  b2.close(); await two.close();
});

test('note:set tolerates field names; rejected calls are visible in hub stats (shape only, never free text)', async () => {
  const { app, url } = await boot();
  const a = client(url, 'a'); await ready(a);
  assert.ok((await emit(a, 'note:set', { note: 'hello via note' })).ok);
  assert.equal((await emit(a, 'note:set', { wrong: 'secret text' })).error, 'bad_text');
  assert.equal((await emit(a, 'story:upload_url', { type: 'photo', mime: 'image/heic', size: 10 })).error, 'unsupported_format');
  const r = app.hub.stats().recent_rejects;
  assert.equal(r.length, 2); assert.equal(r[0].payload.wrong, 'string(11)'); assert.equal(r[1].payload.mime, 'image/heic');
  assert.ok(!JSON.stringify(r).includes('secret text'));
  a.close(); await app.close();
});

test('/selftest/media explains bucket problems; story:put_report shows phone upload failures in /stats', async () => {
  const http = require('http');
  const files = new Map(); let mode = 'ok';
  const bucket = http.createServer((req, res) => {
    const key = req.url.split('?')[0].replace(/^\/(put|pub)\//, '');
    if (mode === 'denied' && req.method === 'PUT') { res.writeHead(403); return res.end('<Error><Code>AccessDenied</Code></Error>'); }
    if (req.method === 'PUT') { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { files.set(key, b); res.end(); }); return; }
    if (req.method === 'GET') { if (!files.has(key)) { res.writeHead(404); return res.end(); } return res.end(files.get(key)); }
    res.end();
  });
  await new Promise((r) => bucket.listen(0, r)); const bp = bucket.address().port;
  const { app, url } = await boot();
  app.social.media = { host: 'acct12345678.r2.cloudflarestorage.com', bucket: 'b', region: 'auto', publicBase: `http://127.0.0.1:${bp}/pub`,
    putUrl: (k) => `http://127.0.0.1:${bp}/put/${k}`, publicUrl: (k) => `http://127.0.0.1:${bp}/pub/${k}`,
    head: async (k) => (files.has(k) ? { size: files.get(k).length, type: 'text/plain' } : null), del: async (k) => { files.delete(k); } };
  let r = await (await fetch(`${url}/selftest/media`)).json();
  assert.equal(r.ok, true, JSON.stringify(r)); assert.deepEqual(r.steps.map((s) => s.name), ['config', 'put_presigned', 'head_signed', 'get_public', 'delete']);
  app.social.media.host = 'x'; // not needed, only to show config is masked/simple
  r = await (await fetch(`${url}/selftest/media`)).json(); assert.match(r.error, /wait/); // rate limited
  const a = client(url, 'a'); await ready(a);
  await emit(a, 'story:put_report', { id: 'abc', status: 403, mime: 'image/jpeg', size: 1234, body: '<Error><Code>SignatureDoesNotMatch</Code></Error> https://x?X-Amz-Signature=deadbeef&a=1' });
  const st = await (await fetch(`${url}/`)).json();
  assert.equal(st.put_reports[0].status, 403); assert.match(st.put_reports[0].body, /SignatureDoesNotMatch/); assert.ok(!JSON.stringify(st).includes('deadbeef'));
  a.close(); bucket.close(); await app.close();
});
