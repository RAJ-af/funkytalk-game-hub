# Stories + Notes on the game hub (Altare)

24-hour Instagram-style **Stories** (photo, video, or text on a colour) and **Notes** (one short line, 60 chars, optional emoji).
Data lives in RAM with a 24h TTL (like a KV cache) and is snapshotted to `DATA_DIR`. Supabase is never called.
Photos/videos go straight from the phone to your CDN bucket (Cloudflare R2 or Backblaze B2, both S3-compatible) through a URL the hub signs. Only the link is kept.

## Setup (once)
1. Cloudflare R2 -> create bucket `funkytalk-stories` -> Settings: **Public access** (custom domain or r2.dev URL) -> that URL is `MEDIA_PUBLIC_BASE`.
2. Bucket -> Settings -> **Object lifecycle rules** -> add rule: prefix `stories/`, delete after **1 day**. (Safety net. The hub also deletes files itself the moment a story expires or is removed.)
3. R2 -> Manage API tokens -> Object Read & Write on that bucket -> copy Access Key ID + Secret.
4. Altare app env (Settings -> Variables), then Restart:
   - `S3_ENDPOINT` = `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`
   - `S3_BUCKET` = `funkytalk-stories`
   - `S3_REGION` = `auto`
   - `S3_ACCESS_KEY`, `S3_SECRET_KEY`
   - `MEDIA_PUBLIC_BASE` = `https://<your public url>`
   (Backblaze B2 works too: endpoint `https://s3.<region>.backblazeb2.com`, region = that region, e.g. `us-west-004`.)
5. `https://<hub>/stats` shows `"media": true` when it is configured. Notes and text stories work even without a bucket.

## Events (client -> server, all with ack `{ok, error?}`)
| Event | Payload | Result |
|---|---|---|
| `story:upload_url` | `{type:'image'|'video', mime, size}` | `{id, putUrl, headers, publicUrl}`; mime: image/jpeg, image/png, image/webp, video/mp4; max 6 MB image / 30 MB video |
| `story:post` | media: `{id, caption?}` after the PUT; text: `{type:'text', text<=200, bg:0-9}` | `{story}` |
| `story:delete` | `{id}` | |
| `story:view` | `{uid, id}` | marks seen |
| `story:viewers` | `{id}` (owner only) | `{viewers:[{uid,name,avatar,ts,reaction}]}` |
| `story:react` | `{uid, id, e}` e in ❤️ 😂 🔥 😮 😭 👏 | author gets `story:reacted` |
| `note:set` / `note:clear` | `{text<=60, emoji?}` | |
| `feed:get` | `{uids:[...<=300]}` (people you follow + yourself) | `{authors:[{uid,name,avatar,items[],allSeen}], notes[]}` unseen first |
| `feed:subscribe` | `{uids:[...<=300]}` | live `feed:update {uid, kind:'story'|'note'}` |

Limits: 10 active stories and 30 posts a day per user. Blocked users (either direction) never see each other's stories or notes. Replies go through the normal E2EE DM, not this hub.
Stories are visible to anyone who asks for that user's id (public, like a profile). The follow list lives in the app, so "followers only" is not enforced by the hub yet.

## Numbers
`node scripts/socialtest.js` (500 users, burst, shared 1 core): 19,000 calls, 56,000 live updates pushed, RAM 141 MB, p50 48-66 ms. Errors in that test are the `not_found` you get when reacting to your own story (by design).
