// Minimal AWS SigV4 query-string presigner (S3 / Cloudflare R2, path-style, UNSIGNED-PAYLOAD).
const enc = new TextEncoder();
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

async function hmac(keyBytes, msg) {
  const k = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
const sha256hex = async (s) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));

// headers = extra lowercase headers to sign (host is always signed). The caller must send them unchanged.
export async function presign({ method, host, path, region, accessKey, secretKey, expires, headers = {}, query = {}, now = new Date() }) {
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = stamp.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const h = { host, ...headers };
  const names = Object.keys(h).sort();
  const q = {
    ...query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${accessKey}/${scope}`,
    "X-Amz-Date": stamp,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": names.join(";"),
  };
  const qs = Object.keys(q).sort().map((k) => `${rfc3986(k)}=${rfc3986(q[k])}`).join("&");
  const canonPath = path.split("/").map(rfc3986).join("/");
  const canonical = [
    method, canonPath, qs,
    names.map((n) => `${n}:${String(h[n]).trim()}\n`).join(""),
    names.join(";"), "UNSIGNED-PAYLOAD",
  ].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, await sha256hex(canonical)].join("\n");
  let k = await hmac(enc.encode("AWS4" + secretKey), date);
  for (const part of [region, "s3", "aws4_request"]) k = await hmac(k, part);
  const sig = hex(await hmac(k, toSign));
  return `https://${host}${canonPath}?${qs}&X-Amz-Signature=${sig}`;
}
