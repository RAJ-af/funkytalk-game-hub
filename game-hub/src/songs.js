// Room songs: realtime playback sync for voice rooms, kept strictly in RAM (no Supabase Realtime, no audio bytes).
// Listeners stream the file from the CDN; the hub only says WHAT is playing and WHERE (position at a server timestamp).
// Broadcasts happen only on state changes (play_now, play, pause, seek, skip, stop, queue, join); one timer per PLAYING room
// advances the queue when the track ends. No ticks.
const MAX_QUEUE = 20;
const MIN_DUR = 1000, MAX_DUR = 30 * 60 * 1000;

const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const rid = (n = 6) => Math.random().toString(36).slice(2, 2 + n);

class RoomSongs {
  constructor({ io, now = () => Date.now(), prefix = '', log = () => {}, hostGraceMs = 20000 }) {
    Object.assign(this, { io, now, prefix, log, hostGraceMs });
    this.rooms = new Map();    // room -> state (see blank())
    this.timers = new Map();   // room -> end-of-track timer
    this.members = new Map();  // room -> Map(socketId -> { host, staff })
    this.graceTimers = new Map();
    this.version = 0;
  }

  blank(room) { return { room, track_id: null, song_url: null, title: '', duration_ms: 0, status: 'stopped', position_ms: 0, updated_at_ms: this.now(), started_by: null, queue: [] }; }
  okUrl(u) {
    const s = String(u || '');
    if (s.length > 400 || !/^https:\/\/[^\s]+$/.test(s)) return false;
    return this.prefix ? s.startsWith(this.prefix) : true;
  }
  track(t, by) {
    if (!t || !this.okUrl(t.song_url)) return null;
    const d = Number(t.duration_ms);
    if (!Number.isFinite(d) || d < MIN_DUR || d > MAX_DUR) return null;
    return { id: rid(), song_url: String(t.song_url), title: clean(t.title, 80) || 'Untitled', duration_ms: Math.round(d), added_by: String(by || '') };
  }
  // where the track is right now
  pos(s) { return s.status === 'playing' ? Math.min(s.duration_ms, s.position_ms + (this.now() - s.updated_at_ms)) : s.position_ms; }
  view(s) {
    return {
      room_id: s.room, track_id: s.track_id, song_url: s.song_url, title: s.title, duration_ms: s.duration_ms, status: s.status,
      position_ms: s.position_ms, updated_at_ms: s.updated_at_ms, server_now_ms: this.now(), started_by: s.started_by,
      queue: s.queue.map((q) => ({ id: q.id, title: q.title, duration_ms: q.duration_ms, added_by: q.added_by })),
    };
  }
  broadcast(s) { this.version++; this.io.to('v:' + s.room).emit('song:state', this.view(s)); }
  get(room) { return this.rooms.get(room) || null; }

  // ---- presence (who is in the voice room channel) ----
  join(sock, room, role, staff) {
    let m = this.members.get(room); if (!m) { m = new Map(); this.members.set(room, m); }
    m.set(sock.id, { host: role === 'host', staff: !!staff });
    if (role === 'host' && this.graceTimers.has(room)) { clearTimeout(this.graceTimers.get(room)); this.graceTimers.delete(room); }
    const s = this.get(room);
    if (s && s.song_url) sock.emit('song:state', this.view(s)); // late joiner hears the same second
  }
  leave(sock, room) {
    const m = this.members.get(room); if (!m || !m.delete(sock.id)) return;
    if (m.size === 0) { this.members.delete(room); this.clear(room, 'empty'); return; }
    if (this.get(room) && ![...m.values()].some((x) => x.host) && !this.graceTimers.has(room)) {
      const t = setTimeout(() => { this.graceTimers.delete(room); const mm = this.members.get(room); if (!mm || ![...mm.values()].some((x) => x.host)) this.clear(room, 'host_gone'); }, this.hostGraceMs);
      t.unref(); this.graceTimers.set(room, t);
    }
  }
  // Room over / host gone: forget everything and tell whoever is still listening.
  clear(room, why) {
    const s = this.rooms.get(room);
    this.stopTimer(room);
    if (this.graceTimers.has(room)) { clearTimeout(this.graceTimers.get(room)); this.graceTimers.delete(room); }
    if (!s) return false;
    this.rooms.delete(room); this.version++;
    this.io.to('v:' + room).emit('song:state', { room_id: room, song_url: null, title: '', duration_ms: 0, status: 'stopped', position_ms: 0, updated_at_ms: this.now(), server_now_ms: this.now(), queue: [], reason: why });
    return true;
  }

