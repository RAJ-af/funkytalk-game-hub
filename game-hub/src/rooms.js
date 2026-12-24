// Rooms, quick-match, reconnect, turn timers. All game state lives in RAM.
const crypto = require('crypto');
const { verify, ROOM_AUD } = require('./auth');
const { decide } = require('./bots');
const { normalizeAction, describeAction, HINTS } = require('./actions');
const { makeLogger } = require('./logger');
const BUILD = '4.4'; // 4.3 = tolerant game:act, readable console logs, deeper /stats rejects
const SLOW_MS = 250;
const short = (s) => String(s).slice(0, 8);
const VERSION = 4; // 1 = games, 2 = + stories/notes/carrom, 3 = + voice-room link, spectators, hub:hello, 4 = + practice bots
const FEATURES = ['games', 'carrom', 'rooms', 'vroom', 'spectate', 'stories', 'notes', 'bots', 'songs'];
const GRACE_PLAY_MS = 60000, GRACE_LOBBY_MS = 15000, QUICK_WAIT_MS = 8000;
const EMOTES = new Set(['👏', '😂', '🔥', '😮', '😭', '👍', '❤️', 'GG']);
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
const T = (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; }; // unref: timers never keep the process alive
const compat = (a, b) => !a.blk.has(b.uid) && !b.blk.has(a.uid);

class Hub {
  constructor({ io, games, reporter, social = null, secret = '', maxRooms = 400, now = () => Date.now(), log = () => {}, logger = null, songs = null }) {
    Object.assign(this, { io, games, reporter, social, secret, maxRooms, now, log, songs });
    this.lg = logger || makeLogger(() => {}, 'error'); this.slow = 0; this.actCount = 0;
    if (social) social.hub = this;
    this.rooms = new Map(); this.byUid = new Map(); this.socks = new Map();
    this.grace = new Map(); this.queues = new Map(); this.quickTimers = new Map();
    this.version = 0; this.spec = new Map(); this.lastEmote = new Map();
    this.connTotal = 0; this.authFail = { count: 0, last: null }; this.unsupported = { count: 0, last: null }; this.rejects = [];
    for (const g of Object.keys(games)) this.queues.set(g, []);
    this.sweeper = setInterval(() => this.sweep(), 30000); this.sweeper.unref();
  }

  // ---------- helpers ----------
  pub(p) { return { uid: p.uid, name: p.name, avatar: p.avatar, lvl: p.lvl, cc: p.cc, seat: p.seat, online: p.bot ? true : p.sid !== null, left: !!p.left, bot: !!p.bot }; }
  snap(r) { return { code: r.code, game: r.game, status: r.status, hostUid: r.hostUid, max: r.max, round: r.round, link: r.link || null, spectators: r.specs.size, players: r.players.map((p) => this.pub(p)) }; }
  linkRoom(link) { for (const r of this.rooms.values()) if (r.link === link) return r; return null; }
  linkInfo(r) {
    const h = r.players.find((p) => p.uid === r.hostUid);
    return { link: r.link, code: r.code, game: r.game, status: r.status, hostUid: r.hostUid, hostName: h ? h.name : null, max: r.max, spectators: r.specs.size,
      players: r.players.filter((p) => !p.left).map((p) => ({ uid: p.uid, name: p.name, avatar: p.avatar, seat: p.seat, bot: !!p.bot })) };
  }
  emitLink(r) { if (r.link) this.io.to('v:' + r.link).emit('vroom:game', this.linkInfo(r)); }
  emitRoom(r) { r.touched = this.now(); this.version++; this.io.to(r.code).emit('room:update', this.snap(r)); this.emitLink(r); }
  emitState(r, target) {
    const g = this.games[r.game];
    (target || this.io.to(r.code)).emit('game:state', { code: r.code, state: g.view(r.state), deadline: r.deadline || null, serverNow: this.now(), turnSeat: g.turnSeat(r.state) });
  }
  roomOf(uid) { const c = this.byUid.get(uid); return c ? this.rooms.get(c) : null; }
  sockOf(uid) { return this.socks.get(uid); }

