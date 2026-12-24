# Room songs (upload your own music, everyone in the voice room hears it in sync) - Android

Save as `docs/gemini-prompts/2026-12-22-room-songs-android.md`. Design source: `Room_Song_Sync_Spec.md`. Backend notes: `docs/ROOM_SONGS.md`.
Everything the server needs is LIVE: Edge Function `room-song`, hub build 4.4 (after you redeploy it), flag `room_songs_enabled`.

## Rules for you (Gemini)
- Do NOT break voice rooms, calls, screen share or games. Songs must never interrupt or crash them: a song error is only a small toast.
- App text English only. Minimal, calm UI (like the rest of the room). Never log signed URLs (they contain a signature).
- Audit first (reply before coding): where the room screen, the hub socket (`vroom:watch`), the `game-room-pass` call and the audio/voice code live; how Media3 is set up today (if at all).

## 1. Song library (per user) - Edge Function `room-song`
POST `{SUPABASE_URL}/functions/v1/room-song` with the user's Supabase JWT, JSON body `{ "action": ... }`.
| action | body | returns |
|---|---|---|
| `list_library` | - | `{ok, songs:[{id,title,url,duration_ms,size,created_at}], limits:{vip, library_max, daily_max (null = unlimited), daily_used, max_file_mb}}` |
| `presign_upload` | `title, ext ("mp3"\|"m4a"\|"ogg"), size (bytes), duration_ms` | `{ok, song_id, put_url, put_headers, cdn_url}` |
| `confirm_upload` | `song_id` | `{ok, song}` |
| `delete_song` | `song_id` | `{ok}` |
Errors come as `{ok:false, error}`: `library_full` (409), `daily_limit` (429), `bad_ext`, `bad_size`, `bad_duration`, `feature_off`, `upload_missing`, `size_mismatch`, `song_in_use` (the song is playing in a room right now), `not_found`. Map each to one short English message (for example "Your library is full (5 songs). Delete one to add more." / "Daily upload limit reached. Try again tomorrow.").

Upload flow (never touches the room player):
1. System file picker, only `audio/mpeg`, `audio/mp4` (m4a), `audio/ogg`. WAV is NOT supported: say "Use MP3, M4A or OGG".
2. Read the title (file name without extension, max 80 chars) and the duration with `MediaMetadataRetriever`; read the size. Refuse over `max_file_mb` before uploading.
3. `presign_upload` -> HTTP PUT the file bytes to `put_url` with exactly the headers in `put_headers` (OkHttp: stream the file as the body, do not add or change other headers) -> `confirm_upload`.
4. Show progress and a retry on failure. After success the song appears in the library. If a song is playing in the room it keeps playing.
Library screen: list (title, mm:ss), delete (confirm), quota chips "3 / 5 songs" and "1 / 2 uploads today" (hide the daily chip when `daily_max` is null), upload button. Reachable from the room's music sheet and from the profile/settings area.

## 2. Hub events (Socket.IO, same connection as the games)
Use the EXISTING `vroom:watch {pass}` / `vroom:unwatch {room}` (the pass from `game-room-pass` is how the hub knows who is host/staff; `vroom:join` from the spec is NOT used). The pass now also carries `staff` for moderator/admin/superadmin. Refresh the pass and call `vroom:watch` again when the role changes (listener -> speaker, host transfer).
- Hub -> room: `song:state {room_id, track_id, song_url, title, duration_ms, status ("playing"|"paused"|"stopped"), position_ms, updated_at_ms, server_now_ms, started_by, queue:[{id,title,duration_ms,added_by}], reason?}`. Sent on every change, and to you right after `vroom:watch` if a song is active. `song_url` null + status stopped = nothing playing (`reason` may be `host_gone` or `empty`).
- You -> hub (host or staff only, everyone else gets `not_allowed`): `song:control {room_id, action, position_ms?, queue_id?}` with `action` = `play` (resume), `pause`, `seek`, `skip`, `remove` (needs `queue_id`). Ack `{ok, error?}`.
- Start / queue / stop go through the Edge Function (it checks your own library and keeps the database in step): `{action:"play_now", room_id, song_id}`, `{action:"enqueue", room_id, song_id}`, `{action:"stop", room_id}`. Errors: `not_allowed`, `not_in_room`, `room_ended`, `song_not_found` (only YOUR library), `hub_unreachable`, `hub_refused`.
- `song:ended {room_id, track_id}`: send when your player reaches STATE_ENDED (the hub double-checks the time).
- `song:sync {room_id}`: ack returns `{ok, state}`; call it after every reconnect.

## 3. Player (Media3 ExoPlayer), one instance per room visit
- Create it when the first `song:state` with a `song_url` arrives; `handleAudioFocus = false` (never steal focus from voice), `setHandleAudioBecomingNoisy(true)`, audio attributes USAGE_MEDIA / CONTENT_TYPE_MUSIC. Foreground-only; no notification.
- Sync: when status is `playing`: `clock_offset = server_now_ms - localReceivedMs`; `target = position_ms + (localNowMs + clock_offset - updated_at_ms)`; if `abs(player.currentPosition - target) > 1500` then `seekTo(target)`. `paused`: pause at `position_ms`. `stopped`: stop and release. If `song_url` or `track_id` changes, load the new item. Do not poll or tick; react to `song:state` only.
- Listener controls: only a local "Mute music" switch and volume (never changes the room). Host/staff see the control bar (section 4).
- Lifecycle: Leave / Back / room closed -> `player.stop()`, `release()` and `vroom:unwatch` at once, without waiting for the server. Short network drop (under 10 s): keep playing. Longer: pause, and after reconnect call `song:sync` and follow it (or stop if the room ended). Becoming a speaker (mic on): keep playing and duck the song volume to about 30 percent while the mic is open. 1-to-1 call starts, or screen share WITH audio is active: stop/pause and release the song player. Always `release()` on exit, call start and fatal playback errors. Playback errors: a small toast only, never touch the voice room.
- One central AudioCoordinator in the app owns these rules (call > screen-share audio > voice room > song); do not scatter them.

## 4. UI
- Now Playing card in the room (small, collapsible): spinning vinyl disc (rotates only while playing), title, "added by <name>", thin progress bar (local timer from the sync formula, no network), mm:ss.
- Host/staff music sheet: your library with "Play now" and "Add to queue" per song, current track with pause/resume, a seek bar (send `seek` on release), Skip, Stop, queue list with remove. A newly uploaded song never auto-plays.
- Queue empty and nothing playing: card hidden.

## 5. Report back
Reply with: files added/changed, how to test with two phones (host + listener), which spec checklist items you ran and which you did NOT run (list them), and anything in the server contract that did not match.
