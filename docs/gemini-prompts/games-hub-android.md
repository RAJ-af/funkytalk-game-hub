# Gemini prompt: Games tab (Socket.IO hub client)

Add a Games tab to FunkyTalk. Do not touch auth, chat or E2EE code.

1. Dependency: `io.socket:socket.io-client:2.1.0` (Socket.IO v4 protocol).
2. `GameHubRepository`:
   - `fetchToken()`: call Edge Function `game-token` with the existing Supabase session (same way other Edge Functions are called). Response `{token, expires_in, url}`. Errors `games_disabled` (403) means hide the Games tab. Cache token; refresh when less than 5 min left.
   - Connect with `IO.Options { transports = arrayOf("websocket"); auth = mapOf("token" to token); reconnection = true; reconnectionDelay = 1000; reconnectionDelayMax = 5000 }`.
   - On `hub:ready`: if `resumed != null` jump straight into that game screen. On `hub:kicked`: show "Logged in elsewhere". On `hub:shutdown`: show "Games restarting, back in a minute".
   - On `connect_error` containing `expired`: fetch a new token and reconnect.
3. Emit with ack, every call returns `{ok:Boolean, error?:String}`. Events: `quick:join {game}`, `quick:cancel`, `room:create {game,max}`, `room:join {code}`, `room:leave`, `room:start`, `game:act {action}`, `room:emote {e}` where e is one of: 👏 😂 🔥 😮 😭 👍 ❤️ GG.
4. Listen: `room:update`, `game:state`, `game:over`, `match:found`, `room:emote`, `room:closed`.
5. Games (render only what the server sends; the server is the referee):
   - `xo`: state `{board[9] with null/0/1, turn, over, winner, line}`. Action `{type:"place",cell}`.
   - `snakes`: state `{n,pos[],turn,dice,last,over,winner}`. Action `{type:"roll"}`. Animate `last.from -> last.to` (snake/ladder in `last.via`).
   - `ludo`: state `{n,colors[],tokens[seat][4],turn,phase,dice,legal[],last,over,winner}`. Token value -1 base, 0..51 track, 52..56 home column, 57 finished. Track cell = `(colors[seat]*13 + s) % 52`. When `phase=="roll"` and it is my turn show a Roll button; when `phase=="move"` highlight tokens in `legal` and send `{type:"move",token}`.
6. Turn timer: use `deadline - serverNow` from `game:state` for the countdown ring.
7. Lobby: Quick Match button per game, Create Room (shows 5-letter code + share), Join by code, player list from `room:update`, host sees Start; after `game:over` the host sees "Play again" (= `room:start`).
8. Players' name/avatar/level come from `room:update.players[]`. Never send or show email.
9. All strings through the existing localization files; no hard-coded text.

## Important: the hub URL is plain http (Altare gives host:port, no TLS yet)
- The `url` from `game-token` is `http://sg-sgp02.altare.global:25783`. Pass it to `IO.socket(url, options)` as is (the client upgrades to a WebSocket itself).
- Android blocks cleartext by default. Add `res/xml/network_security_config.xml` that allows cleartext ONLY for this host (`<domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">sg-sgp02.altare.global</domain></domain-config>`, base-config stays cleartext=false) and reference it with `android:networkSecurityConfig` in the manifest.
- Never take the url from a hard-coded constant: always use the `url` field returned by `game-token`, so we can move to a `wss://` domain later without an app update.
- Do not send anything private over this connection. It only carries game moves and the public profile card.