  // ---------- connection ----------
  attach(sock) {
    const u = sock.data.user;
    const old = this.socks.get(u.uid);
    this.socks.set(u.uid, sock);
    if (old && old !== sock) { old.emit('hub:kicked'); old.disconnect(true); }
    sock.data.bucket = { t: 30, at: this.now() }; sock.data.vrooms = new Map(); sock.data.vstaff = new Set();
    const room = this.roomOf(u.uid);
    this.connTotal++;
    this.lg.info(`connect uid=${short(u.uid)} online=${this.socks.size} resumed=${room ? room.code : '-'}`);
    sock.emit('hub:ready', { serverNow: this.now(), games: Object.keys(this.games), resumed: room ? room.code : null, version: VERSION, features: FEATURES });
    if (room) this.rebind(room, sock);

    const known = new Set();
    const on = (ev, fn) => known.add(ev) && sock.on(ev, (payload, ack) => {
      if (typeof ack !== 'function') ack = () => {};
      const t0 = Date.now();
      if (!this.allow(sock)) { this.lg.limited('warn', 'rate_limited', `rate_limited ev=${ev} uid=${short(u.uid)}`); return ack({ ok: false, error: 'rate_limited' }); }
      const fail = (e) => { this.lg.error('handler_error ev=' + ev + ' uid=' + short(u.uid) + ' ' + (e && e.stack)); ack({ ok: false, error: 'server_error' }); };
      try { Promise.resolve(fn(payload && typeof payload === 'object' ? payload : {})).then((res) => { this.noteReject(ev, payload, res); this.noteCall(sock, ev, payload, res, Date.now() - t0); ack(res); }, fail); } catch (e) { fail(e); }
    });
    on('hub:hello', () => ({ ok: true, version: VERSION, features: FEATURES, games: Object.keys(this.games), serverNow: this.now(), resumed: (this.roomOf(u.uid) || {}).code || null }));
    on('room:create', (p) => this.create(sock, p));
    on('room:join', (p) => this.join(sock, p));
    on('room:leave', () => this.leave(sock));
    on('room:start', () => this.start(sock));
    on('game:act', (p) => this.act(sock, p));
    on('room:emote', (p) => this.emote(sock, p));
    on('vroom:watch', (p) => this.watch(sock, p));
    on('vroom:unwatch', (p) => this.unwatch(sock, p));
    if (this.songs) {
      on('song:control', (p) => this.songs.control(sock, p));
      on('song:ended', (p) => this.songs.reportEnded(sock, p));
      on('song:sync', (p) => this.songs.sync(sock, p));
    }
    on('room:spectate', (p) => this.spectate(sock, p));
    on('room:unspectate', () => this.unspectate(sock));
    on('room:close', () => this.close(sock));
    on('room:add_bot', () => this.addBot(sock));
    on('room:remove_bot', () => this.removeBot(sock));
    on('quick:join', (p) => this.quick(sock, p));
    on('quick:cancel', () => this.cancelQuick(sock));
    if (this.social) this.social.register(sock, on);
    sock.onAny((ev, ...args) => { // never leave a client waiting for an ack on an event this hub version does not know
      if (known.has(ev)) return;
      this.unsupported.count++; this.unsupported.last = String(ev).slice(0, 40);
      const ack = args[args.length - 1];
      if (typeof ack === 'function') ack({ ok: false, error: 'unsupported' });
    });
    sock.on('disconnect', (reason) => { this.lg.info(`disconnect uid=${short(u.uid)} reason=${reason}`); this.onDisconnect(sock); });
  }
  // One readable console line for rejected, slow and room calls (shown in the Altare Logs panel).
  noteCall(sock, ev, payload, res, ms) {
    const uid = short(sock.data.user.uid);
    if (ms > SLOW_MS) { this.slow++; this.lg.limited('warn', 'slow', `slow_call ev=${ev} ms=${ms} uid=${uid}`); }
    if (ev === 'game:act') this.actCount++;
    if (res && res.ok === false) {
      const extra = ev === 'game:act' ? ` action=${describeAction(payload && payload.action !== undefined ? payload.action : payload)}` : '';
      this.lg.limited('warn', 'reject:' + res.error, `reject ev=${ev} error=${res.error} uid=${uid}${extra}`, 10);
    } else if (ev === 'game:act') {
      this.lg.debug(`act uid=${uid} ok action=${describeAction(payload && payload.action)} ms=${ms}`);
    } else if (['room:create', 'room:join', 'room:start', 'room:leave', 'room:close', 'quick:join'].includes(ev)) {
      this.lg.info(`${ev} uid=${uid} ok${res && res.code ? ' room=' + res.code : ''}`);
    }
  }
  // Keeps the last rejected calls (event, error, SHAPE of the payload) so /stats shows what a client really sent.
  // Only short enum-like fields are shown as values; free text is reduced to its length.
  noteReject(ev, payload, res) {
    if (!res || res.ok !== false || ['rate_limited', 'not_found', 'not_your_turn', 'room_not_found'].includes(res.error)) return;
    const shape = {};
    if (payload && typeof payload === 'object') for (const [k, v] of Object.entries(payload).slice(0, 8)) {
      shape[k] = k === 'action' && v && typeof v === 'object' && !Array.isArray(v) ? `object${describeAction(v)}` : ['type', 'mime', 'game', 'kind', 'e', 'max', 'link'].includes(k) && typeof v === 'string' ? v.slice(0, 30) : Array.isArray(v) ? `array(${v.length})` : typeof v === 'string' ? `string(${v.length})` : typeof v;
    }
    this.rejects.push({ at: new Date(this.now()).toISOString(), ev, error: res.error, payload: shape });
    if (this.rejects.length > 15) this.rejects.shift();
  }
  allow(sock) {
    const b = sock.data.bucket, t = this.now();
    b.t = Math.min(30, b.t + ((t - b.at) / 1000) * 15); b.at = t;
    if (b.t < 1) return false; b.t -= 1; return true;
  }
  onDisconnect(sock) {
    const u = sock.data.user;
    if (this.songs) for (const room of sock.data.vrooms.keys()) this.songs.leave(sock, room);
    if (this.socks.get(u.uid) !== sock) return; // replaced by a newer login
    this.socks.delete(u.uid);
    this.dropFromQueues(u.uid);
    const sc = this.spec.get(u.uid);
    if (sc) { const sr = this.rooms.get(sc); this.spec.delete(u.uid); if (sr) { sr.specs.delete(u.uid); this.emitRoom(sr); } }
    const r = this.roomOf(u.uid);
    if (!r) return;
    const p = r.players.find((x) => x.uid === u.uid);
    if (!p) return;
    p.sid = null; this.emitRoom(r);
    clearTimeout(this.grace.get(u.uid));
    this.grace.set(u.uid, T(() => this.removePlayer(r, u.uid, 'disconnect'), r.status === 'playing' ? GRACE_PLAY_MS : GRACE_LOBBY_MS));
  }
  rebind(r, sock) {
    const p = r.players.find((x) => x.uid === sock.data.user.uid);
    if (!p) return;
    p.sid = sock.id; clearTimeout(this.grace.get(p.uid)); this.grace.delete(p.uid);
    sock.join(r.code); this.emitRoom(r);
    if (r.status !== 'lobby' && r.state) this.emitState(r, sock);
  }

