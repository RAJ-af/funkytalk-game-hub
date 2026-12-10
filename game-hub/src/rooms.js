// Rooms, quick-match, reconnect, turn timers. All game state lives in RAM.
const crypto = require('crypto');
const GRACE_PLAY_MS = 60000, GRACE_LOBBY_MS = 15000, QUICK_WAIT_MS = 8000;
const EMOTES = new Set(['👏', '😂', '🔥', '😮', '😭', '👍', '❤️', 'GG']);
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
const T = (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; }; // unref: timers never keep the process alive
const compat = (a, b) => !a.blk.has(b.uid) && !b.blk.has(a.uid);

class Hub {
  constructor({ io, games, reporter, social = null, maxRooms = 400, now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { io, games, reporter, social, maxRooms, now, log });
    if (social) social.hub = this;
    this.rooms = new Map(); this.byUid = new Map(); this.socks = new Map();
    this.grace = new Map(); this.queues = new Map(); this.quickTimers = new Map();
    this.version = 0;
    for (const g of Object.keys(games)) this.queues.set(g, []);
    this.sweeper = setInterval(() => this.sweep(), 30000); this.sweeper.unref();
  }

  // ---------- helpers ----------
  pub(p) { return { uid: p.uid, name: p.name, avatar: p.avatar, lvl: p.lvl, cc: p.cc, seat: p.seat, online: p.sid !== null, left: !!p.left }; }
  snap(r) { return { code: r.code, game: r.game, status: r.status, hostUid: r.hostUid, max: r.max, round: r.round, players: r.players.map((p) => this.pub(p)) }; }
  emitRoom(r) { r.touched = this.now(); this.version++; this.io.to(r.code).emit('room:update', this.snap(r)); }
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
    sock.data.bucket = { t: 30, at: this.now() };
    const room = this.roomOf(u.uid);
    sock.emit('hub:ready', { serverNow: this.now(), games: Object.keys(this.games), resumed: room ? room.code : null });
    if (room) this.rebind(room, sock);

