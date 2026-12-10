# Gemini prompt: when the hub is down, users must never feel a bug

Applies to Games, Stories and Notes (all use the Altare hub). Do not touch auth, chat, E2EE, voice code.

Rules:
1. Single source of truth = a `HubAvailability` state: Available / Unavailable. UI reads only this.
2. Unavailable when ANY of: app flag `games_hub_enabled == false` (from the existing app flags fetch), `game-token` returns 403 `games_disabled` / 503 / network error, socket `connect_error` (not `expired`) 3 times in a row, or `hub:shutdown` received.
3. When Unavailable:
   - Games tab and the "Play" entry points: hidden (or a calm greyed card "Games are taking a short break"). No error dialog, no toast, no snackbar, no red text, no crash logs shown to the user.
   - Stories row and Notes bubbles: keep the last cached rows visible but without the live ring/animation; "Add story" and "Add note" buttons disabled with a small "Back soon" label. Never show a spinner that never ends. Viewing an already loaded image story from the CDN may continue.
   - If the user is inside a game when it goes Unavailable: show one calm full-screen message "Connection lost, trying to reconnect..." with a Leave button. After 60 s with no reconnect, go back to the Games lobby quietly.
4. Reconnect quietly in the background: exponential backoff 2 s -> 4 -> 8 -> ... capped at 60 s, only while the app is in the foreground, with jitter. Stop when backgrounded. On foreground, try once immediately.
5. Recover: when connect succeeds, or when the app flags refresh shows `games_hub_enabled == true` again, flip to Available, call `feed:subscribe` + `feed:get`, and restore the UI. No "we are back" popup.
6. App flags refresh: re-read flags on app foreground and every 10 minutes while the app is open (a single existing flags call, no extra polling elsewhere).
7. Never block the rest of the app (chat, voice rooms, profile) on the hub. All hub calls have a 8 s timeout and are cancelled when the screen closes. All errors from hub acks are mapped to friendly text via the localization files; unknown errors show nothing.
8. Logging: log hub errors to Logcat/Crashlytics non-fatal only.
