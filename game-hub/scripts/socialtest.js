// 500 users post notes + stories and keep refreshing their feed (no media bucket needed: text stories).
const { spawn } = require('child_process'); const path = require('path');
const { io: connect } = require('socket.io-client'); const { sign } = require('../src/auth');
const N = Number(process.env.N) || 500, SECRET = 'loadtest-secret-loadtest-secret-1234', PORT = 3112;
const lat = []; let calls = 0, errs = 0, updates = 0;
const ask = (s, ev, p) => new Promise((r) => { const t = Date.now(); s.emit(ev, p, (a) => { lat.push(Date.now() - t); calls++; if (!a || !a.ok) { errs++; (globalThis.E = globalThis.E || {})[a && a.error] = ((globalThis.E || {})[a && a.error] || 0) + 1; } r(a); }); });
(async () => {
  const srv = spawn('node', [path.join(__dirname, '../src/server.js')], { env: { ...process.env, PORT, GAME_HUB_SECRET: SECRET, DATA_DIR: '/tmp/hub-social-data' }, stdio: 'inherit' });
  await new Promise((r) => setTimeout(r, 1000));
  const uids = Array.from({ length: N }, (_, i) => 'u' + i);
  const socks = await Promise.all(uids.map((uid, i) => new Promise((res) => {
    setTimeout(() => { const s = connect(`http://127.0.0.1:${PORT}`, { transports: ['websocket'], forceNew: true, auth: { token: sign({ sub: uid, name: uid, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET) } });
      s.on('feed:update', () => updates++); s.on('connect', () => res(s)); }, (i % 50) * 20 + Math.floor(i / 50) * 40);
  })));
  const pick = (n) => Array.from({ length: n }, () => uids[Math.floor(Math.random() * N)]);
  const t0 = Date.now();
  await Promise.all(socks.map((s) => ask(s, 'feed:subscribe', { uids: pick(60) })));
  await Promise.all(socks.map((s, i) => Promise.all([ask(s, 'note:set', { text: 'hello from ' + i }), ask(s, 'story:post', { type: 'text', text: 'story ' + i, bg: i % 10 })])));
  for (let round = 0; round < 5; round++) {
    await Promise.all(socks.map(async (s) => { const f = await ask(s, 'feed:get', { uids: pick(100) });
      for (const a of (f.authors || []).slice(0, 3)) { await ask(s, 'story:view', { uid: a.uid, id: a.items[0].id }); await ask(s, 'story:react', { uid: a.uid, id: a.items[0].id, e: '❤️' }); } }));
  }
  await new Promise((r) => setTimeout(r, 500));
  const st = await (await fetch(`http://127.0.0.1:${PORT}/stats`)).json();
  const p = (q) => lat.slice().sort((a, b) => a - b)[Math.floor(lat.length * q)];
  console.log(JSON.stringify({ users: N, seconds: (Date.now() - t0) / 1000, calls, errors: errs, live_updates_received: updates, ms: { p50: p(0.5), p95: p(0.95), p99: p(0.99), max: Math.max(...lat) }, errors_by_type: globalThis.E, server: { stories: st.stories, notes: st.notes, rss_mb: st.rss_mb } }, null, 1));
  socks.forEach((s) => s.close()); srv.kill('SIGTERM'); setTimeout(() => process.exit(0), 300);
})();
