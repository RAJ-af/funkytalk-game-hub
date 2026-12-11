// HS256 token minted by the Supabase Edge Function `game-token`.
// The hub never calls Supabase to log a player in: everything it needs
// (public name, avatar, level, block list) is inside the signed token.
const crypto = require('crypto');
const AUD = 'funkytalk-games';
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

function sign(claims, secret) {
  const h = enc({ alg: 'HS256', typ: 'JWT' });
  const p = enc({ aud: AUD, ...claims });
  const s = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

function verify(token, secret, nowSec = Math.floor(Date.now() / 1000), aud = AUD) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('bad_token');
  const [h, p, s] = parts;
  let header, c;
  try { header = JSON.parse(Buffer.from(h, 'base64url').toString()); } catch { throw new Error('bad_token'); }
  if (header.alg !== 'HS256') throw new Error('bad_alg');
  const want = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest();
  const got = Buffer.from(s, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new Error('bad_signature');
  try { c = JSON.parse(Buffer.from(p, 'base64url').toString()); } catch { throw new Error('bad_token'); }
  if (c.aud !== aud) throw new Error('bad_audience');
  if (!c.sub || typeof c.exp !== 'number' || c.exp < nowSec) throw new Error('expired');
  return c;
}

function toUser(c) {
  return {
    uid: String(c.sub),
    name: String(c.name || 'Player').slice(0, 30),
    avatar: c.avatar ? String(c.avatar).slice(0, 300) : null,
    lvl: Number(c.lvl) || 1,
    cc: c.cc ? String(c.cc).slice(0, 3) : null,
    blk: new Set(Array.isArray(c.blk) ? c.blk.map(String) : []),
  };
}
const ROOM_AUD = 'funkytalk-room';
module.exports = { sign, verify, toUser, AUD, ROOM_AUD };
