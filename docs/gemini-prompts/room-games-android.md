# Gemini prompt: board games INSIDE the voice room (Yeetalk style) - replaces the idea of a separate Games tab for room play

Context: the voice room screen already has a top bar (back, title, ID, members), big speaker seats, chat messages, a bottom bar (Say something, mic, chat, emoji, list, gift) and a "Party Games" bottom sheet (Number Guess, Fruit Slice, Emoji Song Guess ... read from `room_game_types`, host-only Start, flag `room_games_enabled`). Do NOT touch auth, chat, E2EE, or the voice/Agora/Zego/Daily code. Voice must keep running exactly as now while a game is open.
The Play Lounge tab stays for quick match, but its board composables must be REUSED here (refactor Ludo, Carrom, Snakes, XO boards into reusable composables that take a `GameUiState` and callbacks). No duplicated board code.

## 1. Party Games sheet
- New `room_game_types` rows with `mode = 'hub'`: keys `hub_ludo`, `hub_carrom`, `hub_snakes`, `hub_xo` (enabled=false in DB until we release). Show them under a header "Board games" in the SAME sheet, same card style, host-only Start. Other modes keep their current behaviour.
- Show hub rows only when app flag `games_hub_enabled == true` AND `HubAvailability == Available` (see hub-down-graceful). Otherwise hide them silently.
- Start (host): Ludo and Snakes ask players count (2/3/4 chips), Carrom and XO are 2 players. Then `room:create {game:'ludo'|'carrom'|'snakes'|'xo', max, link: <voiceRoomId>}`. The game id is the key without `hub_`. Never call `start_room_game` for hub rows.

## 2. Hub link for the room (silent, never blocks joining the voice room)
- When I enter a voice room: call Edge Function `game-room-pass` with `{room_id}` (normal Supabase session). Response `{pass, role, expires_in}`. Then socket `vroom:watch {pass}` -> `{ok, game}` where `game` is the open game (or null).
- Refresh the pass and call `vroom:watch` again when my role changes (listener/speaker/host), 10 minutes before expiry, and after every socket reconnect (`hub:ready`).
- When I leave the voice room or it ends: `vroom:unwatch {room: roomId}`.
- Listen to `vroom:game`: payload `{link, code, game, status:'lobby'|'playing'|'ended', hostUid, hostName, max, spectators, players:[{uid,name,avatar,seat}]}` or `{link, closed:true}`. Keep it in `RoomGameState`. If `game` is not null in the watch response, treat it the same way.

## 3. Banner (everyone in the room)
A rounded chip pinned just above the bottom bar, only when a game is open: game icon, "Ludo - 2/4 players" (or "Ludo - playing - 12 watching"), and buttons [Join] [Watch]. Join is disabled when full or already started; started games only show [Watch]. Tap Join -> `room:join {code}`; Watch -> `room:spectate {code}`. Errors: `not_in_voice_room` -> refresh pass, `vroom:watch`, retry once; `room_full` -> offer Watch; `already_started` -> offer Watch. The host sees "Your game" and [Open].

## 4. Game stage (players, host and spectators)
Open as an in-room layout, not a new screen, so voice and chat stay:
- Top bar of the room unchanged.
- Speaker seats shrink to a horizontal strip of 44dp avatars with animated speaking rings and mute badges (replacing the big seat grid while the stage is open). Tap an avatar = existing profile sheet.
- Stage card: rounded 24dp, dark surface, 1dp border, full width minus 16dp padding, square (Carrom, Ludo, Snakes) or square (XO). The board fills it.
- Player cards: 2-player games = opponent card above the stage, my card below it. Ludo and Snakes = one card per colour at the corners of the stage. Card = avatar 40dp, name, level, coloured turn ring with the countdown (`deadline - serverNow` from `game:state`), small "pocketed/tokens home" counters. Spectators see the same layout with no controls.
- Under the stage: spectator count chip, emote row (6 emotes via `room:emote`, floating animation above the sender's card), Minimize and Leave buttons.
- Below that: the last 3 room chat messages (translucent) and the normal bottom bar. Mic toggle, chat, emoji, gifts all keep working during a game. The game must never mute me or touch audio routing. Game sounds are low and have their own on/off in the stage menu.
- Minimize (also the system Back button): the stage collapses into a 64dp mini bar under the top bar (game icon, whose turn it is, countdown). Tap restores it. Back never leaves the voice room while a game is open; it minimizes first.

## 5. Lobby inside the stage (status = lobby)
Seat slots (2-4) with avatars of joined players and empty "Waiting..." slots. Host: [Start] (enabled when slots >= min players), [Close game] -> `room:close`. Others: [Leave seat] -> `room:leave`. Spectators can press [Take a seat] (`room:join`) while free.

## 6. Playing and finishing
- Reuse the reducers from Play Lounge: `game:state` -> board, `game:act` for moves (Ludo roll/move, Carrom shoot with frame replay, Snakes roll, XO place). Carrom details are in carrom-android.md.
- `game:over {winnerUid, ranking}`: winner overlay with confetti, XP toast if the app reports it. Host buttons [Play again] (`room:start`) and [Close] (`room:close`). Others see "Waiting for host".
- `room:closed` / `vroom:game {closed:true}` -> stage closes, banner disappears, no error text.
- If the host leaves the voice room the game closes by itself.

## 7. Errors and hub down
Follow hub-down-graceful: never a dialog or red text. If the hub is unavailable, hide hub rows and the banner. If it drops during a game show "Reconnecting..." on the stage card only, voice continues.