  // ---- timers: one per playing room ----
  stopTimer(room) { const t = this.timers.get(room); if (t) { clearTimeout(t); this.timers.delete(room); } }
  schedule(room) {
    this.stopTimer(room);
    const s = this.get(room); if (!s || s.status !== 'playing') return;
    const left = Math.max(0, s.duration_ms - this.pos(s));
    const trackId = s.track_id;
    const t = setTimeout(() => { this.timers.delete(room); this.ended(room, trackId, true); }, left + 400);
    t.unref(); this.timers.set(room, t);
  }
  ended(room, trackId, byTimer = false) {
    const s = this.get(room); if (!s || s.status !== 'playing' || s.track_id !== trackId) return false;
    if (!byTimer && this.pos(s) < s.duration_ms - 2500) return false; // a client cannot end a song early
    return this.next(s);
  }
  next(s) {
    const q = s.queue.shift();
    if (q) this.start(s, q, q.added_by);
    else { Object.assign(s, { track_id: null, song_url: null, title: '', duration_ms: 0, status: 'stopped', position_ms: 0, updated_at_ms: this.now() }); this.stopTimer(s.room); }
    this.broadcast(s); return true;
  }
  start(s, t, by) {
    Object.assign(s, { track_id: t.id, song_url: t.song_url, title: t.title, duration_ms: t.duration_ms, status: 'playing', position_ms: 0, updated_at_ms: this.now(), started_by: by || null });
    this.schedule(s.room);
  }

  // ---- commands (socket and internal HTTP share this) ----
  apply(room, action, data = {}, by = null) {
    const r = String(room || '');
    if (!r || r.length > 64) return { ok: false, error: 'bad_room' };
    let s = this.get(r);
    switch (action) {
      case 'play_now': case 'enqueue': {
        const t = this.track(data.track, by); if (!t) return { ok: false, error: 'bad_track' };
        if (!s) { s = this.blank(r); this.rooms.set(r, s); }
        if (action === 'enqueue' && s.song_url) { if (s.queue.length >= MAX_QUEUE) return { ok: false, error: 'queue_full' }; s.queue.push(t); }
        else this.start(s, t, by);
        break;
      }
      case 'remove': {
        if (!s) return { ok: false, error: 'no_song' };
        const n = s.queue.length; s.queue = s.queue.filter((q) => q.id !== String(data.queue_id || ''));
        if (s.queue.length === n) return { ok: false, error: 'not_found' };
        break;
      }
      case 'pause': if (!s || s.status !== 'playing') return { ok: false, error: 'not_playing' }; s.position_ms = this.pos(s); s.status = 'paused'; s.updated_at_ms = this.now(); this.stopTimer(r); break;
      case 'play': if (!s || s.status !== 'paused') return { ok: false, error: 'not_paused' }; s.status = 'playing'; s.updated_at_ms = this.now(); this.schedule(r); break;
      case 'seek': {
        if (!s || !s.song_url) return { ok: false, error: 'no_song' };
        const p = Number(data.position_ms); if (!Number.isFinite(p)) return { ok: false, error: 'bad_position' };
        s.position_ms = Math.max(0, Math.min(Math.round(p), Math.max(0, s.duration_ms - 500))); s.updated_at_ms = this.now();
        if (s.status === 'playing') this.schedule(r); break;
      }
      case 'skip': if (!s || !s.song_url) return { ok: false, error: 'no_song' }; this.next(s); return { ok: true, state: this.view(s) };
      case 'stop': {
        if (!s) return { ok: true, state: null };
        this.stopTimer(r); s.queue = [];
        Object.assign(s, { track_id: null, song_url: null, title: '', duration_ms: 0, status: 'stopped', position_ms: 0, updated_at_ms: this.now() });
        break;
      }
      default: return { ok: false, error: 'bad_action' };
    }
    this.broadcast(s);
    return { ok: true, state: this.view(s) };
  }

  // Socket entry: only the room host or staff (taken from the signed room pass) may control playback.
  control(sock, p) {
    const room = String(p.room_id || '');
    const role = sock.data.vrooms.get(room);
    if (role === undefined) return { ok: false, error: 'not_in_voice_room' };
    if (role !== 'host' && !(sock.data.vstaff && sock.data.vstaff.has(room))) return { ok: false, error: 'not_allowed' };
    return this.apply(room, String(p.action || ''), p, sock.data.user.uid);
  }
  // Any listener may report "the track ended" (helps when a duration was a little off); the hub double-checks the time.
  reportEnded(sock, p) {
    const room = String(p.room_id || '');
    if (!sock.data.vrooms.has(room)) return { ok: false, error: 'not_in_voice_room' };
    return { ok: true, advanced: this.ended(room, String(p.track_id || '')) };
  }
  sync(sock, p) {
    const room = String(p.room_id || '');
    if (!sock.data.vrooms.has(room)) return { ok: false, error: 'not_in_voice_room' };
    const s = this.get(room); return { ok: true, state: s ? this.view(s) : null };
  }

  count() { let n = 0; for (const s of this.rooms.values()) if (s.song_url) n++; return n; }
  toJSON() { return [...this.rooms.values()].filter((s) => s.song_url); }
  restore(list) {
    for (const s of Array.isArray(list) ? list : []) {
      if (!s || !s.room || !this.okUrl(s.song_url)) continue;
      if (s.status === 'playing') { s.position_ms = Math.min(s.duration_ms, s.position_ms + (this.now() - s.updated_at_ms)); s.updated_at_ms = this.now(); }
      this.rooms.set(s.room, s); if (s.status === 'playing') this.schedule(s.room);
    }
  }
  shutdown() { for (const t of this.timers.values()) clearTimeout(t); for (const t of this.graceTimers.values()) clearTimeout(t); }
}
module.exports = { RoomSongs };