  // ---------- rooms ----------
  addPlayer(r, sock) {
    const u = sock.data.user;
    r.players.push({ uid: u.uid, name: u.name, avatar: u.avatar, lvl: u.lvl, cc: u.cc, seat: r.players.length, sid: sock.id, timeouts: 0, left: false, blk: u.blk });
    this.byUid.set(u.uid, r.code); sock.join(r.code);
  }
  newRoom(game, hostUid, max, quick, link = null) {
    let code; do { code = genCode(); } while (this.rooms.has(code));
    const r = { code, game, hostUid, max, link, specs: new Set(), status: 'lobby', round: 0, players: [], state: null, deadline: null, timer: null, quick: !!quick, createdAt: this.now(), touched: this.now(), matchId: null, startedAt: null };
    this.rooms.set(code, r); return r;
  }
  create(sock, { game, max, link }) {
    const g = this.games[game];
    if (!g) return { ok: false, error: 'bad_game' };
    const u = sock.data.user;
    let lk = null;
    if (link !== undefined && link !== null) {
      lk = String(link);
      const role = sock.data.vrooms.get(lk);
      if (!role) return { ok: false, error: 'not_in_voice_room' };
      if (role !== 'host') return { ok: false, error: 'not_allowed' }; // same rule as start_room_game: only the voice room host opens a game
      const ex = this.linkRoom(lk);
      if (ex) return { ok: false, error: 'game_already_open', code: ex.code };
    }
    if (this.byUid.has(u.uid)) return { ok: false, error: 'already_in_room' };
    if (this.rooms.size >= this.maxRooms) return { ok: false, error: 'busy' };
    this.dropFromQueues(u.uid);
    const m = Number.isInteger(max) ? Math.min(g.max, Math.max(g.min, max)) : g.max;
    const r = this.newRoom(game, u.uid, m, false, lk);
    this.addPlayer(r, sock); this.emitRoom(r);
    return { ok: true, code: r.code };
  }
  join(sock, { code }) {
    const r = this.rooms.get(String(code || '').trim().toUpperCase());
    const u = sock.data.user;
    if (!r) return { ok: false, error: 'room_not_found' };
    if (r.link && !sock.data.vrooms.has(r.link)) return { ok: false, error: 'not_in_voice_room' };
    if (this.byUid.has(u.uid)) return { ok: false, error: 'already_in_room' };
    if (r.status !== 'lobby') return { ok: false, error: 'already_started' };
    if (r.players.length >= r.max) return { ok: false, error: 'room_full' };
    if (r.players.some((p) => !compat(u, p))) return { ok: false, error: 'blocked' };
    this.dropFromQueues(u.uid); this.unspectate(sock);
    this.addPlayer(r, sock); this.emitRoom(r);
    return { ok: true, code: r.code };
  }
  leave(sock) {
    const r = this.roomOf(sock.data.user.uid);
    if (!r) return { ok: true };
    this.removePlayer(r, sock.data.user.uid, 'left');
    return { ok: true };
  }
  removePlayer(r, uid, why) {
    if (!this.rooms.has(r.code)) return;
    const p = r.players.find((x) => x.uid === uid);
    if (!p) return;
    clearTimeout(this.grace.get(uid)); this.grace.delete(uid);
    if (this.byUid.get(uid) === r.code) this.byUid.delete(uid);
    const s = this.socks.get(uid);
    if (s) { s.leave(r.code); if (why !== 'left') s.emit('room:closed', { code: r.code, reason: why }); }
    if (r.status === 'playing') {
      p.left = true; p.sid = null;
      this.games[r.game].leave(r.state, p.seat);
      this.afterAction(r);
      this.emitRoom(r);
      if (!r.players.some((x) => !x.bot && !x.left)) this.deleteRoom(r.code); // nobody human is left (e.g. only the practice bot)
    } else {
      r.players = r.players.filter((x) => x !== p).map((x, i) => ({ ...x, seat: i }));
      const humans = r.players.filter((x) => !x.bot);
      if (!humans.length) return this.deleteRoom(r.code);
      if (r.hostUid === uid) r.hostUid = humans[0].uid;
      this.emitRoom(r);
    }
  }
  deleteRoom(code) {
    const r = this.rooms.get(code); if (!r) return;
    clearTimeout(r.timer); clearTimeout(r.botTimer);
    for (const uid of r.specs) this.spec.delete(uid);
    if (r.link) this.io.to('v:' + r.link).emit('vroom:game', { link: r.link, closed: true });
    for (const p of r.players) { if (this.byUid.get(p.uid) === code) this.byUid.delete(p.uid); clearTimeout(this.grace.get(p.uid)); this.grace.delete(p.uid); }
    this.io.in(code).socketsLeave(code);
    this.rooms.delete(code); this.version++;
  }

