// Minimal S3 SigV4 (works with Cloudflare R2 and Backblaze B2). No dependencies.
// The hub signs upload URLs itself, so posting a story never touches Supabase.
const crypto = require('crypto');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const sha = (d) => crypto.createHash('sha256').update(d).digest('hex');
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p) => p.split('/').map(enc).join('/');
const amz = (d) => d.toISOString().replace(/[:-]|\.\d{3}/g, '');
const skey = (sk, day, region) => hmac(hmac(hmac(hmac('AWS4' + sk, day), region), 's3'), 'aws4_request');

function presign({ method, host, path, region, ak, sk, now = new Date(), expires = 300, headers = {} }) {
  const dt = amz(now), day = dt.slice(0, 8), scope = `${day}/${region}/s3/aws4_request`;
  const h = { host }; for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = v;
  const names = Object.keys(h).sort();
  const q = { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${ak}/${scope}`, 'X-Amz-Date': dt, 'X-Amz-Expires': String(expires), 'X-Amz-SignedHeaders': names.join(';') };
  const qs = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join('&');
  const canon = [method, encPath(path), qs, names.map((n) => `${n}:${String(h[n]).trim()}\n`).join(''), names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
  const sts = `AWS4-HMAC-SHA256\n${dt}\n${scope}\n${sha(canon)}`;
  const sig = hmac(skey(sk, day, region), sts).toString('hex');
  return `https://${host}${encPath(path)}?${qs}&X-Amz-Signature=${sig}`;
}

function authHeaders({ method, host, path, region, ak, sk, now = new Date() }) {
  const dt = amz(now), day = dt.slice(0, 8), scope = `${day}/${region}/s3/aws4_request`, payload = sha('');
  const h = { host, 'x-amz-content-sha256': payload, 'x-amz-date': dt }, names = Object.keys(h).sort();
  const canon = [method, encPath(path), '', names.map((n) => `${n}:${h[n]}\n`).join(''), names.join(';'), payload].join('\n');
  const sig = hmac(skey(sk, day, region), `AWS4-HMAC-SHA256\n${dt}\n${scope}\n${sha(canon)}`).toString('hex');
  return { 'x-amz-content-sha256': payload, 'x-amz-date': dt, authorization: `AWS4-HMAC-SHA256 Credential=${ak}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` };
}

class Media {
  constructor({ endpoint, bucket, region = 'auto', ak, sk, publicBase, fetchFn = globalThis.fetch }) {
    Object.assign(this, { bucket, region, ak, sk, publicBase: String(publicBase || '').replace(/\/$/, ''), fetchFn });
    this.host = new URL(endpoint).host;
  }
  path(key) { return `/${this.bucket}/${key}`; }
  publicUrl(key) { return `${this.publicBase}/${key}`; }
  putUrl(key, contentType, expires = 300) {
    return presign({ method: 'PUT', host: this.host, path: this.path(key), region: this.region, ak: this.ak, sk: this.sk, expires, headers: { 'content-type': contentType } });
  }
  async head(key) {
    const p = this.path(key);
    const r = await this.fetchFn(`https://${this.host}${encPath(p)}`, { method: 'HEAD', headers: authHeaders({ method: 'HEAD', host: this.host, path: p, region: this.region, ak: this.ak, sk: this.sk }), signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return { size: Number(r.headers.get('content-length')) || 0, type: r.headers.get('content-type') || '' };
  }
  async del(key) {
    const p = this.path(key);
    try { await this.fetchFn(`https://${this.host}${encPath(p)}`, { method: 'DELETE', headers: authHeaders({ method: 'DELETE', host: this.host, path: p, region: this.region, ak: this.ak, sk: this.sk }), signal: AbortSignal.timeout(8000) }); } catch {}
  }
}
function fromEnv(env) {
  if (!env.S3_ENDPOINT || !env.S3_BUCKET || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY || !env.MEDIA_PUBLIC_BASE) return null;
  return new Media({ endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET, region: env.S3_REGION || 'auto', ak: env.S3_ACCESS_KEY, sk: env.S3_SECRET_KEY, publicBase: env.MEDIA_PUBLIC_BASE });
}
module.exports = { presign, authHeaders, Media, fromEnv };
