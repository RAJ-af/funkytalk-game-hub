// Stories + Notes (Instagram style). Everything lives 24 hours, in RAM (like a KV cache with TTL)
// and is snapshotted to the data folder. Photos/videos go straight from the phone to the CDN bucket
// with a URL signed here; only the link is kept. Nothing here ever calls Supabase.
const crypto = require('crypto');
const DAY = 24 * 3600 * 1000;
const MIMES = { 'image/jpeg': ['image', 'jpg'], 'image/png': ['image', 'png'], 'image/webp': ['image', 'webp'], 'video/mp4': ['video', 'mp4'], 'video/webm': ['video', 'webm'], 'video/3gpp': ['video', '3gp'] };
const MIME_ALIAS = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'video/x-m4v': 'video/mp4', 'video/mpeg4': 'video/mp4' };
const TYPE_ALIAS = { image: 'image', photo: 'image', picture: 'image', img: 'image', video: 'video', movie: 'video' };
const LIMIT = { image: 6 * 1048576, video: 30 * 1048576 };
const REACTS = new Set(['❤️', '😂', '🔥', '😮', '😭', '👏']);
const MAX_ACTIVE = 10, MAX_PER_DAY = 30, MAX_VIEWS = 500;
const clean = (s, max) => Array.from(String(s ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim()).slice(0, max).join('');

class Social {
  constructor({ io, media = null, now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { io, media, now, log });
    this.hub = null; this.version = 0; this.putReports = [];
    this.stories = new Map(); this.notes = new Map(); this.pending = new Map(); this.daily = new Map();
    this.sweeper = setInterval(() => this.sweep(), 60000); this.sweeper.unref();
  }
  shape(s, viewer) {
    const o = { id: s.id, type: s.type, ts: s.ts, exp: s.exp, seen: s.views.has(viewer), reactions: s.reacts.size, mine: s.reacts.get(viewer) || null };
    if (s.type === 'text') { o.text = s.text; o.bg = s.bg; } else { o.url = s.url; if (s.caption) o.caption = s.caption; }
    if (viewer === s.uid) o.views = s.views.size;
    return o;
  }
  active(uid, t = this.now()) { return (this.stories.get(uid) || []).filter((s) => s.exp > t); }
  rate(uid) {
    const day = Math.floor(this.now() / DAY), d = this.daily.get(uid);
    if (!d || d.day !== day) { this.daily.set(uid, { day, n: 1 }); return true; }
    return ++d.n <= MAX_PER_DAY;
  }
  touch(uid, kind) { this.version++; this.io.to('a:' + uid).emit('feed:update', { uid, kind, ts: this.now() }); }
  add(u, s) {
    const list = this.stories.get(u.uid) || [];
    list.push({ ...s, uid: u.uid, name: u.name, avatar: u.avatar, ts: this.now(), exp: this.now() + DAY, views: new Map(), reacts: new Map() });
    this.stories.set(u.uid, list); this.touch(u.uid, 'story');
    return list[list.length - 1];
  }

  register(sock, on) {
    const u = sock.data.user;
    on('story:upload_url', (p) => this.uploadUrl(u, p));
    on('story:post', (p) => this.post(u, p));
    on('story:put_report', (p) => this.putReport(u, p));
    on('story:delete', (p) => this.remove(u, p));
    on('story:view', (p) => this.view(u, p));
    on('story:viewers', (p) => this.viewers(u, p));
    on('story:react', (p) => this.react(u, p));
    on('note:set', (p) => this.setNote(u, p));
    on('note:clear', () => { if (this.notes.delete(u.uid)) this.touch(u.uid, 'note'); return { ok: true }; });
    on('feed:get', (p) => this.feed(u, p));
    on('feed:subscribe', (p) => this.subscribe(sock, p));
  }

  uploadUrl(u, { type, mime, size }) {
    if (!this.media) return { ok: false, error: 'media_not_configured' };
    let mm = String(mime || '').toLowerCase().split(';')[0].trim(); mm = MIME_ALIAS[mm] || mm;
    const m = MIMES[mm], allowed = Object.keys(MIMES);
    if (!m) return { ok: false, error: 'unsupported_format', got: { type, mime }, allowed };
    const t = TYPE_ALIAS[String(type || '').toLowerCase()] || m[0]; // a missing or friendly type name is fine, the mime decides
    if (t !== m[0]) return { ok: false, error: 'bad_type', got: { type, mime }, allowed };
    const bytes = Number(size);
    if (!Number.isInteger(bytes) || bytes <= 0 || bytes > LIMIT[m[0]]) return { ok: false, error: 'too_large', max: LIMIT[m[0]] };
    if (this.active(u.uid).length >= MAX_ACTIVE) return { ok: false, error: 'too_many' };
    if (!this.rate(u.uid)) return { ok: false, error: 'daily_limit' };
    const id = crypto.randomBytes(12).toString('hex'), key = `stories/${u.uid}/${id}.${m[1]}`;
    this.pending.set(id, { uid: u.uid, key, type: m[0], mime: mm, size: bytes, exp: this.now() + 15 * 60000 });
    return { ok: true, id, type: m[0], mime: mm, putUrl: this.media.putUrl(key, mm), headers: { 'Content-Type': mm }, publicUrl: this.media.publicUrl(key), expiresIn: 300 };
  }
  // The phone uploads straight to the bucket, so the hub cannot see a failed PUT. The app reports it here (shown in /stats).
  putReport(u, p) {
    const clip = (v, n) => String(v ?? '').replace(/X-Amz-[A-Za-z-]+=[^&\s"<]*/g, 'X-Amz-...').slice(0, n);
    this.putReports.push({ at: new Date(this.now()).toISOString(), uid: u.uid.slice(0, 6), id: clip(p.id, 40), status: Number(p.status) || 0, mime: clip(p.mime, 30), size: Number(p.size) || 0, error: clip(p.error, 80), body: clip(p.body, 300) });
    if (this.putReports.length > 10) this.putReports.shift();
    return { ok: true };
  }
  async post(u, p) {
    if (p.type === 'text') {
      const text = clean(p.text, 200);
      if (!text) return { ok: false, error: 'bad_text' };
      if (this.active(u.uid).length >= MAX_ACTIVE) return { ok: false, error: 'too_many' };
      if (!this.rate(u.uid)) return { ok: false, error: 'daily_limit' };
      const bg = Number.isInteger(p.bg) && p.bg >= 0 && p.bg < 10 ? p.bg : 0;
      return { ok: true, story: this.shape(this.add(u, { id: crypto.randomBytes(12).toString('hex'), type: 'text', text, bg }), u.uid) };
    }
    const pd = this.pending.get(String(p.id));
    if (!pd || pd.uid !== u.uid || pd.used) return { ok: false, error: 'no_upload' };
    pd.used = true;
    const head = this.media ? await this.media.head(pd.key) : null;
    if (!head) { pd.used = false; return { ok: false, error: 'upload_missing' }; }
    if (head.size > LIMIT[pd.type] || head.size > pd.size + 1024) { this.pending.delete(String(p.id)); this.media.del(pd.key); return { ok: false, error: 'too_large' }; }
    this.pending.delete(String(p.id));
    const s = this.add(u, { id: String(p.id), type: pd.type, key: pd.key, url: this.media.publicUrl(pd.key), caption: clean(p.caption, 140) });
    return { ok: true, story: this.shape(s, u.uid) };
  }
  remove(u, { id }) {
    const list = this.stories.get(u.uid) || [], s = list.find((x) => x.id === id);
    if (!s) return { ok: false, error: 'not_found' };
    this.stories.set(u.uid, list.filter((x) => x !== s)); this.dropMedia(s); this.touch(u.uid, 'story');
    return { ok: true };
  }
  dropMedia(s) { if (s.key && this.media) this.media.del(s.key); }
  find(u, uid, id) {
    if (u.blk.has(String(uid))) return null; // blocked either way: story does not exist for you
    return this.active(String(uid)).find((s) => s.id === id) || null;
  }
  view(u, { uid, id }) {
    const s = this.find(u, uid, id);
    if (!s) return { ok: false, error: 'not_found' };
    if (s.uid !== u.uid && !s.views.has(u.uid) && s.views.size < MAX_VIEWS) { s.views.set(u.uid, { n: u.name, a: u.avatar, t: this.now() }); this.version++; }
    return { ok: true };
  }
  viewers(u, { id }) {
    const s = this.active(u.uid).find((x) => x.id === id);
    if (!s) return { ok: false, error: 'not_found' };
    return { ok: true, viewers: [...s.views].map(([uid, v]) => ({ uid, name: v.n, avatar: v.a, ts: v.t, reaction: s.reacts.get(uid) || null })).sort((a, b) => b.ts - a.ts) };
  }
  react(u, { uid, id, e }) {
    const s = this.find(u, uid, id);
    if (!s || s.uid === u.uid) return { ok: false, error: 'not_found' };
    if (!REACTS.has(e)) return { ok: false, error: 'bad_emote' };
    s.reacts.set(u.uid, e); this.version++;
    const a = this.hub && this.hub.sockOf(s.uid);
    if (a) a.emit('story:reacted', { id: s.id, uid: u.uid, name: u.name, avatar: u.avatar, e });
    return { ok: true };
  }
  setNote(u, p) {
    const emoji = p.emoji, t = clean(p.text ?? p.note ?? p.message ?? p.content ?? p.body, 60); // tolerate a few field names
    if (!t) return { ok: false, error: 'bad_text' };
    const n = { uid: u.uid, name: u.name, avatar: u.avatar, text: t, emoji: REACTS.has(emoji) ? emoji : null, ts: this.now(), exp: this.now() + DAY };
    this.notes.set(u.uid, n); this.touch(u.uid, 'note');
    return { ok: true, note: n };
  }
  feed(u, { uids }) {
    if (!Array.isArray(uids)) return { ok: false, error: 'bad_request' };
    const t = this.now(), authors = [], notes = [];
    for (const raw of [...new Set(uids.map(String))].slice(0, 300)) {
      if (u.blk.has(raw)) continue;
      const st = this.active(raw, t), nt = this.notes.get(raw);
      if (st.length) {
        const items = st.map((s) => this.shape(s, u.uid));
        authors.push({ uid: raw, name: st[0].name, avatar: st[0].avatar, items, allSeen: items.every((i) => i.seen), latest: st[st.length - 1].ts });
      }
      if (nt && nt.exp > t) notes.push({ uid: raw, name: nt.name, avatar: nt.avatar, text: nt.text, emoji: nt.emoji, ts: nt.ts, exp: nt.exp });
    }
    authors.sort((a, b) => Number(a.allSeen) - Number(b.allSeen) || b.latest - a.latest);
    return { ok: true, authors: authors.slice(0, 100), notes: notes.sort((a, b) => b.ts - a.ts).slice(0, 100), serverNow: t };
  }
  subscribe(sock, { uids }) {
    if (!Array.isArray(uids)) return { ok: false, error: 'bad_request' };
    const u = sock.data.user, want = new Set(uids.map(String).filter((x) => x !== u.uid && !u.blk.has(x)).slice(0, 300));
    const have = sock.data.subs || (sock.data.subs = new Set());
    for (const x of have) if (!want.has(x)) { sock.leave('a:' + x); have.delete(x); }
    for (const x of want) if (!have.has(x)) { sock.join('a:' + x); have.add(x); }
    return { ok: true, count: have.size };
  }

  sweep(t = this.now()) {
    for (const [uid, list] of this.stories) {
      const keep = list.filter((s) => s.exp > t);
      if (keep.length === list.length) continue;
      list.filter((s) => s.exp <= t).forEach((s) => this.dropMedia(s));
      keep.length ? this.stories.set(uid, keep) : this.stories.delete(uid); this.version++;
    }
    for (const [uid, n] of this.notes) if (n.exp <= t) { this.notes.delete(uid); this.version++; }
    for (const [id, p] of this.pending) if (p.exp <= t) { if (this.media) this.media.del(p.key); this.pending.delete(id); }
  }
  stats() { let s = 0; for (const l of this.stories.values()) s += l.length; return { stories: s, notes: this.notes.size, put_reports: this.putReports }; }
  toJSON() {
    return { stories: [...this.stories.values()].flat().map((s) => ({ ...s, views: [...s.views], reacts: [...s.reacts] })), notes: [...this.notes.values()] };
  }
  restore(d) {
    if (!d) return;
    const t = this.now();
    for (const s of d.stories || []) if (s.exp > t) {
      const list = this.stories.get(s.uid) || [];
      list.push({ ...s, views: new Map(s.views), reacts: new Map(s.reacts) }); this.stories.set(s.uid, list);
    }
    for (const n of d.notes || []) if (n.exp > t) this.notes.set(n.uid, n);
  }
  shutdown() { clearInterval(this.sweeper); }
}
module.exports = { Social };
