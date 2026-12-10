// Issues a 1-hour signed token for the Altare game hub. Public profile fields only:
// no email, no wallet, no chat keys. The hub verifies the signature locally (no Supabase call per join).
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, apikey, x-client-info', 'content-type': 'application/json' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: CORS });
const te = new TextEncoder();
const b64u = (x: string | ArrayBuffer) => {
  const bytes = typeof x === 'string' ? te.encode(x) : new Uint8Array(x);
  let s = ''; bytes.forEach((c) => (s += String.fromCharCode(c)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
async function sign(claims: Record<string, unknown>, secret: string) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64u(JSON.stringify({ aud: 'funkytalk-games', ...claims }));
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
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const secret = Deno.env.get('GAME_HUB_SECRET');
  if (!secret || secret.length < 24) return json({ error: 'hub_not_configured' }, 503);
  const uid = subOf(req);
  if (!uid) return json({ error: 'unauthorized' }, 401);
  const base = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const h = { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  const [fl, idr] = await Promise.all([
    fetch(`${base}/rest/v1/app_flags?key=in.(games_hub_enabled,games_hub_url)&select=key,value`, { headers: h }),
    fetch(`${base}/rest/v1/rpc/game_identity`, { method: 'POST', headers: h, body: JSON.stringify({ p_user: uid }) }),
  ]);
  const flags: Record<string, unknown> = {};
  for (const r of (await fl.json()) || []) flags[r.key] = r.value;
  if (flags.games_hub_enabled !== true) return json({ error: 'games_disabled' }, 403);
  const id = await idr.json();
  if (!id || id.ok !== true) return json({ error: id?.error || 'identity_failed' }, 403);
  const now = Math.floor(Date.now() / 1000), ttl = 3600;
  const token = await sign({ sub: id.uid, name: id.name, avatar: id.avatar, cc: id.cc, lvl: id.lvl, blk: id.blk, iat: now, exp: now + ttl }, secret);
  return json({ token, expires_in: ttl, url: flags.games_hub_url || '' });
});