  // ---------- game flow ----------
  start(sock) {
    const u = sock.data.user, r = this.roomOf(u.uid);
    if (!r) return { ok: false, error: 'no_room' };
    if (r.hostUid !== u.uid) return { ok: false, error: 'not_host' };
    if (r.status === 'playing') return { ok: false, error: 'already_started' };
    if (r.status === 'ended') { // rematch: drop people who left or are offline
      r.players = r.players.filter((p) => !p.left && (p.bot || p.sid !== null)).map((p, i) => ({ ...p, seat: i, timeouts: 0 }));
      r.status = 'lobby'; r.round++; r.state = null;
    }
    const g = this.games[r.game];
    if (r.players.length < g.min) { this.emitRoom(r); return { ok: false, error: 'not_enough_players' }; }
    this.begin(r); return { ok: true };
  }
  begin(r) {
    const g = this.games[r.game];
    r.players.forEach((p, i) => { p.seat = i; p.timeouts = 0; p.left = false; });
    r.state = g.init(r.players, { round: r.round });
    r.status = 'playing'; r.startedAt = this.now(); r.matchId = `${r.code}-${r.round}-${r.startedAt}`;
    this.armTimer(r); this.emitRoom(r); this.emitState(r); this.botKick(r);
  }
  act(sock, p) {
    const u = sock.data.user, r = this.roomOf(u.uid);
    if (!r || r.status !== 'playing') return { ok: false, error: 'not_playing' };
    const pl = r.players.find((x) => x.uid === u.uid);
    if (!pl || pl.left) return { ok: false, error: 'not_in_game' };
    const action = normalizeAction(p.action !== undefined ? p.action : p, r.game);
    const res = this.games[r.game].act(r.state, pl.seat, action);
    if (res.error === 'bad_action') return { ok: false, error: 'bad_action', hint: HINTS[r.game] || '', got: describeAction(p.action) };
    if (res.error) return { ok: false, error: res.error };
    pl.timeouts = 0; this.afterAction(r); return { ok: true };
  }
  afterAction(r) {
    if (!r.state) return;
    if (r.state.over) return this.finish(r);
    this.armTimer(r); this.emitState(r); this.botKick(r);
  }
  botKick(r) {
    if (r.status !== 'playing' || !r.state || r.state.over || r.botTimer) return;
    const g = this.games[r.game], seat = g.turnSeat(r.state), p = r.players[seat];
    if (!p || !p.bot) return;
    const delay = this.botDelay != null ? this.botDelay : (r.game === 'carrom' ? 2200 : 900) + crypto.randomInt(0, 900);
    r.botTimer = T(() => {
      r.botTimer = null;
      if (!this.rooms.has(r.code) || r.status !== 'playing' || r.state.over || g.turnSeat(r.state) !== seat) return;
      let res; try { res = g.act(r.state, seat, decide(r.game, r.state, seat)); } catch (e) { this.log('bot_error ' + e.message); res = { error: 'bot' }; }
      if (res.error) g.timeout(r.state, seat);
      this.afterAction(r);
    }, delay);
  }
  addBot(sock) {
    const u = sock.data.user, r = this.roomOf(u.uid);
    if (!r) return { ok: false, error: 'no_room' };
    if (r.hostUid !== u.uid) return { ok: false, error: 'not_host' };
    if (r.status !== 'lobby') return { ok: false, error: 'not_lobby' };
    if (r.players.length >= r.max) return { ok: false, error: 'room_full' };
    const n = r.players.filter((p) => p.bot).length + 1;
    r.players.push({ uid: `bot:${r.code}:${n}`, name: n === 1 ? 'Practice Bot' : `Practice Bot ${n}`, avatar: null, lvl: 1, cc: null, seat: r.players.length, sid: null, timeouts: 0, left: false, bot: true, blk: new Set() });
    this.emitRoom(r); return { ok: true };
  }
  removeBot(sock) {
    const u = sock.data.user, r = this.roomOf(u.uid);
    if (!r) return { ok: false, error: 'no_room' };
    if (r.hostUid !== u.uid) return { ok: false, error: 'not_host' };
    if (r.status !== 'lobby') return { ok: false, error: 'not_lobby' };
    const i = r.players.map((p) => !!p.bot).lastIndexOf(true);
    if (i < 0) return { ok: false, error: 'no_bot' };
    r.players.splice(i, 1); r.players.forEach((p, k) => { p.seat = k; });
    this.emitRoom(r); return { ok: true };
  }
  armTimer(r) {
    clearTimeout(r.timer); r.deadline = null;
    const g = this.games[r.game], seat = g.turnSeat(r.state);
    if (r.status !== 'playing' || seat < 0) return;
    r.deadline = this.now() + g.turnSeconds * 1000;
    r.timer = T(() => this.onTimeout(r.code, seat), g.turnSeconds * 1000 + 300);
  }
  onTimeout(code, seat) {
    const r = this.rooms.get(code);
    if (!r || r.status !== 'playing' || r.state.over) return;
    const g = this.games[r.game];
    if (g.turnSeat(r.state) !== seat) return;
    const p = r.players[seat];
    if (!p || p.left) return;
    if (++p.timeouts >= 3) return this.removePlayer(r, p.uid, 'afk');
    g.timeout(r.state, seat); this.afterAction(r);
  }
  finish(r) {
    clearTimeout(r.timer); r.deadline = null; r.status = 'ended';
    const res = r.state.result, uidOf = (s) => r.players[s] && r.players[s].uid;
    const winnerUid = res.winnerSeat === null ? null : uidOf(res.winnerSeat);
    const ranking = res.ranking.map(uidOf);
    this.io.to(r.code).emit('game:over', { code: r.code, winnerUid, ranking });
    this.emitState(r); this.emitRoom(r);
    const humans = r.players.filter((p) => !p.bot).length; // games against a bot never give XP or leaderboard points
    if (humans >= 2 && this.reporter) {
      this.reporter.push({ match_id: r.matchId, game: r.game, started_at: new Date(r.startedAt).toISOString(), ended_at: new Date(this.now()).toISOString(),
        duration_s: Math.round((this.now() - r.startedAt) / 1000), winner_uid: winnerUid,
        players: r.players.map((p) => ({ uid: p.uid, rank: ranking.indexOf(p.uid) + 1, forfeited: !!p.left })) });
    }
  }
  emote(sock, { e }) {
    const u = sock.data.user, r = this.roomOf(u.uid) || this.rooms.get(this.spec.get(u.uid));
    if (!r || !EMOTES.has(e)) return { ok: false, error: 'bad_emote' };
    const t = this.now();
    if (t - (this.lastEmote.get(u.uid) || 0) < 1000) return { ok: false, error: 'rate_limited' };
    this.lastEmote.set(u.uid, t); this.io.to(r.code).emit('room:emote', { uid: u.uid, e }); return { ok: true };
  }