    const on = (ev, fn) => sock.on(ev, (payload, ack) => {
      if (typeof ack !== 'function') ack = () => {};
      if (!this.allow(sock)) return ack({ ok: false, error: 'rate_limited' });
      const fail = (e) => { this.log('handler_error ' + ev + ' ' + (e && e.stack)); ack({ ok: false, error: 'server_error' }); };
      try { Promise.resolve(fn(payload && typeof payload === 'object' ? payload : {})).then(ack, fail); } catch (e) { fail(e); }
    });
    on('room:create', (p) => this.create(sock, p));
    on('room:join', (p) => this.join(sock, p));
    on('room:leave', () => this.leave(sock));
    on('room:start', () => this.start(sock));
    on('game:act', (p) => this.act(sock, p));
    on('room:emote', (p) => this.emote(sock, p));
    on('quick:join', (p) => this.quick(sock, p));
    on('quick:cancel', () => this.cancelQuick(sock));
    if (this.social) this.social.register(sock, on);
    sock.on('disconnect', () => this.onDisconnect(sock));
  }
  allow(sock) {
    const b = sock.data.bucket, t = this.now();
    b.t = Math.min(30, b.t + ((t - b.at) / 1000) * 15); b.at = t;
    if (b.t < 1) return false; b.t -= 1; return true;
  }
  onDisconnect(sock) {
    const u = sock.data.user;
    if (this.socks.get(u.uid) !== sock) return; // replaced by a newer login
    this.socks.delete(u.uid);
    this.dropFromQueues(u.uid);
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
  newRoom(game, hostUid, max, quick) {
    let code; do { code = genCode(); } while (this.rooms.has(code));
    const r = { code, game, hostUid, max, status: 'lobby', round: 0, players: [], state: null, deadline: null, timer: null, quick: !!quick, createdAt: this.now(), touched: this.now(), matchId: null, startedAt: null };
    this.rooms.set(code, r); return r;
  }
  create(sock, { game, max }) {
    const g = this.games[game];
    if (!g) return { ok: false, error: 'bad_game' };
    const u = sock.data.user;
    if (this.byUid.has(u.uid)) return { ok: false, error: 'already_in_room' };
    if (this.rooms.size >= this.maxRooms) return { ok: false, error: 'busy' };
    this.dropFromQueues(u.uid);
    const m = Number.isInteger(max) ? Math.min(g.max, Math.max(g.min, max)) : g.max;
    const r = this.newRoom(game, u.uid, m, false);
    this.addPlayer(r, sock); this.emitRoom(r);
    return { ok: true, code: r.code };
  }
  join(sock, { code }) {
    const r = this.rooms.get(String(code || '').trim().toUpperCase());
    const u = sock.data.user;
    if (!r) return { ok: false, error: 'room_not_found' };
    if (this.byUid.has(u.uid)) return { ok: false, error: 'already_in_room' };
    if (r.status !== 'lobby') return { ok: false, error: 'already_started' };
    if (r.players.length >= r.max) return { ok: false, error: 'room_full' };
    if (r.players.some((p) => !compat(u, p))) return { ok: false, error: 'blocked' };
    this.dropFromQueues(u.uid);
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
    } else {
      r.players = r.players.filter((x) => x !== p).map((x, i) => ({ ...x, seat: i }));
      if (!r.players.length) return this.deleteRoom(r.code);
      if (r.hostUid === uid) r.hostUid = r.players[0].uid;
      this.emitRoom(r);
    }
  }
  deleteRoom(code) {
    const r = this.rooms.get(code); if (!r) return;
    clearTimeout(r.timer);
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
      r.players = r.players.filter((p) => !p.left && p.sid !== null).map((p, i) => ({ ...p, seat: i, timeouts: 0 }));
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
    this.armTimer(r); this.emitRoom(r); this.emitState(r);
  }
  act(sock, p) {
    const u = sock.data.user, r = this.roomOf(u.uid);
    if (!r || r.status !== 'playing') return { ok: false, error: 'not_playing' };
    const pl = r.players.find((x) => x.uid === u.uid);
    if (!pl || pl.left) return { ok: false, error: 'not_in_game' };
    const res = this.games[r.game].act(r.state, pl.seat, p.action);
    if (res.error) return { ok: false, error: res.error };
    pl.timeouts = 0; this.afterAction(r); return { ok: true };
  }
  afterAction(r) {
    if (!r.state) return;
    if (r.state.over) return this.finish(r);
    this.armTimer(r); this.emitState(r);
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
    const humans = r.players.length;
    if (humans >= 2 && this.reporter) {
      this.reporter.push({ match_id: r.matchId, game: r.game, started_at: new Date(r.startedAt).toISOString(), ended_at: new Date(this.now()).toISOString(),
        duration_s: Math.round((this.now() - r.startedAt) / 1000), winner_uid: winnerUid,
        players: r.players.map((p) => ({ uid: p.uid, rank: ranking.indexOf(p.uid) + 1, forfeited: !!p.left })) });
    }
  }
  emote(sock, { e }) {
    const u = sock.data.user, r = this.roomOf(u.uid);
    if (!r || !EMOTES.has(e)) return { ok: false, error: 'bad_emote' };
    const p = r.players.find((x) => x.uid === u.uid), t = this.now();
    if (p.lastEmote && t - p.lastEmote < 1000) return { ok: false, error: 'rate_limited' };
    p.lastEmote = t; this.io.to(r.code).emit('room:emote', { uid: u.uid, e }); return { ok: true };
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
  stats() { return { rooms: this.rooms.size, playing: [...this.rooms.values()].filter((r) => r.status === 'playing').length, online: this.socks.size, queued: [...this.queues.values()].reduce((a, q) => a + q.length, 0) }; }
  toJSON() {
    return [...this.rooms.values()].map((r) => ({ code: r.code, game: r.game, hostUid: r.hostUid, max: r.max, status: r.status, round: r.round, matchId: r.matchId, startedAt: r.startedAt, quick: r.quick, state: r.state,
      players: r.players.map((p) => ({ ...p, sid: null, blk: [...(p.blk || [])] })) }));
  }
  restore(list) {
    for (const d of list || []) {
      const r = { ...d, timer: null, deadline: null, createdAt: this.now(), touched: this.now(),
        players: d.players.map((p) => ({ ...p, sid: null, blk: new Set(p.blk || []) })) };
      this.rooms.set(r.code, r);
      for (const p of r.players) if (!p.left) {
        this.byUid.set(p.uid, r.code);
        this.grace.set(p.uid, T(() => this.removePlayer(r, p.uid, 'disconnect'), GRACE_PLAY_MS));
      }
      if (r.status === 'playing') this.armTimer(r);
    }
  }
  shutdown() { this.io.emit('hub:shutdown', { retryInSec: 30 }); clearInterval(this.sweeper); }
}
module.exports = { Hub, EMOTES };
