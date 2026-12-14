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
