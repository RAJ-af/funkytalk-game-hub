# FunkyTalk Game Hub (Altare + Socket.IO)

Games: **xo**, **snakes** (Snakes & Ladders), **ludo** (2-4 players), **carrom** (2 players, server-side physics). New game = one file in `src/games/` (see `src/games/index.js`).
All game state lives in RAM on Altare. Supabase is touched only (a) once an hour per user for the token and (b) in batches when matches finish.

## Flow
1. App calls Edge Function `game-token` (normal Supabase session). It returns `{token, url}`; token = 1 hour, public profile fields + block list only.
2. App connects: `io(url, { transports:['websocket'], auth:{ token } })`. The hub verifies the signature itself. No Supabase call.
3. Hub finishes a match -> queues it -> `game-hub-report` (shared secret) -> RPC `game_record_matches` -> XP (`game_play` 5, `game_win` 15, daily cap 10 each), `user_game_stats`.

## Setup (once)
1. Make a secret: `openssl rand -base64 36`
2. Supabase -> Edge Functions -> Secrets: add `GAME_HUB_SECRET` (same value as step 3).
3. Altare app env: `GAME_HUB_SECRET`, `REPORT_URL=https://dulpqochkxtamqztauea.supabase.co/functions/v1/game-hub-report`, `DATA_DIR=<Altare data folder path>`, `PORT=3000`.
4. Push repo to GitHub -> Action builds `ghcr.io/<owner>/funkytalk-game-hub:latest` (set the package to Public, or use the "Private registry" toggle in Altare).
5. Altare -> New app -> Docker image -> that image. Check `https://<altare-url>/health`.
6. Flip flags: `update app_flags set value='"https://<altare-url>"' where key='games_hub_url'; update app_flags set value='true' where key='games_hub_enabled';`

Stories and Notes also run on this hub: see `docs/STORIES_NOTES.md` (extra env vars `S3_*`, `MEDIA_PUBLIC_BASE`).

## Events (client -> server, all with ack `{ok, error?}`)
`quick:join {game}` `quick:cancel` `room:create {game,max?}` `room:join {code}` `room:leave` `room:start` (host; also rematch) `game:act {action}` `room:emote {e}`
Actions: carrom `{type:'shoot', x:210-790, angle:-1.4..1.4, power:0-1}` / xo `{type:'place',cell:0-8}` / snakes `{type:'roll'}` / ludo `{type:'roll'}` then `{type:'move',token:0-3}` (auto-played when only one move exists).

## Events (server -> client)
`hub:ready {serverNow,games,resumed}` `room:update` `game:state {state,turnSeat,deadline,serverNow}` `game:over {winnerUid,ranking}` `match:found {code}` `room:emote` `room:closed {reason}` `hub:kicked` `hub:shutdown`
Use `deadline - serverNow` for the turn countdown (do not trust the phone clock).

## Rules baked in
Server rolls dice (crypto). Turn timers (xo 15s, snakes 12s, ludo 20s): auto-play; 3 timeouts in a row = forfeit. Disconnect: 60s to come back, state is restored (also after a hub restart). One login per user (new login kicks the old). Blocked users never share a room. Rate limit 15 events/s per socket.

## Capacity
Carrom: the server simulates each shot (about 3 ms CPU, about 3 KB of frames sent to both players). Match XP uses game name `carrom` (migration applied).

`npm run loadtest` (N=500, mixed XO/Ludo/Snakes/Carrom bots playing non-stop on a shared 1-core box, 75 carrom matches shooting every 2.5-4 s): ack p95 8 ms, about 1,000 actions/s, 2,462 matches reported, server CPU max 40%, RAM 141 MB. Real players act roughly once every 3-5 s, so 500 humans is about 100-170 actions/s.

## Deploy rule
A redeploy takes the app offline for a moment. Rooms are restored from `DATA_DIR`, but deploy when few games are running.

## Games inside voice rooms (Yeetalk style)
Edge Function `game-room-pass` (verify_jwt) returns a 2-hour signed pass `{sub, room, role}` only if the caller is currently in that voice room. The hub verifies it locally:
`vroom:watch {pass}` (join the room's banner channel) / `vroom:unwatch {room}`. Then `room:create {game, max, link: roomId}` (host only), `room:join`, `room:spectate {code}` (up to 100 watchers, cannot play, can emote), `room:close` (host).
Everyone watching gets `vroom:game {link, code, game, status, hostName, players, spectators}` (or `{closed:true}`) for the banner. Not in the voice room = `not_in_voice_room`.
DB: `room_game_types` rows `hub_ludo`, `hub_carrom`, `hub_snakes`, `hub_xo` (mode 'hub', enabled=false). Enable when the app is ready: `update room_game_types set enabled = true where mode = 'hub';`
Gemini prompts: `room-games-android.md`, `stories-notes-ui-fix-android.md`.

## Practice bots (hub version 4)
Host in a lobby sends `room:add_bot` (and `room:remove_bot`). The bot plays with the same legal actions as a human (XO blocks and wins, Ludo prefers captures and finishing, Carrom aims at its own coins, Snakes just rolls). Games with a bot never report a match, so no XP. Lets one person test or play alone.
Story upload: `story:upload_url` accepts type `image|video|photo` (or none), fixes `image/jpg`, and returns `unsupported_format` / `bad_type` with `got` and `allowed` so the client can log exactly what was wrong.
