# Gemini prompt: make Games / Stories / Notes impossible to "do nothing" (taps must always respond)

Problem on a real phone: tapping Ludo/Carrom/Snakes/Tic-Tac-Toe in the room tools sheet, and tapping "You", the "+" badge or the Note bubble on Home, does NOTHING and shows nothing. That is a bug even when the server is down. Rules below are mandatory. Do not touch auth, chat, E2EE, voice code.

## 1. Connection state machine (one class `HubClient`, one source of truth)
States: `Idle -> Connecting -> Ready(features) | Legacy | Unavailable(reason)`.
1. Get a token (`game-token`), connect Socket.IO: `transports = arrayOf("websocket")`, `auth = mapOf("token" to token)`, `timeout = 10000`, `reconnection = true`.
2. On socket `connect` (NOT on the `hub:ready` event, you can miss it): emit `hub:hello {client:"android"}` with an ack and a 5 s timeout. Ack = `{ok, version, features:[...], games, resumed}`.
   - ack ok and version >= 3 -> `Ready(features)`.
   - no ack within 5 s, or `error == 'unsupported'`, or version < 3 -> `Legacy` (the server is an old build). Treat like Unavailable for room games, stories and notes, and show it in the Hub status screen.
   - `connect_error` -> `Unavailable(reason = full message text)`. Typical texts: `unauthorized:bad_signature` (secret mismatch), `unauthorized:expired` (refresh token and retry once), `server_full`, `websocket error` (network or cleartext blocked).
3. Feature gating: room games need `features` to contain `vroom` (and the game id, e.g. `carrom`); stories need `stories`; notes need `notes`. Missing feature = that feature shows the "starting up" state (section 3), never a dead button.
4. Android cleartext: the hub URL is `http://`. `network_security_config.xml` MUST allow cleartext for the host in `games_hub_url` (sg-sgp02.altare.global) and the manifest must reference it. If this is missing every connect fails silently.
5. Every emit goes through one helper `hubCall(event, payload, timeoutMs = 8000): Result` that ALWAYS returns: success, `Err(code)` from the ack, or `Err("timeout")`. Never wait forever, never swallow exceptions.
6. Reconnect with backoff 2 s, 4 s, 8 s ... max 60 s, with jitter, only while the app is in the foreground; try immediately when the app returns to the foreground. After reconnect re-run `hub:hello`, `vroom:watch`, `feed:subscribe`.

## 2. Tap rule: every tap shows a reaction within 300 ms
- Room tools sheet, game icon (Ludo/Carrom/Snakes/Tic-Tac-Toe):
  - not the host: show an inline message in the room "Only the host can start games" (small pill above the bottom bar, 3 s). Never nothing.
  - host: close the sheet, show an inline pill "Starting Ludo..." with a spinner, then `room:create {game, max, link: roomId}` via `hubCall`.
  - hub state not `Ready` or feature missing or `Err(timeout)`: replace the pill with "Games are waking up. Retry" (button) and retry silently in the background; no dialog, no red text. Map `not_in_voice_room` -> refresh the room pass, `vroom:watch`, retry once; `game_already_open` -> open that game (code in the ack).
- Home, "You" avatar, "+" badge, Note bubble: the Share a Note sheet and Create Story sheet ALWAYS open instantly, whatever the hub state.
  - Notes and text stories: Share is optimistic. Save to a local outbox (Room/DataStore) and send when `Ready`; show a small "Will post when connected" chip on the sheet result and on my avatar. Outbox items retry automatically on reconnect and are dropped after 24 h.
  - Photo/video stories: upload when `Ready`; if not ready, keep the picked file and show "Waiting for connection..." with Cancel. Never lose the draft.
- Friends row, tap an avatar: has a story -> open viewer (stories come from `feed:get`; while not ready show the last cached list); no story -> open profile.

## 3. "Starting up" UI (instead of errors)
A calm inline card or pill: small spinner + text ("Games are starting up", "Stories will be back in a moment") + Retry. It auto-disappears when the state becomes `Ready`. Never a dialog, a toast with technical words, or red text. The rest of the app (chat, voice rooms, profile) must work 100% while the hub is down or old.

## 4. Hub status screen (debug aid, so we can see the truth)
Profile > Settings > Developer > "Hub status" (visible in debug builds and for staff roles). Show, live:
- app flags: `games_hub_enabled`, `games_hub_url`, `room_games_enabled`;
- last `game-token` result (HTTP code, ms) and last `game-room-pass` result (HTTP code, role);
- socket state, the FULL text of the last `connect_error`, `hub:hello` payload (version, features), ping latency;
- the last 30 hub calls: time, event, payload size, result (ok / error code / timeout), ms;
- buttons: Reconnect, Copy report (plain text of everything above).
Log every hub failure to Logcat with tag `Hub` and as a non-fatal to Crashlytics.

## 5. Acceptance (I will check each with screenshots)
1. Hub status shows `version 3` and the feature list. 2. Tap Ludo as host: board lobby opens in the room, banner shows for a second phone. 3. Second phone taps Watch and sees the board; Join takes a seat. 4. Tap "You" on Home: note sheet opens at once; Share with airplane mode on shows "Will post when connected"; turning airplane mode off posts it. 5. Stop the hub: Games show "starting up" cards, nothing crashes, voice keeps working. 6. Tap a game as a non-host: you see "Only the host can start games".
