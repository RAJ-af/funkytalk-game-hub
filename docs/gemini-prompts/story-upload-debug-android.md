# Gemini prompt: make photo/video story uploads visible and fix the empty-note send (small, concrete)

Hub is version 4 and works: `story:upload_url` now returns ok, but the story is never posted, so the phone's direct upload (HTTP PUT to the `putUrl`) is failing and nothing reports why. Do not touch auth, chat, E2EE, voice code.

1. After EVERY story upload attempt that does not end in a successful `story:post`, call the hub once: `hubCall("story:put_report", {id, status, mime, size, error, body})`:
   - `id` = the id from `story:upload_url`, `status` = HTTP status of the PUT (0 if it never got a response), `mime` and `size` = what you uploaded, `error` = exception class or message if any, `body` = the first 300 characters of the response body (Cloudflare returns an XML error such as SignatureDoesNotMatch or AccessDenied). NEVER send the putUrl itself.
   - Also show this exact `status` and the error code in the Hub status screen ("last upload: PUT 403 SignatureDoesNotMatch").
2. The PUT must be exactly: method PUT, URL = `putUrl` untouched (no extra query parameters, no URL re-encoding), body = the raw file bytes (not multipart, not base64), ONE header `Content-Type` with the exact value from the `headers` field of the `story:upload_url` response (e.g. `image/jpeg`, no charset), and NO Authorization header and no other custom headers. Follow redirects off. If you use OkHttp: `file.asRequestBody("image/jpeg".toMediaType())`, never a String body (it appends a charset).
3. Photos: re-encode to JPEG (max 1080 px, quality 80) before upload and send `mime = "image/jpeg"`. Videos: send the real mime (`video/mp4`, `video/webm`, `video/3gpp`).
4. Note sheet: disable the Share button while the text is empty (trimmed). The hub answers `bad_text` for an empty note.
5. Hub status screen: add a counter per incoming hub event (`room:update`, `game:state`, `game:over`, `vroom:game`, `feed:update`) with the time of the last one, so we can see whether the phone receives lobby and game events.
6. Hub status screen: add a button "Run game self-test": `room:create {game:'xo', max:2}` -> `room:add_bot` -> `room:start` -> wait up to 5 s for the first `game:state` -> `room:close`. Show each step as OK / failed with the error code.
