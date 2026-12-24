// Funkytalk - room-song: user song library on Cloudflare R2 + one-time hand-off of the current song to the Altare hub.
// verify_jwt = true. POST JSON, field `action`:
//   presign_upload { title, ext (mp3|m4a|ogg), size, duration_ms } -> { ok, song_id, put_url, put_headers, cdn_url, expires_in }
//   confirm_upload { song_id }                                      -> { ok, song }   (checks the file really is in R2)
//   list_library {}                                                 -> { ok, songs, limits }
//   delete_song { song_id }                                         -> { ok }
//   play_now | enqueue | stop { room_id, song_id? }                 -> { ok, state }  (room host or staff only)
// Live play/pause/seek/skip are NOT here: the host/staff app sends them over Socket.IO (song:control) to the hub.
// Secrets: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_BASE_URL, GAME_HUB_SECRET.
// The hub address comes from app_flags.games_hub_url.
import { presign } from "./sigv4.ts";

const PUT_EXPIRES = 600;
const UUID = /^[0-9a-f-]{36}$/i;
const STATUS = {
  feature_off: 403, bad_ext: 400, bad_size: 400, bad_duration: 400, library_full: 409, daily_limit: 429, not_found: 404,
  song_in_use: 409, not_allowed: 403, not_in_room: 403, room_ended: 410, song_not_found: 404, bad_action: 400,
};
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const fromB64Url = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(s.length + ((4 - (s.length % 4)) % 4), "=")), (c) => c.charCodeAt(0));

// verify_jwt=true means the gateway already checked the signature; we only read the claims.
function userFromAuth(req) {
  const h = req.headers.get("authorization") || "";
  const t = h.startsWith("Bearer ") ? h.slice(7) : "";
  try {
    const p = JSON.parse(new TextDecoder().decode(fromB64Url(t.split(".")[1])));
    if (p.role !== "authenticated" || !UUID.test(p.sub || "")) return null;
    return p.sub.toLowerCase();
  } catch { return null; }
}

function r2() {
  const e = (k) => Deno.env.get(k) || "";
  const a = e("R2_ACCOUNT_ID"), accessKey = e("R2_ACCESS_KEY_ID"), secretKey = e("R2_SECRET_ACCESS_KEY"), bucket = e("R2_BUCKET");
  const base = e("R2_PUBLIC_BASE_URL").replace(/\/+$/, "");
  if (!a || !accessKey || !secretKey || !bucket || !base) return null;
  return { host: `${a}.r2.cloudflarestorage.com`, accessKey, secretKey, bucket, base };
}
const signed = (cfg, method, key, extra = {}) =>
  presign({ method, host: cfg.host, path: `/${cfg.bucket}/${key}`, region: "auto", accessKey: cfg.accessKey, secretKey: cfg.secretKey, expires: 120, ...extra });

