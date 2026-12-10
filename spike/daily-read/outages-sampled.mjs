// Check 2, cheaper method for Base and Solana. Usage: node outages-sampled.mjs <base|solana> <from ISO day> <to ISO day>
// Base: one header every 30 s from the public RPC; 2+ empty samples in a row are then read in full from SQD.
// Solana: one header every 5,000 slots from SQD; a step that took 40 s longer than its neighbours is read in full.
import { blockAt, stream, day, get, sleep, q, stats, JSONH } from "./lib.mjs";
process.on("exit", (c) => console.log("process exit", c));
const [, , chain, FROM, TO] = process.argv, t0 = Date.now();
const iso = (s) => new Date(s * 1000).toISOString();
const ds = chain === "base" ? "base-mainnet" : "solana-mainnet";
const found = []; let samples = 0, missing = 0, drilled = 0;

async function baseHeaders(nums) {
  const out = new Map();
  for (let i = 0; i < 8 && out.size < nums.length; i++) {
    const todo = nums.filter((n) => !out.has(n));
    const r = await get("https://mainnet.base.org", { method: "POST", headers: JSONH, body: JSON.stringify(todo.map((n) => ({ jsonrpc: "2.0", id: n, method: "eth_getBlockByNumber", params: ["0x" + n.toString(16), false] }))) });
    const j = await r.json().catch(() => null);
    for (const x of Array.isArray(j) ? j : []) if (x.result) out.set(x.id, { n: x.id, ts: parseInt(x.result.timestamp, 16), empty: parseInt(x.result.gasUsed, 16) < 200000 });
    await sleep(out.size < nums.length ? 1500 : 550);
  }
  return out;
}
async function drill(from, to) {
  drilled++;
  let prev = null, start = null, seen = null;
  const end = (ts) => { if (start != null && ts - start > 60) found.push({ at: iso(start), secs: ts - start }); start = null; };
  await stream(ds, { type: chain === "base" ? "evm" : "solana", includeAllBlocks: true, fields: { block: { number: true, timestamp: true, ...(chain === "base" ? { gasUsed: true } : {}) } } }, from, to, (b) => {
    const ts = b.header.timestamp; seen = b.header.number;
    if (chain === "base") { if (Number(b.header.gasUsed) < 200000) start ??= ts; else end(ts); }
    else if (prev && ts - prev > 60) found.push({ at: iso(prev), secs: ts - prev });
    prev = ts;
  });
  if (seen !== to && !(chain === "solana" && to - seen < 50)) throw new Error(`drill incomplete: ${seen} of ${to}`);
  end(prev);
}

for (let d = day(FROM); d < day(TO); d += 86400) {
  const a = await blockAt(ds, d), b = await blockAt(ds, d + 86400), s = [];
  if (chain === "base") {
    const step = Math.floor(30 / (86400 / (b - a))), nums = [];
    for (let n = a; n < b; n += step) nums.push(n);
    for (let i = 0; i < nums.length; i += 10) { const part = nums.slice(i, i + 10), m = await baseHeaders(part); for (const n of part) m.has(n) ? s.push(m.get(n)) : missing++; }
    for (let i = 0; i < s.length; i++) if (s[i].empty) { let k = i; while (k + 1 < s.length && s[k + 1].empty) k++; if (k > i) await drill(s[Math.max(0, i - 1)].n, s[Math.min(s.length - 1, k + 1)].n); i = k; }
  } else {
    const nums = []; for (let n = a; n < b; n += 5000) nums.push(n); nums.push(b);
    const res = new Array(nums.length); let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < nums.length) {
        const i = next++; let h = null;
        await stream(ds, { type: "solana", includeAllBlocks: true, fields: { block: { number: true, timestamp: true } } }, nums[i], nums[i] + 40, (x) => { h ??= { n: x.header.number, ts: x.header.timestamp }; });
        res[i] = h; await sleep(800);
      }
    }));
    for (const r of res) r ? s.push(r) : missing++;
    const el = s.slice(1).map((x, i) => x.ts - s[i].ts);
    for (let i = 0; i < el.length; i++) { const near = q(el.slice(Math.max(0, i - 4), i + 5), 0.5); if (el[i] > near + 40) await drill(s[i].n, s[i + 1].n); }
  }
  samples += s.length;
  console.log(iso(d).slice(0, 10), `samples ${s.length}, empty ${s.filter((x) => x.empty).length}, drilled so far ${drilled}, found ${found.length}, ${Math.round((Date.now() - t0) / 1000)}s`);
}
console.log(`RESULT ${chain} ${FROM}..${TO}: ${found.length} outages = ${(found.reduce((x, f) => x + f.secs, 0) / 60).toFixed(1)} min ${JSON.stringify(found.slice(0, 8))} | samples ${samples}, missing ${missing}, drilled ${drilled} | ${Math.round((Date.now() - t0) / 1000)}s, requests ${stats.requests}, retries ${stats.retries}`);
