# Hub logs (Altare "Logs" panel) - build 4.3

Save as `docs/HUB_LOGS.md`. The hub prints one plain line per event to stdout, so everything shows in Altare > your app > Logs.
No tokens are ever printed; user ids are shortened to 8 characters.

| line | meaning |
|---|---|
| `INFO connect uid=ab12cd34 online=3 resumed=-` | a phone connected (resumed = room code if it re-entered a running game) |
| `INFO disconnect uid=... reason=transport close` | a phone left (reason from Socket.IO) |
| `INFO room:create / room:join / room:start ... ok room=K7M2P` | room events |
| `WARN reject ev=game:act error=bad_action uid=... action={foo}` | a call was refused; for game:act the keys and `type` of what the phone sent are shown |
| `WARN slow_call ev=... ms=... uid=...` | a call took more than 250 ms to answer (a hub-side delay) |
| `WARN rate_limited ...`, `WARN auth_fail reason=...`, `WARN server_full` | refused connections / too many calls |
| `ERROR handler_error ev=... <stack>` | a bug inside the hub |
| `ERROR uncaught ...` | the hub is about to restart |
| `INFO hb online=.. rooms=.. playing=.. rss=..MB cpu=..% acts=.. rejects=.. slow=..` | heartbeat every minute while anyone is online (every 10 min when idle) |

Repeated lines are limited (10 to 20 per minute per kind); the rest are counted: `reject:bad_action: 42 more lines suppressed`.

## Levels
Env var `LOG_LEVEL` in Altare: `error`, `warn`, `info` (default), `debug`.
`debug` also prints every accepted `game:act` (`DEBUG act uid=... ok action={type type=roll} ms=3`). Use it while testing, then set it back to `info`.

## Also in /stats
`build`, `log_level`, `acts` (game actions seen), `slow_calls`, and `recent_rejects[].payload.action` now looks like `object{type,token type=MOVE}` (keys + the `type` value) instead of just `object`.

## Deploy
Push `game-hub` to GitHub, use the new commit SHA as the image tag in Altare, then open `/stats`: `"build": "4.3"` means the new hub runs.
