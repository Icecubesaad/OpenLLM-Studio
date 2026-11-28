#!/usr/bin/env node
/** Concurrency load generator for the H200 gauntlet.
 *  Usage: node scripts/modal/loadgen.mjs --url https://<ws>--openllm-h200-serve.modal.run \
 *         --model <name> --c 10 --n 256 --p 512
 *  Measures per-stream TTFT, decode tok/s, and aggregate throughput.
 */
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const URL = opt('url', '');
const MODEL = opt('model', 'default');
const C = parseInt(opt('c', '1'), 10);
const MAXTOK = parseInt(opt('n', '256'), 10);
const PAD = parseInt(opt('p', '512'), 10);
if (!URL) { console.error('--url required'); process.exit(1); }
const filler = ('The quick brown fox jumps over the lazy dog. ').repeat(Math.max(1, Math.floor(PAD / 10)));

async function oneStream(id, results) {
  const t0 = performance.now();
  let ttft = null, tokens = 0, tLast = t0;
  const res = await fetch(`${URL.replace(/\/$/, '')}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'user', content: `Count slowly from 1 to 60, one number per line. Ignore the filler: ${filler}` }],
      max_tokens: MAXTOK,
      stream: true,
    }),
  });
  if (!res.ok) throw new Error(`stream ${id}: HTTP ${res.status} ${await res.text()}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data: ') || line.endsWith('[DONE]')) continue;
      try {
        const j = JSON.parse(line.slice(6));
        const d = j.choices?.[0]?.delta?.content;
        if (d) {
          if (ttft === null) ttft = performance.now() - t0;
          tokens++;
          tLast = performance.now();
        }
      } catch { /* partial SSE frame */ }
    }
  }
  const decodeTps = tokens > 1 && ttft != null
    ? (tokens - 1) / Math.max(0.001, (tLast - t0 - ttft) / 1000) : 0;
  results.push({ id, ttftMs: ttft, tokens, decodeTps });
}

(async () => {
  const results = [];
  const t0 = performance.now();
  await Promise.allSettled(Array.from({ length: C }, (_, i) => oneStream(i, results)));
  const wall = (performance.now() - t0) / 1000;
  const ok = results.filter(r => r.tokens > 0);
  const pct = (a, p) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  };
  console.log(JSON.stringify({
    url: URL, concurrency: C, maxTokens: MAXTOK, promptTokens: PAD,
    wallS: +wall.toFixed(1),
    streamsOk: ok.length, streamsFailed: C - ok.length,
    ttftP50Ms: Math.round(pct(ok.map(r => r.ttftMs ?? 0), 0.5)),
    ttftP95Ms: Math.round(pct(ok.map(r => r.ttftMs ?? 0), 0.95)),
    decodeTpsP50: +pct(ok.map(r => r.decodeTps), 0.5).toFixed(1),
    decodeTpsP95: +pct(ok.map(r => r.decodeTps), 0.95).toFixed(1),
    aggregateDecodeTps: +ok.reduce((sum, r) => sum + r.decodeTps, 0).toFixed(1),
  }, null, 2));
})();