  // ---------- voice-room link: banner, watching, spectators ----------
  watch(sock, { pass }) {
    let c;
    try { c = verify(pass, this.secret, undefined, ROOM_AUD); } catch { return { ok: false, error: 'bad_pass' }; }
    const room = String(c.room || '');
    if (!room || c.sub !== sock.data.user.uid) return { ok: false, error: 'bad_pass' };
    if (!sock.data.vrooms.has(room) && sock.data.vrooms.size >= 3) return { ok: false, error: 'too_many' };
    sock.data.vrooms.set(room, c.role || 'listener'); sock.join('v:' + room);
    if (c.staff === true) sock.data.vstaff.add(room); else sock.data.vstaff.delete(room);
    if (this.songs) this.songs.join(sock, room, c.role || 'listener', c.staff === true);
    const r = this.linkRoom(room);
    return { ok: true, game: r ? this.linkInfo(r) : null };
  }
  unwatch(sock, { room }) {
    const link = String(room || ''), uid = sock.data.user.uid;
    sock.leave('v:' + link); sock.data.vrooms.delete(link); sock.data.vstaff.delete(link);
    if (this.songs) this.songs.leave(sock, link);
    const r = this.linkRoom(link);
    if (r) {
      if (this.spec.get(uid) === r.code) this.unspectate(sock);
      if (r.players.some((p) => p.uid === uid) && r.status !== 'playing') this.removePlayer(r, uid, 'left');
    }
    return { ok: true };
  }
  spectate(sock, { code }) {
    const r = this.rooms.get(String(code || '').trim().toUpperCase()), u = sock.data.user;
    if (!r) return { ok: false, error: 'room_not_found' };
    if (r.link && !sock.data.vrooms.has(r.link)) return { ok: false, error: 'not_in_voice_room' };
    if (this.byUid.get(u.uid) === r.code) return { ok: false, error: 'is_player' };
    if (r.specs.size >= 100 && !r.specs.has(u.uid)) return { ok: false, error: 'full' };
    if (this.spec.get(u.uid) !== r.code) this.unspectate(sock);
    r.specs.add(u.uid); this.spec.set(u.uid, r.code); sock.join(r.code);
    sock.emit('room:update', this.snap(r));
    if (r.state) this.emitState(r, sock);
    this.emitRoom(r);
    return { ok: true, code: r.code };
  }
  unspectate(sock) {
    const uid = sock.data.user.uid, code = this.spec.get(uid);
    if (!code) return { ok: true };
    this.spec.delete(uid); sock.leave(code);
    const r = this.rooms.get(code);
    if (r) { r.specs.delete(uid); this.emitRoom(r); }
    return { ok: true };
  }
  close(sock) {
    const uid = sock.data.user.uid, r = this.roomOf(uid);
    if (!r) return { ok: false, error: 'no_room' };
    if (r.hostUid !== uid) return { ok: false, error: 'not_host' };
    this.io.to(r.code).emit('room:closed', { code: r.code, reason: 'host_closed' });
    this.deleteRoom(r.code);
    return { ok: true };
  }

