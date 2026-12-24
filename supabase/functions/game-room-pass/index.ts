// Pass that proves "this user is inside this voice room, with this role". The game hub checks it locally,
// so opening, joining or watching a game in a voice room needs no database call from the hub.
// Call once when entering a voice room, again if the role changes (listener -> speaker) or the pass is near expiry (2 h).
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, apikey, x-client-info', 'content-type': 'application/json' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: CORS });
const te = new TextEncoder();
const b64u = (x: string | ArrayBuffer) => {
  const bytes = typeof x === 'string' ? te.encode(x) : new Uint8Array(x);
  let s = ''; bytes.forEach((c) => (s += String.fromCharCode(c)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
async function sign(claims: Record<string, unknown>, secret: string) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64u(JSON.stringify({ aud: 'funkytalk-room', ...claims }));
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${h}.${p}.${b64u(await crypto.subtle.sign('HMAC', key, te.encode(`${h}.${p}`)))}`;
}
function subOf(req: Request): string | null {
  try { // the gateway already verified this JWT (verify_jwt = true); we only read it
    const t = (req.headers.get('authorization') || '').replace(/^Bearer /i, '').split('.')[1];
    const c = JSON.parse(atob(t.replace(/-/g, '+').replace(/_/g, '/')));
    return c.role === 'authenticated' && typeof c.sub === 'string' ? c.sub : null;
  } catch { return null; }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const secret = Deno.env.get('GAME_HUB_SECRET');
  if (!secret || secret.length < 24) return json({ error: 'hub_not_configured' }, 503);
  const uid = subOf(req);
  if (!uid) return json({ error: 'unauthorized' }, 401);
  let room = '';
  try { room = String((await req.json())?.room_id || ''); } catch { /* bad body */ }
  if (!UUID.test(room)) return json({ error: 'bad_room' }, 400);

  const base = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const h = { apikey: key, authorization: `Bearer ${key}` };
  // staff = moderator / admin / superadmin (they may control room music); a failed lookup just means "not staff"
  const staffReq = fetch(`${base}/rest/v1/user_roles?user_id=eq.${uid}&role=in.(moderator,admin,superadmin)&select=role&limit=1`, { headers: h })
    .then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const [pr, rr, st] = await Promise.all([
    fetch(`${base}/rest/v1/room_participants?room_id=eq.${room}&user_id=eq.${uid}&left_at=is.null&select=role&limit=1`, { headers: h }),
    fetch(`${base}/rest/v1/voice_rooms?id=eq.${room}&ended_at=is.null&select=host_id&limit=1`, { headers: h }),
    staffReq,
  ]);
  const staff = Array.isArray(st) && st.length > 0;
  const part = (await pr.json())?.[0], vr = (await rr.json())?.[0];
  if (!vr) return json({ error: 'room_ended' }, 403);
  if (!part) return json({ error: 'not_in_room' }, 403);
  const role = vr.host_id === uid ? 'host' : (part.role === 'speaker' || part.role === 'host' ? part.role : 'listener');
  const ttl = 7200, now = Math.floor(Date.now() / 1000);
  return json({ pass: await sign({ sub: uid, room, role, ...(staff ? { staff: true } : {}), iat: now, exp: now + ttl }, secret), role, staff, expires_in: ttl });
});
