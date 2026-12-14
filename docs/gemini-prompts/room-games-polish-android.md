# Gemini prompt: room game stage polish and practice bot (small, concrete)

Hub is now version 4 and `hub:hello` features contains `bots`. Do not touch auth, chat, E2EE, voice code.

1. Lobby is too tall and empty. In status `lobby` the stage card must wrap its content (about 280 dp: header, seat slots, buttons). The big square board only appears when status is `playing` or `ended`.
2. Add a button "Play with bot" under the seat slots, visible to the host in the lobby when a slot is free and the hub features contain `bots`. It calls `room:add_bot` (no payload). The bot appears in `room:update.players` with `bot: true`: show a robot icon avatar (no photo), name "Practice Bot" and a small "Practice" chip. A bot counts as a player, so Start becomes enabled. A long-press or small x on the bot slot calls `room:remove_bot`.
3. Games against a bot give no XP or leaderboard points: show a one-line note "Practice game: no XP" under the stage header when any player has `bot: true`.
4. After `game:over`, host buttons: Play again (`room:start`, keeps the bot) and Close (`room:close`).
5. Errors from `room:add_bot`: `room_full`, `not_lobby`, `not_host` -> ignore silently (button state refreshes from the next `room:update`).
6. Acceptance with ONE phone: open a room, start Tic-Tac-Toe, tap Play with bot, Start, play to the end, then Play again; repeat with Ludo, Snakes, Carrom.
