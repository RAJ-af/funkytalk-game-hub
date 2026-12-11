# Gemini prompt: fix Stories + Notes UI (replaces the earlier Stories/Notes layout parts)

Problems seen on a real phone: (1) Messages tab has a "Notes & Stories PREVIEW" block with FAKE users (Sora, Minji, Lucas...) and a fake story viewer: delete all fake/demo data and every "PREVIEW" label. Nothing may be hard-coded. (2) On Home there is a lonely big "Your story" avatar and a floating "Add a note..." bubble, then a separate "Friends you follow" row: ugly and wasteful. (3) Every failure shows "Could not upload story right now".
Do not touch auth, chat, E2EE, voice code. Everything is live data from the hub (see stories-notes-android.md for events).

## Home: one row instead of two
Replace the "Your story" block + "Friends you follow" row with ONE horizontal LazyRow titled "Friends" (keep the "All offline / x online" chip):
- First item = me: my avatar 64dp, a small green "+" badge bottom-right (opens Create Story), my note bubble above the avatar (or a faint "Add a note..." bubble if none; tap opens the Share a Note sheet). Label "You".
- Then every person I follow (from the existing local follow list), online ones first, then people with unseen stories, then the rest.
- Each avatar 64dp: story ring = gradient (lime to orange) when `allSeen == false`, thin grey ring when seen, no ring when no story. Online green dot and the flag badge stay as now.
- Note bubble above an avatar only when that person has a note: max 2 lines, 11sp, rounded 14dp, translucent dark surface, small tail dot pointing to the avatar, emoji at the end. No bubble = no empty space (keep row height constant by reserving 28dp).
- Tap: has a story -> open viewer; no story -> open profile. Long-press my avatar: menu [Add story] [Edit note] [Delete note].
- Keep "Fun Jokes" bot item as is, first after me.

## Create Story sheet (keep the current look, fix behaviour)
Tabs Photo | Video | Text. Photo/Video: after pick, preview, caption, Share. Text: the 10 gradient presets, up to 200 chars.
Upload = `story:upload_url` -> HTTP PUT to `putUrl` with the exact `Content-Type` header -> `story:post`. Show a determinate progress bar on the Share button. Map every failure to a specific friendly message (localized):
- `media_not_configured` -> hide Photo/Video tabs, keep Text, small note "Photo stories are coming soon".
- `too_large` -> "This file is too big (max 6 MB photo, 30 MB video)"; `too_many` -> "You have 10 active stories, delete one first"; `daily_limit` -> "Daily story limit reached".
- PUT failed / timeout / `upload_missing` -> "Upload failed. Check your connection" with a Retry button that reuses the same `id` only if the PUT had not succeeded, otherwise asks for a new `story:upload_url`.
- hub unavailable -> disable the + badge with "Back soon" (no error toast).
Log the real error code to Crashlytics non-fatal.

## Notes
Share a Note sheet is fine (60 chars, 6 emojis). After Share the bubble appears on my avatar at once (optimistic) and is confirmed by the ack. Show "Xh left" in the long-press menu.

## Story viewer (full screen)
Progress bars, tap right/left, hold to pause, swipe down to close, swipe sideways to next person, reactions row (6 emojis), "Send message" bar opens the existing E2EE DM with the story quoted. Own story: eye icon with `views`, bottom sheet viewers list, Delete. Others' stories: menu Report (existing `report_user`, put story id in the reason) and Block. No fake data anywhere.
