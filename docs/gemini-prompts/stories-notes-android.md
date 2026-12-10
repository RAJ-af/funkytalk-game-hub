# Gemini prompt: Stories + Notes (uses the same Socket.IO hub as Games)

Prerequisite: `GameHubRepository` from games-hub-android.md (token, connect, reconnect). Reuse that single socket. Do not touch auth, chat or E2EE code. All strings via the localization files.

## Data
- "People I follow" = the local follow list the app already has (followers table). Always include my own uid so my story shows.
- `feed:get {uids}` (chunks of max 300) returns `{authors:[{uid,name,avatar,allSeen,latest,items:[{id,type,url,text,bg,caption,ts,exp,seen,reactions,mine,views?}]}], notes:[{uid,name,avatar,text,emoji,ts,exp}]}`. Already sorted: unseen first.
- After `hub:ready` (also after every reconnect): call `feed:subscribe {uids}` then `feed:get`. On `feed:update {uid, kind}`: re-fetch just that uid with `feed:get {uids:[uid]}` and merge.
- Never show anything after `exp` (compare with local clock corrected by `serverNow` from `feed:get`).

## UI
1. Top of Home: a horizontal row. First item = "Your story" (+ button if none). Then followed people who have stories: avatar with a gradient ring when unseen, grey ring when `allSeen`. Above each avatar show their Note as a small speech bubble (max 2 lines, emoji at the end). Tap bubble = nothing; tap avatar = open story viewer.
2. Add note: tap my bubble -> bottom sheet, 60-char input with counter, optional emoji picker (❤️ 😂 🔥 😮 😭 👏), Share -> `note:set`. Existing note shows Delete -> `note:clear`. Note disappears after 24h (show "Xh left").
3. Create story (+ button): choose Camera / Gallery / Text.
   - Image: compress to max 1080 px, JPEG quality 80 (target under 500 KB). Video: max 15 s, 720p, under 25 MB. Show a preview + optional caption (140 chars).
   - Post flow: `story:upload_url {type, mime, size}` -> HTTP PUT the file bytes to `putUrl` with header `Content-Type` exactly as given in `headers` (no other auth header) -> `story:post {id, caption}`. Show progress; on `too_large`/`too_many`/`daily_limit` show a friendly message. If `media_not_configured`: hide Camera/Gallery, keep Text.
   - Text: full-screen colour (10 gradient presets, index = `bg`), type up to 200 chars -> `story:post {type:'text', text, bg}`.
4. Story viewer (full screen): progress bars on top (image/text = 5 s, video = its length), tap right/left = next/previous, long-press = pause, swipe down = close, swipe to next person. Call `story:view {uid,id}` when an item opens. Preload the next image/video (Coil / Media3 ExoPlayer, CDN url).
   - Bottom bar: "Send message" field -> opens the existing E2EE DM with that person with the story quoted inside the encrypted payload (reply_to). Quick reactions row ❤️ 😂 🔥 😮 😭 👏 -> `story:react`, show my choice from `mine`.
   - Own story: shows eye icon with `views`; tap -> bottom sheet from `story:viewers` (avatar, name, reaction). Menu: Delete -> `story:delete`.
   - Menu on others' stories: Report (use the existing `report_user` RPC, put the story `id` in the reason) and Block (existing block flow).
5. Listen `story:reacted` (I am the author): show a small toast "<name> reacted ❤️" and an in-app notification badge only (no push).
6. Empty/error states: offline -> show cached rows greyed out and retry on reconnect. No Supabase calls for any of this.
