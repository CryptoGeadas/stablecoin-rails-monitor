// Shared helpers for the go/no-go test: SQD Portal with retries (honours Retry-After) and continuation.
export const UA = { "user-agent": "Mozilla/5.0" };
export const JSONH = { ...UA, "content-type": "application/json" };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const stats = { requests: 0, retries: 0, bytes: 0, portalRequests: 0, portalRetries: 0 };
// CI spike: each part writes its counters to STATS_FILE when it exits, so the runner can add them up.
import { writeFileSync as _w } from "node:fs";
if (process.env.STATS_FILE) process.on("exit", () => _w(process.env.STATS_FILE, JSON.stringify(stats)));

// Keep one process under the public Portal limit (20 requests / 10 s), whatever runs in parallel.
let nextSlot = 0;
async function portalSlot(url) { if (!url.startsWith("https://portal.sqd.dev")) return; if (process.env.SLOT_PORT) { await (await fetch(`http://127.0.0.1:${process.env.SLOT_PORT}`)).text(); return; } const at = Math.max(Date.now(), nextSlot); nextSlot = at + 550; await sleep(Math.max(0, at - Date.now())); }

// Portal answers 529 (overloaded) often, sometimes for minutes: try it up to 20 times, waiting
// max(Retry-After, 2 s x try), never more than 60 s. Other hosts keep the caller's tries.
const PORTAL_TRIES = 20, MAX_WAIT_MS = 60000;
export async function get(url, opts = {}, tries = 12) {
  let last;
  const portal = url.startsWith("https://portal.sqd.dev");
  if (portal) tries = PORTAL_TRIES;
  const wait = (ms) => sleep(portal ? Math.min(MAX_WAIT_MS, ms) : ms);
  for (let i = 0; i < tries; i++) {
    try {
      await portalSlot(url);
      stats.requests++; const isPortal = url.startsWith("https://portal.sqd.dev"); if (isPortal) stats.portalRequests++;
      const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(120000) });
      if (r.status === 429 || r.status === 529 || r.status >= 500) {
        last = r.status; stats.retries++; if (isPortal) stats.portalRetries++;
        const ra = Number(r.headers.get("retry-after")) || 0;
        await r.text().catch(() => {});
        await wait(Math.max(ra * 1000, 2000 * (i + 1)));
        continue;
      }
      return r;
    } catch (e) { last = e.message; stats.retries++; if (portal) stats.portalRetries++; await wait(2000 * (i + 1)); }
  }
  throw new Error(`failed after ${tries}: ${last} ${url.slice(0, 90)}`);
}

const P = (ds) => `https://portal.sqd.dev/datasets/${ds}`;
export async function head(ds) { return (await (await get(P(ds) + "/head", { headers: UA })).json()).number; }
export async function blockAt(ds, unixSec) {
  const r = await get(`${P(ds)}/timestamps/${unixSec}/block`, { headers: UA });
  if (!r.ok) throw new Error(`blockAt ${ds} ${r.status} ${await r.text()}`);
  return (await r.json()).block_number;
}

// Stream [from, to] with continuation; calls onBlock(block) for each JSON line.
export async function stream(ds, query, from, to, onBlock) {
  let cur = from, guard = 0;
  while (cur <= to && guard++ < 100000) {
    const r = await get(P(ds) + "/stream", { method: "POST", headers: JSONH, body: JSON.stringify({ ...query, fromBlock: cur, toBlock: to }) });
    if (r.status === 204) break;
    if (r.status !== 200) throw new Error(`stream ${ds} HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    const text = await r.text(); stats.bytes += text.length;
    let last = cur - 1;
    for (const l of text.split("\n")) {
      if (!l) continue;
      const b = JSON.parse(l);
      if (!b.header) continue;
      last = Math.max(last, b.header.number);
      onBlock(b);
    }
    if (last < cur) break;
    cur = last + 1;
  }
}

export const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
export const big = (x) => (x == null ? 0 : Number(BigInt(x)));
export const day = (iso) => Math.floor(Date.parse(iso) / 1000);
