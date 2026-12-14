// One URL that tells you whether the bucket settings are right: /selftest/media
// It writes, reads and deletes a tiny file with the same code that signs story uploads.
const mask = (h) => (h.length > 14 ? h.slice(0, 6) + '...' + h.slice(-22) : h);
const timeout = () => AbortSignal.timeout(10000);

function hintFor(steps) {
  const bad = steps.find((s) => !s.ok); if (!bad) return 'Everything works. If photo stories still fail, the problem is in the phone request (see put_reports in /stats).';
  const text = JSON.stringify(bad.detail || '');
  if (bad.name === 'config') return 'Set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY and MEDIA_PUBLIC_BASE in Altare, then restart.';
  if (/SignatureDoesNotMatch/.test(text)) return 'The signature is rejected: S3_ACCESS_KEY / S3_SECRET_KEY are wrong or copied with a space, or S3_REGION is not "auto" (R2).';
  if (/InvalidAccessKeyId/.test(text)) return 'S3_ACCESS_KEY is wrong. Create the R2 API token again and copy the Access Key ID.';
  if (/AccessDenied|Forbidden/.test(text) || (bad.detail && (bad.detail.status === 403 || bad.detail.status === 401) && bad.name !== 'get_public')) return 'The API token cannot write to this bucket. Create a token with "Object Read & Write" for this bucket.';
  if (/NoSuchBucket/.test(text)) return 'S3_BUCKET name is wrong (use the bucket name only).';
  if (/ENOTFOUND|EAI_AGAIN|fetch failed/.test(text)) return 'S3_ENDPOINT host is wrong. For R2 it looks like https://<ACCOUNT_ID>.r2.cloudflarestorage.com (not the r2.dev public URL).';
  if (bad.name === 'get_public') return 'Upload works but the public link does not. Turn on Public access for the bucket (r2.dev URL or custom domain) and set MEDIA_PUBLIC_BASE to that URL without a trailing slash.';
  return 'See the failing step for details.';
}

async function mediaSelfTest(media) {
  const steps = []; const add = (name, ok, detail) => steps.push({ name, ok, detail });
  if (!media) { add('config', false, 'media is not configured'); return { ok: false, steps, hint: hintFor(steps) }; }
  add('config', true, { endpoint_host: mask(media.host), bucket: media.bucket, region: media.region, public_base: media.publicBase });
  const key = `selftest/${Date.now()}.txt`, body = 'funkytalk-selftest';
  try {
    const r = await fetch(media.putUrl(key, 'text/plain'), { method: 'PUT', headers: { 'content-type': 'text/plain' }, body, signal: timeout() });
    add('put_presigned', r.ok, { status: r.status, body: r.ok ? undefined : (await r.text()).slice(0, 300) });
  } catch (e) { add('put_presigned', false, { error: String(e.cause && e.cause.code || e.message) }); }
  if (steps[steps.length - 1].ok) {
    try { const h = await media.head(key); add('head_signed', !!h && h.size === body.length, h || 'object not found after upload'); } catch (e) { add('head_signed', false, { error: e.message }); }
    try { const g = await fetch(media.publicUrl(key), { signal: timeout() }); const t = await g.text(); add('get_public', g.ok && t === body, { status: g.status }); } catch (e) { add('get_public', false, { error: String(e.cause && e.cause.code || e.message) }); }
    try { await media.del(key); const gone = await media.head(key); add('delete', !gone, gone ? 'object still there' : undefined); } catch (e) { add('delete', false, { error: e.message }); }
  }
  return { ok: steps.every((s) => s.ok), steps, hint: hintFor(steps) };
}
module.exports = { mediaSelfTest };
