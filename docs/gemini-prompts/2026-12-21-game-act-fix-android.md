# Games: dice / tap not registering (game:act) - Android fix

Save as `docs/gemini-prompts/2026-12-21-game-act-fix-android.md`.

## What the hub showed
Hub `/stats` listed many `game:act` calls refused with `bad_action`, payload `{"action":"object"}`. So the phone sends `action` as an object, but the object has no valid `type` (wrong key or wrong value, for example a serialized Kotlin class or an upper-case enum name). Some refusals came in bursts about every 0.15 s: the app retries a refused call in a loop. Hub 4.3 now accepts common spellings, but the app must still send the exact format.

## Rules for you (Gemini)
- Do NOT touch anything unrelated to the game screens. App text English only.
- Audit first: find where `game:act` is emitted (Play Lounge and the voice-room game stage). Reply with the file names and the exact JSON that is sent today for Ludo roll, Ludo move, Snakes roll, XO place, Carrom shoot (print it with `Log.d("FT_HUB", ...)`).

## Exact format (build it by hand, do not serialize a Kotlin class or enum)
`game:act` payload is `{ "action": { "type": "<lowercase>", ... } }`
- Ludo roll: `{"action":{"type":"roll"}}`; Ludo move: `{"action":{"type":"move","token":0}}` (token 0..3, a number)
- Snakes: `{"action":{"type":"roll"}}`
- XO: `{"action":{"type":"place","cell":4}}` (cell 0..8, a number)
- Carrom: `{"action":{"type":"shoot","x":..,"angle":..,"power":..}}` (numbers)
Use `JSONObject().put("type","roll")`. If you use kotlinx.serialization, set the discriminator to `type` and `@SerialName("roll")`, and encode numbers as numbers.

## Behaviour
1. Every call uses an ack with a 4 s timeout. The ack is `{ok, error?, hint?, got?}`. Log it: `FT_HUB ack ev=game:act ms=.. ok=.. error=.. hint=.. got=..`.
2. NEVER retry a refused call (`ok:false`). `not_your_turn`, `bad_phase`, `illegal_move`, `not_playing`: ignore quietly, the next `game:state` fixes the screen. `bad_action`: log `hint` and `got`, show nothing scary (a small "Try again" toast at most).
3. Retry only when no ack arrived within 4 s: once, then call `hub:hello` and wait for `game:state` to resync.
4. Disable the dice button / token taps while a call is in flight (until the ack, max 4 s). This stops double taps.
5. The dice result and every board change come only from `game:state` (the server is the referee). A local "rolling" animation is fine, but do not show a number before the state arrives.
6. Show a thin "slow connection" hint if the ack takes more than 1.5 s. No raw error text on screen.

## Report back
Reply with: files changed, the exact JSON now sent for each action, one real log line for a roll with its ack ms, what you did NOT test.