const svc = () => {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  return { base: Deno.env.get("SUPABASE_URL"), headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" } };
};
async function rpc(name, args) {
  const s = svc();
  const r = await fetch(`${s.base}/rest/v1/rpc/${name}`, { method: "POST", headers: s.headers, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`rpc_${name}_${r.status}`);
  return await r.json();
}
async function hubUrl() {
  const s = svc();
  const r = await fetch(`${s.base}/rest/v1/app_flags?key=eq.games_hub_url&select=value&limit=1`, { headers: s.headers });
  const v = r.ok ? (await r.json())?.[0]?.value : null;
  return typeof v === "string" && /^https?:\/\//.test(v) ? v.replace(/\/+$/, "") : null;
}
const fail = (r) => json(STATUS[r.error] || 400, r);

async function play(uid, body) {
  const room = String(body.room_id || "").toLowerCase();
  if (!UUID.test(room)) return json(400, { ok: false, error: "bad_room" });
  const song = body.action === "stop" ? null : String(body.song_id || "").toLowerCase();
  if (song !== null && !UUID.test(song)) return json(400, { ok: false, error: "bad_song" });
  const args = { p_user: uid, p_room_id: room, p_song_id: song, p_action: body.action };
  const chk = await rpc("song_room_play", { ...args, p_commit: false });
  if (!chk.ok) return fail(chk);
  const hub = await hubUrl(), secret = Deno.env.get("GAME_HUB_SECRET") || "";
  if (!hub || !secret) return json(503, { ok: false, error: "hub_not_configured" });
  let hr;
  try {
    hr = await fetch(`${hub}/internal/room-song`, {
      method: "POST", headers: { "content-type": "application/json", "x-hub-secret": secret },
      body: JSON.stringify(chk.payload), signal: AbortSignal.timeout(4000),
    });
  } catch { return json(502, { ok: false, error: "hub_unreachable" }); }
  const hj = await hr.json().catch(() => ({}));
  if (!hr.ok || !hj.ok) return json(502, { ok: false, error: "hub_refused", detail: hj.error || hr.status });
  await rpc("song_room_play", { ...args, p_commit: true });
  return json(200, { ok: true, state: hj.state || null });
}

async function handle(req) {
  if (req.method !== "POST") return json(405, { ok: false, error: "method_not_allowed" });
  const uid = userFromAuth(req);
  if (!uid) return json(401, { ok: false, error: "unauthorized" });
  let body;
  try { body = await req.json(); } catch { return json(400, { ok: false, error: "bad_json" }); }
  try {
    switch (body.action) {
      case "presign_upload": {
        const cfg = r2();
        if (!cfg) return json(503, { ok: false, error: "r2_not_configured" });
        const size = Number(body.size), dur = Number(body.duration_ms);
        const r = await rpc("song_reserve", {
          p_user: uid, p_title: String(body.title || ""), p_ext: String(body.ext || ""),
          p_size: Number.isFinite(size) ? Math.round(size) : null, p_duration_ms: Number.isFinite(dur) ? Math.round(dur) : null,
        });
        if (!r.ok) return fail(r);
        const put_url = await signed(cfg, "PUT", r.r2_key, { headers: { "content-length": String(Math.round(size)) } });
        return json(200, {
          ok: true, song_id: r.song_id, put_url, put_headers: { "Content-Length": String(Math.round(size)) },
          cdn_url: `${cfg.base}/${r.r2_key}`, expires_in: PUT_EXPIRES,
        });
      }
      case "confirm_upload": {
        const cfg = r2();
        if (!cfg) return json(503, { ok: false, error: "r2_not_configured" });
        const id = String(body.song_id || "").toLowerCase();
        if (!UUID.test(id)) return json(400, { ok: false, error: "bad_song" });
        const g = await rpc("song_get", { p_user: uid, p_song_id: id });
        if (!g.ok) return fail(g);
        if (g.status === "pending") {
          const head = await fetch(await signed(cfg, "HEAD", g.r2_key), { method: "HEAD" }).catch(() => null);
          if (!head || !head.ok) return json(409, { ok: false, error: "upload_missing" });
          if (Number(head.headers.get("content-length")) !== Number(g.size)) {
            await fetch(await signed(cfg, "DELETE", g.r2_key), { method: "DELETE" }).catch(() => null);
            await rpc("song_delete", { p_user: uid, p_song_id: id });
            return json(409, { ok: false, error: "size_mismatch" });
          }
        }
        const r = await rpc("song_confirm", { p_user: uid, p_song_id: id, p_public_url: `${cfg.base}/${g.r2_key}` });
        return r.ok ? json(200, r) : fail(r);
      }
      case "list_library":
        return json(200, await rpc("song_list", { p_user: uid }));
      case "delete_song": {
        const id = String(body.song_id || "").toLowerCase();
        if (!UUID.test(id)) return json(400, { ok: false, error: "bad_song" });
        const r = await rpc("song_delete", { p_user: uid, p_song_id: id });
        if (!r.ok) return fail(r);
        const cfg = r2();
        if (cfg) await fetch(await signed(cfg, "DELETE", r.r2_key), { method: "DELETE" }).catch((e) => console.error("room-song r2 delete", String(e)));
        return json(200, { ok: true });
      }
      case "play_now": case "enqueue": case "stop":
        return await play(uid, body);
      default:
        return json(400, { ok: false, error: "bad_action" });
    }
  } catch (e) {
    console.error("room-song", String((e && e.message) || e));
    return json(500, { ok: false, error: "server_error" });
  }
}

Deno.serve(handle);
