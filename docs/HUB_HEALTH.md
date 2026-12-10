# Hub health flag (no cron, no polling in Supabase)

exit1.dev (free) checks `https://<hub>/health` -> only when the status changes it calls the Edge Function `hub-health-webhook`
-> the function probes `/health` itself (down = 3 failed probes in a row, up = 1 good probe) -> sets `app_flags.games_hub_enabled`.
Normal uptime = zero Supabase load. Existing auth, chat, game-token, game-hub-report, game and social code are untouched.

Flags in `app_flags` (all keys today): `games_hub_enabled`, `games_hub_url`, `hub_health_auto` (new, default false) + the older chat/call/backup flags.
There is NO separate flag for Stories/Notes: they run on the same hub, so `games_hub_enabled` covers Games + Stories + Notes together.
`hub_health_auto=false` means the webhook never changes anything (safe until the Android tabs ship). Turn on later:
`update app_flags set value='true' where key='hub_health_auto';`

## Setup
1. Make a secret: `openssl rand -hex 24`. Supabase -> Edge Functions -> Secrets -> add `HEALTH_WEBHOOK_SECRET`.
2. exit1.dev: monitor type HTTP(S), URL `http://sg-sgp02.altare.global:25783/health`, expect status 200 (if it offers "response contains", use `"ok":true`).
3. exit1.dev webhook (notification channel): URL `https://dulpqochkxtamqztauea.supabase.co/functions/v1/hub-health-webhook?s=<HEALTH_WEBHOOK_SECRET>`, method POST (GET also works). If it lets you add headers, you can use `x-health-secret: <secret>` instead of `?s=`.
4. Make the webhook fire on BOTH down and recovered events (the body is ignored, so any payload format works).
5. Test: stop the app in Altare -> after the monitor alert, `select value from app_flags where key='games_hub_enabled'` becomes false -> Start the app -> true.
