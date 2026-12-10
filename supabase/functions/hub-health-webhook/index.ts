// Trigger endpoint for the uptime monitor (exit1.dev, UptimeRobot, anything that can call a URL).
// The monitor only says "something changed". We do not trust its payload: we probe the hub's /health
// ourselves and set games_hub_enabled from what we see. So a leaked secret can only make us re-check.
// Does nothing unless app_flags.hub_health_auto = true (checked inside the RPC).
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
function same(a: string, b: string) { // constant-time compare
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length; for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function healthy(base: string): Promise<boolean> {
  // "down" needs 3 failed probes in a row (about 15 s), "up" needs one good probe.
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`${base.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(5000) });
      if (r.ok && (await r.json())?.ok === true) return true;
    } catch { /* try again */ }
    if (i < 2) await sleep(1500);
  }
  return false;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST' && req.method !== 'GET') return json({ error: 'method' }, 405);
  const secret = Deno.env.get('HEALTH_WEBHOOK_SECRET');
  if (!secret || secret.length < 24) return json({ error: 'not_configured' }, 503);
  const given = req.headers.get('x-health-secret') || new URL(req.url).searchParams.get('s') || '';
  if (!same(given, secret)) return json({ error: 'unauthorized' }, 401);

  let hint = ''; try { hint = (await req.text()).slice(0, 200); } catch { /* no body */ }
  const base = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const h = { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' };

  const fr = await fetch(`${base}/rest/v1/app_flags?key=eq.games_hub_url&select=value`, { headers: h });
  const url = (await fr.json())?.[0]?.value;
  if (typeof url !== 'string' || !url.startsWith('http')) return json({ changed: false, reason: 'no_hub_url' });

  const up = await healthy(url);
  const r = await fetch(`${base}/rest/v1/rpc/set_hub_enabled_from_health`, { method: 'POST', headers: h, body: JSON.stringify({ p_enabled: up }) });
  if (!r.ok) return json({ error: 'db_failed' }, 502);
  const out = await r.json();
  console.log(JSON.stringify({ probe_up: up, ...out, monitor_said: hint }));
  return json({ probe_up: up, ...out });
});
