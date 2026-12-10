// Batches finished matches and sends them to the Supabase Edge Function.
// Failed sends stay queued (and are saved to disk by the hub), so nothing is lost on restart.
class Reporter {
  constructor({ url, secret, fetchFn = globalThis.fetch, log = () => {}, intervalMs = 5000 }) {
    this.url = url; this.secret = secret; this.fetchFn = fetchFn; this.log = log;
    this.queue = []; this.busy = false; this.sent = 0; this.failed = 0;
    this.timer = setInterval(() => this.flush(), intervalMs);
    this.timer.unref();
  }
  push(m) {
    if (this.queue.length < 2000) this.queue.push(m);
    if (this.queue.length >= 20) this.flush();
  }
  async flush() {
    if (this.busy || !this.queue.length || !this.url) return;
    this.busy = true;
    const batch = this.queue.slice(0, 50);
    try {
      const r = await this.fetchFn(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-game-secret': this.secret },
        body: JSON.stringify({ matches: batch }),
        signal: AbortSignal.timeout(10000),
      });
      if (r.ok) { this.queue.splice(0, batch.length); this.sent += batch.length; }
      else { this.failed++; this.log('report_http_' + r.status); }
    } catch (e) { this.failed++; this.log('report_err ' + e.message); }
    finally { this.busy = false; }
  }
}
module.exports = { Reporter };
