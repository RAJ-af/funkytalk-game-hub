// Load test: starts a real hub process, connects N bot players that quick-match and play
// XO / Ludo / Snakes non-stop, then prints latency, throughput and server CPU/RAM.
//   N=500 DURATION=60 node scripts/loadtest.js
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const { io: connect } = require('socket.io-client');
const { sign } = require('../src/auth');

const N = Number(process.env.N) || 500, DURATION = Number(process.env.DURATION) || 60, PORT = 3111, SECRET = 'loadtest-secret-loadtest-secret-1234';
const reports = { matches: 0, batches: 0 };
const mock = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { try { reports.matches += JSON.parse(b).matches.length; reports.batches++; } catch {} res.end('{}'); }); });

const lat = []; let acts = 0, errors = 0, connected = 0, connectFail = 0, games = { xo: 0, ludo: 0, snakes: 0, carrom: 0 }, running = true;
const pct = (a, p) => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0);

function bot(i) {
  const game = i % 10 < 2 ? 'xo' : i % 10 < 5 ? 'ludo' : i % 10 < 7 ? 'snakes' : 'carrom';
  const uid = 'bot-' + i;
  const s = connect(`http://127.0.0.1:${PORT}`, { transports: ['websocket'], forceNew: true, reconnection: false,
    auth: { token: sign({ sub: uid, name: 'Bot' + i, lvl: 1 + (i % 20), exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET) } });
  let seat = -1, last = null;
  const queue = () => running && s.emit('quick:join', { game }, () => {});
  s.on('connect', () => { connected++; queue(); });
  s.on('connect_error', () => connectFail++);
  s.on('room:update', (r) => { const me = r.players.find((p) => p.uid === uid); if (me) seat = me.seat; });
  s.on('game:state', (m) => {
    if (m.turnSeat !== seat || !running) return;
    const st = m.state; let action;
    if (game === 'xo') { const free = st.board.map((v, k) => (v === null ? k : -1)).filter((k) => k >= 0); action = { type: 'place', cell: free[Math.floor(Math.random() * free.length)] }; }
    else if (game === 'snakes') action = { type: 'roll' };
    else if (game === 'carrom') action = { type: 'shoot', x: 260 + Math.random() * 480, angle: (Math.random() - 0.5) * 2, power: 0.3 + Math.random() * 0.7 };
    else action = st.phase === 'roll' ? { type: 'roll' } : { type: 'move', token: st.legal[Math.floor(Math.random() * st.legal.length)] };
    setTimeout(() => { if (!running) return; const t = Date.now(); s.emit('game:act', { action }, (a) => { acts++; lat.push(Date.now() - t); if (!a.ok) errors++; }); }, game === 'carrom' ? 2500 + Math.random() * 1500 : 30 + Math.random() * 90); // carrom: a human aims and watches the animation
  });
  s.on('game:over', () => { games[game]++; setTimeout(() => s.emit('room:leave', {}, () => queue()), 200 + Math.random() * 500); });
  return s;
}

(async () => {
  await new Promise((r) => mock.listen(0, r));
  const env = { ...process.env, PORT, GAME_HUB_SECRET: SECRET, REPORT_URL: `http://127.0.0.1:${mock.address().port}`, DATA_DIR: '/tmp/hub-load-data', MAX_ROOMS: 400 };
  const srv = spawn('node', [path.join(__dirname, '../src/server.js')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  await new Promise((r) => setTimeout(r, 1000));
  const socks = []; const t0 = Date.now();
  for (let i = 0; i < N; i += 50) { for (let j = i; j < Math.min(N, i + 50); j++) socks.push(bot(j)); await new Promise((r) => setTimeout(r, 100)); }
  let maxCpu = 0, maxRss = 0, peak = {};
  const poll = setInterval(async () => {
    try { const s = await (await fetch(`http://127.0.0.1:${PORT}/stats`)).json(); maxCpu = Math.max(maxCpu, s.cpu_pct); maxRss = Math.max(maxRss, s.rss_mb); if ((s.playing || 0) >= (peak.playing || 0)) peak = s; } catch {}
  }, 2000);
  await new Promise((r) => setTimeout(r, DURATION * 1000));
  running = false; clearInterval(poll);
  const fin = await (await fetch(`http://127.0.0.1:${PORT}/stats`)).json();
  await new Promise((r) => setTimeout(r, 6000)); // let the reporter flush
  const fin2 = await (await fetch(`http://127.0.0.1:${PORT}/stats`)).json();
  const secs = (Date.now() - t0) / 1000;
  console.log(JSON.stringify({ players: N, connected, connectFail, seconds: Math.round(secs), actions: acts, actions_per_sec: Math.round(acts / secs), action_errors: errors,
    ack_ms: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), p99: pct(lat, 0.99), max: Math.max(0, ...lat) },
    games_finished: games, peak_server: peak, server_max_cpu_pct: maxCpu, server_max_rss_mb: maxRss, server_after: fin, reports_received: reports, reports_pending_after: fin2.reports_pending }, null, 1));
  socks.forEach((s) => s.close()); srv.kill('SIGTERM'); mock.close(); setTimeout(() => process.exit(0), 500);
})();
