# Deploy the hub update (3 minutes) and verify it

Your diagnostic report shows `hello_version 3`: the OLD hub is still running. Every fix since then (story upload, practice bots, note field names, reject diagnostics) is in the NEW code and does nothing until it runs on Altare.

1. GitHub: open your repo -> `game-hub` folder -> upload/replace every file from the zip's `game-hub/` (keep the folder structure) -> Commit to main.
2. GitHub -> Actions: wait for the green tick on "game-hub". Open that run and copy the commit SHA (40 letters/digits; also shown next to the run title).
   If the run is red, send me a screenshot of the failing step.
3. Altare -> your app -> Settings -> change the image to `ghcr.io/raj-af/funkytalk-game-hub:<THE SHA>` -> Check -> save -> Restart.
   (A new tag forces a fresh download. `:latest` and plain Restart keep the old copy.)
4. Phone browser: `http://sg-sgp02.altare.global:25783/stats` must show `"version": 4` and `"bots"` inside `features`.
5. In the app: Hub status -> Reconnect -> `hello_version` must say v4.
Then try again. If something is still rejected, open `/stats` and read `recent_rejects`: it lists the last calls the hub refused, with the exact event, error and the SHAPE of what the app sent (field names, mime, type). Send me that.

## New in 4.2: two links that explain everything (no server logs needed)
- `http://sg-sgp02.altare.global:25783/selftest/media`  -> writes, reads and deletes a tiny test file in your bucket and tells you in plain words what is wrong (wrong keys, token without write permission, bucket not public, wrong endpoint). Open it once after every change of S3_* settings.
- `http://sg-sgp02.altare.global:25783/`  -> same as /stats. New fields: `put_reports` (what the phone reports when its direct upload to the bucket fails) and `recent_rejects`.
Why the hub log is silent: the phone uploads photos straight to Cloudflare. The hub only signs the URL, so it never sees that upload. That is exactly what `put_reports` is for.

## Build 4.3 (2026-12-21)
After pushing, use the new commit SHA as the image tag in Altare and open /stats: "build": "4.3" means the new hub runs. Logs appear in the Altare Logs panel (see docs/HUB_LOGS.md); set env LOG_LEVEL=debug while testing.

Room songs (build 4.4): set env SONG_URL_PREFIX in Altare, see docs/ROOM_SONGS.md.
