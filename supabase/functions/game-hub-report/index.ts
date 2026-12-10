// Called only by the Altare game hub (shared secret, not a user JWT, so verify_jwt is off).
// Receives finished matches in batches and writes them with game_record_matches (idempotent).
const CORS = { 'content-type': 'application/json' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: CORS });
function same(a: string, b: string) { // constant-time compare
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length; for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const secret = Deno.env.get('GAME_HUB_SECRET');
  if (!secret || secret.length < 24) return json({ error: 'hub_not_configured' }, 503);
  if (!same(req.headers.get('x-game-secret') || '', secret)) return json({ error: 'unauthorized' }, 401);
  const raw = await req.text();
  if (raw.length > 300_000) return json({ error: 'too_large' }, 413);
  let body: any; try { body = JSON.parse(raw); } catch { return json({ error: 'bad_json' }, 400); }
  if (!Array.isArray(body?.matches) || body.matches.length === 0 || body.matches.length > 50) return json({ error: 'bad_batch' }, 400);
  const base = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const r = await fetch(`${base}/rest/v1/rpc/game_record_matches`, { method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ p_matches: body.matches }) });
  if (!r.ok) return json({ error: 'db_failed' }, 502);
  return json(await r.json());
});
