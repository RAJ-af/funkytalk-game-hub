# Gemini prompt: Carrom screen (same Socket.IO hub as the other games)

Add game id `carrom` to the Games tab (quick match, create room, join by code, same lobby as Ludo/XO). Do not touch auth, chat, E2EE, voice code. The server is the referee AND runs the physics: the phone only aims, sends one shot, then replays frames the server returns. Never simulate physics on the phone.

## Board and seats
- Board is 1000 x 1000 units, y grows downward. `state.cfg` gives: `coinR 21, strikerR 28, pocketR 48, baseY [865,135], xMin 210, xMax 790, maxAngle 1.4, frameHz 30`.
- Seat 0 = WHITE coins and shoots from the bottom (baseline y = 865). Seat 1 = BLACK coins and shoots from the top (y = 135). Coin ids: 0-8 white, 9-17 black, 18 = red queen. Body index 19 = striker.
- ALWAYS draw so that I am at the bottom: if my seat is 1, rotate every coordinate by 180 degrees (x' = 1000 - x, y' = 1000 - y) when drawing, and rotate the touch input back before sending. Pockets are the 4 corners.
- Draw the board in a square Canvas, scale = canvasSize / 1000. Wooden board, 4 corner pockets, centre circle, two baselines with end circles, the queen red, white and black coins, striker with a coloured ring.

## state (from `game:state`)
`{cfg, coins:[[id,colour,x,y],...] (only coins still on board; colour 0 white / 1 black / 2 queen), done:[[ids of white coins pocketed],[ids of black coins pocketed]], queen:{st:'board'|'pending'|'pocketed', by}, turn, shots, shotNo, last, over, winner}`
`last` (after every shot): `{seat, shotNo, x, angle, power, sy, frames, pockets:[{id,c,pocket,f}], strikerPocket, events:[...], continues}`.

## My turn: aim and shoot
1. Only when `turnSeat == mySeat` and no replay is running. Show the striker on my baseline; a slider or horizontal drag moves it, x clamped to [xMin, xMax]. If the server answers `blocked`, show "Move the striker a little" and let me choose another x.
2. Aim by dragging backwards from the striker (slingshot): show a dotted aim line forward and a power bar. In MY view (I am at the bottom) with drag vector from striker to finger (dx, dy): shot direction = opposite of the drag; `angle = atan2(dirX, -dirY)` clamped to +-1.4 rad (0 = straight at the opponent, positive = to my right). `power = clamp(dragLength / 260dp, 0, 1)`, ignore drags with power below 0.05.
3. On release send `game:act {action:{type:'shoot', x, angle, power}}` (x in board units from MY striker position, converted back from the rotated view if seat 1). Errors: `bad_shot` (ignore), `not_your_turn`.
4. Show the turn countdown ring from `deadline - serverNow` (25 s). On timeout the server shoots for me.

## Replaying a shot (both players)
- When `state.last.shotNo` is bigger than the last one I replayed, play it. If it is the same (after a reconnect) do NOT replay, just draw `state.coins`.
- `last.frames` = `[[f, [i, x, y, i, x, y, ...]], ...]`: at frame number f (30 frames per second, f starts at 1) body i is at (x/10, y/10) board units; only bodies that moved are listed; `x == -1` means that body left the board (pocketed). Keep the last known position of every body and interpolate linearly between frames. Before frame 1 the striker sits at `(last.x, last.sy)`.
- Play a small pocket animation and sound at `last.pockets[k].f` / `last.strikerPocket.f`. Light haptic on every pocket.
- Lock input during the replay (about 2-5 s). When it ends, snap every coin to `state.coins` (the final truth), then unlock if it is my turn.
- Show short toasts for `last.events`: `foul` "Striker pocketed: foul", `coin_returned` "A coin goes back to the centre", `queen_pending` "Queen taken: now cover it with one of your coins", `queen_covered` "Queen covered!", `queen_returned` "Queen goes back to the centre", `last_coin_returned` "Take the queen before your last coin". `continues == true` means the same player shoots again.

## HUD
Top: opponent name/avatar (from `room:update`), their pocketed coins as small discs from `done`; bottom: mine. Queen status chip (`queen.st`). Emotes row like the other games (`room:emote`). After `game:over` show Win/Lose, the pocketed count, and Play again (host: `room:start`).
Rules help sheet: pocket all 9 of your coins and the queen; the queen needs a cover coin; striker in a pocket = foul; take the queen before your last coin; own coin pocketed = shoot again.
