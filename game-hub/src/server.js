const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { verify, toUser } = require('./auth');
const games = require('./games');
const { Hub } = require('./rooms');
const { Reporter } = require('./reporter');
const { Store } = require('./store');
const { Social } = require('./social');
const { fromEnv } = require('./s3');
const { mediaSelfTest } = require('./selftest');

function createApp(env = process.env) {
  const SECRET = env.GAME_HUB_SECRET;
  if (!SECRET || SECRET.length < 24) throw new Error('GAME_HUB_SECRET missing or too short (min 24 chars)');
  const MAX_CONN = Number(env.MAX_CONN) || 1500;
  const log = (m) => console.log(new Date().toISOString(), m);
  const started = Date.now();
  let lastCpu = process.cpuUsage(), lastAt = Date.now(), cpuPct = 0;
  setInterval(() => { const c = process.cpuUsage(lastCpu), t = Date.now(); cpuPct = Math.round(((c.user + c.system) / 1000 / (t - lastAt)) * 100); lastCpu = process.cpuUsage(); lastAt = t; }, 5000).unref();

  let lastSelfTest = 0;
  const httpServer = http.createServer(async (req, res) => {
    const route = String(req.url || '').split('?')[0];
    if (route === '/selftest/media') {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (Date.now() - lastSelfTest < 15000) return res.end(JSON.stringify({ ok: false, error: 'wait 15 seconds between self-tests' }));
      lastSelfTest = Date.now();
      return res.end(JSON.stringify(await mediaSelfTest(social.media), null, 2));
    }
    if (route === '/' || route === '/health' || route === '/stats') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, uptime_s: Math.round((Date.now() - started) / 1000), ...hub.stats(), ...social.stats(), media: !!social.media, rss_mb: Math.round(process.memoryUsage().rss / 1048576), cpu_pct: cpuPct, reports_pending: reporter.queue.length, reports_sent: reporter.sent }));
    }
    res.writeHead(404); res.end();
  });
  const io = new Server(httpServer, { transports: ['websocket'], serveClient: false, pingInterval: 20000, pingTimeout: 25000, connectTimeout: 10000, maxHttpBufferSize: 2048, perMessageDeflate: false });
  const reporter = new Reporter({ url: env.REPORT_URL, secret: SECRET, log });
  const store = new Store(env.DATA_DIR || path.join(process.cwd(), 'data'));
  const social = new Social({ io, media: fromEnv(env), log });
  const hub = new Hub({ io, games, reporter, social, secret: SECRET, maxRooms: Number(env.MAX_ROOMS) || 400, log });

  const saved = store.load();
  if (saved) { social.restore(saved.social); hub.restore(saved.rooms); if (Array.isArray(saved.reports)) reporter.queue.push(...saved.reports); log(`restored ${saved.rooms ? saved.rooms.length : 0} rooms`); }
  let lastVersion = -1, lastQueue = -1;
  const snapTimer = setInterval(() => {
    if (hub.version + social.version !== lastVersion || reporter.queue.length !== lastQueue) {
      lastVersion = hub.version + social.version; lastQueue = reporter.queue.length;
      try { store.save({ rooms: hub.toJSON(), reports: reporter.queue, social: social.toJSON() }); } catch (e) { log('snapshot_failed ' + e.message); }
    }
  }, 5000); snapTimer.unref();

  io.use((sock, next) => {
    if (io.engine.clientsCount > MAX_CONN) return next(new Error('server_full'));
    try { sock.data.user = toUser(verify(sock.handshake.auth && sock.handshake.auth.token, SECRET)); next(); }
    catch (e) { hub.authFail.count++; hub.authFail.last = e.message; if (hub.authFail.count <= 20) log('auth_fail reason=' + e.message); next(new Error('unauthorized:' + e.message)); }
  });
  io.on('connection', (sock) => hub.attach(sock));

  async function close() {
    hub.shutdown(); social.shutdown();
    try { store.save({ rooms: hub.toJSON(), reports: reporter.queue, social: social.toJSON() }); } catch {}
    await reporter.flush();
    clearInterval(snapTimer); io.close(); httpServer.close();
  }
  return { httpServer, io, hub, social, reporter, store, close, log };
}
module.exports = { createApp };

if (require.main === module) {
  const app = createApp();
  const port = Number(process.env.PORT) || 3000;
  app.httpServer.listen(port, '0.0.0.0', () => app.log(`game-hub listening on :${port}`));
  const stop = async () => { app.log('shutting down'); await app.close(); setTimeout(() => process.exit(0), 1500); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