  // ---------- quick match ----------
  dropFromQueues(uid) { for (const [g, q] of this.queues) this.queues.set(g, q.filter((e) => e.u.uid !== uid)); }
  cancelQuick(sock) { this.dropFromQueues(sock.data.user.uid); return { ok: true }; }
  quick(sock, { game }) {
    const g = this.games[game], u = sock.data.user;
    if (!g) return { ok: false, error: 'bad_game' };
    if (this.byUid.has(u.uid)) return { ok: false, error: 'already_in_room' };
    if (this.rooms.size >= this.maxRooms) return { ok: false, error: 'busy' };
    this.dropFromQueues(u.uid);
    this.queues.get(game).push({ u, sock, at: this.now() });
    this.tryQuick(game);
    return { ok: true, queued: true };
  }
  tryQuick(game) {
    const g = this.games[game];
    for (;;) {
      const q = this.queues.get(game).filter((e) => this.socks.get(e.u.uid) === e.sock && !this.byUid.has(e.u.uid));
      this.queues.set(game, q);
      const group = [];
      for (const e of q) { if (group.every((x) => compat(x.u, e.u))) group.push(e); if (group.length === g.max) break; }
      const waited = group.length ? this.now() - Math.min(...group.map((e) => e.at)) : 0;
      if (group.length >= g.max || (group.length >= g.min && waited >= QUICK_WAIT_MS)) {
        this.queues.set(game, q.filter((e) => !group.includes(e)));
        const r = this.newRoom(game, group[0].u.uid, g.max, true);
        for (const e of group) { this.addPlayer(r, e.sock); e.sock.emit('match:found', { code: r.code, game }); }
        this.begin(r);
        continue;
      }
      if (group.length >= g.min && !this.quickTimers.has(game)) {
        this.quickTimers.set(game, T(() => { this.quickTimers.delete(game); this.tryQuick(game); }, Math.max(100, QUICK_WAIT_MS - waited) + 50));
      }
      return;
    }
  }

