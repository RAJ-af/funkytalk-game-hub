# Gemini prompt: Stories + Notes, production grade (ready-made Compose code, wire it, do not redesign it)

I am out of time for iterations. The visuals, gestures and upload logic are ALREADY WRITTEN in `android-kit/stories/*.kt` (StoryModels, StoriesRow, StoryViewer, StoryUploader). Copy them into the app (change the package line), make them compile, and wire them. Do NOT restyle them, do NOT rewrite them, do NOT add fake or demo data anywhere. Do not touch auth, chat, E2EE, voice code. Reference picture: the mock I screenshot.

## Dependencies (add if missing)
`io.coil-kt:coil-compose` (2.x), `androidx.media3:media3-exoplayer` and `media3-ui`, `com.squareup.okhttp3:okhttp`, `androidx.compose.material:material-icons-core`, Compose foundation with Pager. If an API name differs in our versions, fix the call, keep the look.

## What was wrong and the rule that fixes it
1. A story ring around our decorated avatars (frames, flags, level badges) gets cut or clashes. So the stories row uses PLAIN circular photos with the ring drawn outside. Never put an avatar frame, flag or level on a story tile. Our decorated avatars stay only in the Friends row and rooms, with no story ring.
2. The Home screen is too bulky. Final Home order: greeting, Leaderboard/Spin chips, StoriesRow (104 dp, no header), Today's missions and Season cards merged into ONE compact 64 dp strip (title, progress bar, "1 ready" chip; tap opens the existing screens), Friends row with 56 dp avatars (keep frames and flags, remove their old ring borders and the old "Your story" block), search, language chips, rooms list. No other new blocks.
3. Upload failed with `bad_type`: the hub wants `type` = "image" or "video" and a real mime. `StoryUploader.prepare()` always converts photos to JPEG (`image/jpeg`) and only passes mp4/webm/3gp videos. Use it exactly as in its header comment. The hub now also tolerates "photo" and `image/jpg`, but send the right values anyway.

## Wiring
- Data: `feed:get {uids}` (people I follow + me, chunks of 300) -> StoryAuthor list and notes. `feed:subscribe` with the same uids; on `feed:update {uid, kind}` re-fetch only that uid. Re-subscribe on every `hub:ready`.
- Tiles for StoriesRow: me first (always shown; `hasStory` = I have an active story; note from my note), then everyone with a story or a note, unseen first. Never show people with neither.
- `onOpen(tile)`: tile.hasStory -> open StoryViewer at that author (viewer list = authors that have stories, me first, then unseen first). Otherwise open their profile. `onAddStory` -> Create Story sheet. `onEditNote` -> the existing Share a Note sheet.
- StoryViewer inside a full-screen `Dialog(properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false))`.
  - `onSeen` -> `story:view {uid, id}` (fire and forget) and mark the item seen locally.
  - `onReact` -> `story:react {uid, id, e}`; set `mine` locally.
  - `onReply` -> send an E2EE DM to that person with the story quoted inside the encrypted payload (reply_to), then a small "Sent" confirmation. No hub call.
  - `onShowViewers` -> bottom sheet from `story:viewers {id}` (avatar, name, time, reaction).
  - `onDelete` -> `story:delete {id}` then refresh. `onReport` -> existing `report_user` flow with the story id in the reason.
- Profile screen: if that user has an active story, draw the same ring OUTSIDE the existing frame (add 5 dp padding around the framed avatar) and open the viewer on tap.
- Create Story sheet (keep our current sheet, fix behaviour): tabs Photo | Video | Text. Photo/Video: system picker -> `StoryUploader.prepare` -> preview -> caption (140) -> Share: `story:upload_url` -> `put` with progress bar on the Share button -> `story:post {id, caption}` -> close sheet, row refreshes. Video max 15 s (check duration with MediaMetadataRetriever, otherwise "Videos can be up to 15 seconds"). Text: 10 gradient swatches (same list as `StoryStyle.gradients`), 200 chars, `story:post {type:'text', text, bg}`.
- Every failure shows the exact message from `storyErrorMessage(code)` inline under the preview (localize it), with Retry. Never the generic "Could not upload story right now". Log the raw code to Crashlytics non-fatal.
- Offline or hub not Ready (see hub-reliability): the sheet still opens; text stories and notes go to the local outbox and send when connected; photo/video wait with "Waiting for connection...".

## Acceptance (screenshots)
1. Home shows the compact stories row, my tile with "+" and a "Note..." bubble; nothing overlaps, no PREVIEW or fake users anywhere.
2. Post a text story: my ring turns lime, tapping my tile opens the viewer with progress bar, "Your story", and a views button.
3. Post a photo and a short video from the gallery: progress bar, then they appear in the viewer (video auto-plays and advances).
4. A second account sees the ring and note bubble; viewer opens at the first unseen item; reactions and reply work.
5. Airplane mode: note and text story show "will post when connected" and post after reconnect.
