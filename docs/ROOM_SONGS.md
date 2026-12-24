# Room songs - how it works (build 4.4)

Spec: `Room_Song_Sync_Spec.md`. Files stay on Cloudflare R2, the hub only syncs "what plays and where" in RAM, Supabase holds the library.

| Part | Where |
|---|---|
| Library, quotas, room hand-off | `supabase/migrations/20261222_room_songs.sql` (tables `user_songs`, `song_upload_counter`, `voice_rooms.song_*`, RPCs are service-role only, flags `room_songs_enabled`, `song_free_max_library` 5, `song_free_max_daily_uploads` 2, `song_vip_max_library` 20, `song_max_file_mb` 15) |
| Upload URLs, confirm, delete, play_now / enqueue / stop | Edge Function `supabase/functions/room-song` (verify_jwt true) |
| Staff claim in the room pass | `supabase/functions/game-room-pass` (adds `staff: true` for moderator/admin/superadmin) |
| Live sync | `game-hub/src/songs.js` (RAM, one timer per playing room, no ticks), `/internal/room-song` in `server.js` |
| Tests | `supabase/tests/20261222_room_songs_test.sql` (rolled back), `game-hub/test/songs.test.js` |

## Flow
1. App -> `room-song presign_upload` -> PUT to R2 -> `confirm_upload` (the function checks with a HEAD that the file exists and has the declared size).
2. Host/staff -> `room-song play_now | enqueue | stop` -> function checks the room + role, calls the hub (`POST /internal/room-song`, header `x-hub-secret`), then writes the `voice_rooms.song_*` columns. If the hub is down nothing is written (`hub_unreachable`).
3. Host/staff -> socket `song:control` (play, pause, seek, skip, remove). The hub trusts only the signed room pass (role host, or `staff`).
4. Hub -> everyone in `v:<room>`: `song:state`. Late joiners get it right after `vroom:watch`. Clients compute the position from `server_now_ms` (formula in the Android prompt).

## Differences from the spec (on purpose)
- The hub uses the existing `vroom:watch {pass}` instead of `vroom:join {room_id}`: the signed pass is what proves the role. Nobody can control the music by just knowing a room id.
- Host change: the new host gets a pass with role host after the app refreshes it; no `host_id` is stored in the hub.
- The hub accepts only https URLs starting with env `SONG_URL_PREFIX` (set it to your R2 public base + `/songs/`), so nobody can make a room stream a random site.
- WAV is not accepted (spec: mp3, m4a, ogg).
- A hub restart: playing songs are restored from the hub's own disk snapshot at the same position; `voice_rooms.song_*` is the fallback.

## Altare env to add
`SONG_URL_PREFIX=https://<your R2 public domain>/songs/` (optional `SONG_HOST_GRACE_MS`, default 20000: how long the music keeps playing after the host's connection is gone before it stops).

## Known limits
- Deleting your account does not delete your R2 song files yet; set an R2 lifecycle rule on prefix `songs/` (for example 30 days) if storage nears 10 GB, or add them to the media cleanup queue later.
- Music from users can be copyrighted: files are private to rooms (URL not listed anywhere), deletable by their owner, and staff can stop any room's song. A report button is not built yet.