  // ---------- housekeeping / persistence ----------
  sweep() {
    const t = this.now();
    for (const r of [...this.rooms.values()]) {
      const online = r.players.some((p) => p.sid !== null);
      const idle = t - r.touched;
      if ((!online && r.status !== 'playing' && idle > 60000) || (r.status === 'ended' && idle > 600000) || (r.status === 'lobby' && idle > 1800000)) this.deleteRoom(r.code);
    }
  }
  stats() { return { version: VERSION, build: BUILD, log_level: this.lg.level, features: FEATURES, connections_total: this.connTotal, auth_fail: this.authFail, recent_rejects: this.rejects, unsupported_events: this.unsupported, slow_calls: this.slow, acts: this.actCount, song_rooms: this.songs ? this.songs.count() : 0, spectators: this.spec.size, rooms: this.rooms.size, playing: [...this.rooms.values()].filter((r) => r.status === 'playing').length, online: this.socks.size, queued: [...this.queues.values()].reduce((a, q) => a + q.length, 0) }; }
  toJSON() {
    return [...this.rooms.values()].map((r) => ({ code: r.code, game: r.game, hostUid: r.hostUid, max: r.max, status: r.status, round: r.round, matchId: r.matchId, startedAt: r.startedAt, quick: r.quick, link: r.link || null, state: r.state,
      players: r.players.map((p) => ({ ...p, sid: null, blk: [...(p.blk || [])] })) }));
  }
  restore(list) {
    for (const d of list || []) {
      const r = { ...d, specs: new Set(), timer: null, deadline: null, createdAt: this.now(), touched: this.now(),
        players: d.players.map((p) => ({ ...p, sid: null, blk: new Set(p.blk || []) })) };
      this.rooms.set(r.code, r);
      for (const p of r.players) if (!p.left && !p.bot) {
        this.byUid.set(p.uid, r.code);
        this.grace.set(p.uid, T(() => this.removePlayer(r, p.uid, 'disconnect'), GRACE_PLAY_MS));
      }
      if (r.status === 'playing') { this.armTimer(r); this.botKick(r); }
    }
  }
  shutdown() { this.io.emit('hub:shutdown', { retryInSec: 30 }); clearInterval(this.sweeper); }
}
module.exports = { Hub, EMOTES, VERSION, FEATURES };
