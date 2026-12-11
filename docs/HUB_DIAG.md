# 30-second check: is the Altare hub the NEW version?

Open in the phone browser: `http://sg-sgp02.altare.global:25783/stats`
Expected on the current build:
- `"version": 3` and `"features": ["games","carrom","rooms","vroom","spectate","stories","notes"]`
- `"media": true` only after the S3_* env vars are set (needed for photo/video stories)
- `"auth_fail": {"count": 0}`: if count > 0 look at `last`: `bad_signature` = GAME_HUB_SECRET differs between Supabase and Altare, `expired` = old token
- `"unsupported_events"`: if count > 0 the phone is sending an event this hub does not know (hub too old or app too new)
- `"connections_total"`: goes up by 1 every time the app connects. Tap a game in the app, reload: if it did not move, the phone never reached the hub (network / cleartext / URL).
If `version` is missing, the old image is still running: push the repo (GitHub Action builds the image), then in Altare redeploy/update the image (a plain Restart may keep the old one).
