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
const { makeLogger } = require('./logger');
const { RoomSongs } = require('./songs');
const crypto = require('crypto');

function createApp(env = process.env) {
  const SECRET = env.GAME_HUB_SECRET;
  if (!SECRET || SECRET.length < 24) throw new Error('GAME_HUB_SECRET missing or too short (min 24 chars)');
  const MAX_CONN = Number(env.MAX_CONN) || 1500;
  const logger = makeLogger(env.LOG_SINK || console.log, env.LOG_LEVEL || 'info');
  const log = (m) => logger.info(m);
  const started = Date.now();
  let lastCpu = process.cpuUsage(), lastAt = Date.now(), cpuPct = 0;
  setInterval(() => { const c = process.cpuUsage(lastCpu), t = Date.now(); cpuPct = Math.round(((c.user + c.system) / 1000 / (t - lastAt)) * 100); lastCpu = process.cpuUsage(); lastAt = t; }, 5000).unref();

  let lastSelfTest = 0;
  const jsonOut = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  // One authenticated hand-off from the Supabase Edge Function `room-song` (play_now | enqueue | stop | clear).
  function internalRoomSong(req, res) {
    if (req.method !== 'POST') return jsonOut(res, 405, { ok: false, error: 'method_not_allowed' });
    const given = String(req.headers['x-hub-secret'] || '');
    if (!given) return jsonOut(res, 401, { ok: false, error: 'unauthorized' });
    if (!safeEq(given, SECRET)) { logger.limited('warn', 'internal_403', 'internal/room-song: wrong secret', 5); return jsonOut(res, 403, { ok: false, error: 'forbidden' }); }
    let raw = '', big = false;
    req.on('data', (c) => { raw += c; if (raw.length > 4096) { big = true; req.destroy(); } });
    req.on('end', () => {
      if (big) return;
      let b; try { b = JSON.parse(raw); } catch { return jsonOut(res, 400, { ok: false, error: 'bad_json' }); }
      const room = String((b && b.room_id) || ''), action = String((b && b.action) || '');
      if (action === 'clear') return jsonOut(res, 200, { ok: true, cleared: songs.clear(room, 'room_ended') });
      if (!['play_now', 'enqueue', 'stop'].includes(action)) return jsonOut(res, 400, { ok: false, error: 'bad_action' });
      const r = songs.apply(room, action, { track: { song_url: b.song_url, title: b.title, duration_ms: b.duration_ms } }, b.started_by);
      logger.info(`internal/room-song action=${action} room=${room.slice(0, 8)} ok=${r.ok}${r.error ? ' error=' + r.error : ''}`);
      jsonOut(res, r.ok ? 200 : 400, r);
    });
  }

  const httpServer = http.createServer(async (req, res) => {
    const route = String(req.url || '').split('?')[0];
    if (route === '/selftest/media') {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (Date.now() - lastSelfTest < 15000) return res.end(JSON.stringify({ ok: false, error: 'wait 15 seconds between self-tests' }));
      lastSelfTest = Date.now();
      return res.end(JSON.stringify(await mediaSelfTest(social.media), null, 2));
    }
    if (route === '/internal/room-song') return internalRoomSong(req, res);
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
  const songs = new RoomSongs({ io, prefix: env.SONG_URL_PREFIX || '', hostGraceMs: Number(env.SONG_HOST_GRACE_MS) || 20000, log });
  const hub = new Hub({ io, games, reporter, social, songs, secret: SECRET, maxRooms: Number(env.MAX_ROOMS) || 400, log, logger });

  const saved = store.load();
  if (saved) { social.restore(saved.social); hub.restore(saved.rooms); if (Array.isArray(saved.reports)) reporter.queue.push(...saved.reports); if (saved.songs) songs.restore(saved.songs); log(`restored ${saved.rooms ? saved.rooms.length : 0} rooms`); }
  let lastVersion = -1, lastQueue = -1;
  const snapTimer = setInterval(() => {
    if (hub.version + social.version + songs.version !== lastVersion || reporter.queue.length !== lastQueue) {
      lastVersion = hub.version + social.version + songs.version; lastQueue = reporter.queue.length;
      try { store.save({ rooms: hub.toJSON(), reports: reporter.queue, social: social.toJSON(), songs: songs.toJSON() }); } catch (e) { log('snapshot_failed ' + e.message); }
    }
  }, 5000); snapTimer.unref();

  io.use((sock, next) => {
    if (io.engine.clientsCount > MAX_CONN) { logger.limited('warn', 'server_full', 'server_full: connection refused'); return next(new Error('server_full')); }
    try { sock.data.user = toUser(verify(sock.handshake.auth && sock.handshake.auth.token, SECRET)); next(); }
    catch (e) { hub.authFail.count++; hub.authFail.last = e.message; logger.limited('warn', 'auth_fail', 'auth_fail reason=' + e.message, 10); next(new Error('unauthorized:' + e.message)); }
  });
  io.on('connection', (sock) => hub.attach(sock));

  // Heartbeat line in the console: every minute while someone is online or a room exists, else every 10 minutes.
  let hbTick = 0;
  const hbTimer = setInterval(() => {
    hbTick++; const s = hub.stats();
    if (s.online === 0 && s.rooms === 0 && hbTick % 10 !== 0) return;
    logger.info(`hb online=${s.online} rooms=${s.rooms} playing=${s.playing} queued=${s.queued} rss=${Math.round(process.memoryUsage().rss / 1048576)}MB cpu=${cpuPct}% acts=${s.acts} rejects=${s.recent_rejects.length} slow=${s.slow_calls} auth_fail=${s.auth_fail.count}`);
  }, 60000); hbTimer.unref();

  async function close() {
    hub.shutdown(); social.shutdown(); songs.shutdown();
    try { store.save({ rooms: hub.toJSON(), reports: reporter.queue, social: social.toJSON(), songs: songs.toJSON() }); } catch {}
    await reporter.flush();
    clearInterval(snapTimer); clearInterval(hbTimer); io.close(); httpServer.close();
  }
  return { httpServer, io, hub, social, songs, reporter, store, close, log, logger };
}
module.exports = { createApp };

if (require.main === module) {
  const app = createApp();
  const port = Number(process.env.PORT) || 3000;
  app.httpServer.listen(port, '0.0.0.0', () => app.log(`game-hub listening on :${port} (log_level=${app.logger.level}; set LOG_LEVEL=debug to see every game action)`));
  process.on('uncaughtException', (e) => { app.logger.error('uncaught ' + (e && e.stack)); setTimeout(() => process.exit(1), 200); });
  process.on('unhandledRejection', (e) => app.logger.error('unhandled_rejection ' + ((e && e.stack) || e)));
  const stop = async () => { app.log('shutting down'); await app.close(); setTimeout(() => process.exit(0), 1500); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
