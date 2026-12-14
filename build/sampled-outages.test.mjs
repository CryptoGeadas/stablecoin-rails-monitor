// Sampled speed and outages for Base and Solana (build/sampled-outages.mjs): the two known halts
// from saved real reads, made-up runs and gaps, failed reads, and the Base RPC's rate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeBaseSpeedReader, makeSolanaSpeedReader, makeBaseRpc, emptyRuns, slowSteps, EMPTY_GAS, BASE_RPC_PER_SECOND } from "./sampled-outages.mjs";
import { createCctpNet } from "./readers/cctp.mjs";
import { checkChainRow } from "./checks.mjs";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const T = (iso) => Date.parse(iso) / 1000;
const minutes = (o) => Math.round(o.reduce((s, x) => s + x.inDay, 0) / 6) / 10;

// ── known past halts, replayed from saved real reads ──────────────────────────────────────
// Each fixture holds every answer the reader got on that day: the Portal's first blocks of the
// day and the next, the sampled headers and the close reads. A read the fixture does not hold
// fails the test, so the reader must read exactly what it read for real.
async function replay(file) {
  const f = JSON.parse(await readFile(join(FIX, file), "utf8"));
  const sol = f.dataset === "solana-mainnet";
  // rows: [number - previous, time - previous, height - previous (Solana) or gas used (Base)]
  const unpack = (rows = []) => {
    const m = {};
    let n = 0, t = 0, x = 0;
    for (const [dn, dt, v] of rows) { n += dn; t += dt; x = sol ? x + v : v; m[n] = [t, x]; }
    return m;
  };
  f.portal = unpack(f.portal);
  f.rpc = unpack(f.rpc);
  const asked = { stream: [], rpc: 0 };
  const portal = {
    async blockAt(ds, t) { assert.equal(ds, f.dataset); const n = f.blockAt[t]; assert.ok(n !== undefined, `no saved first block at ${t}`); return n; },
    async stream(ds, q, from, to) {
      assert.equal(ds, f.dataset);
      assert.equal(q.includeAllBlocks, true, "every block, not only blocks with matching transactions");
      asked.stream.push([from, to]);
      const out = [];
      for (let n = from; n <= to; n++) {
        const x = f.portal[n];
        if (x) out.push({ header: sol ? { number: n, timestamp: x[0], height: x[1] } : { number: n, timestamp: x[0], gasUsed: String(x[1]) } });
      }
      assert.ok(out.length, `no saved blocks in ${from}-${to}`);
      return out;
    },
  };
  const rpc = {
    async headers(nums) {
      asked.rpc += nums.length;
      return new Map(nums.map((n) => { const x = f.rpc[n]; assert.ok(x, `no saved header for block ${n}`); return [n, { number: n, time: x[0], gasUsed: x[1] }]; }));
    },
  };
  return { portal, rpc, asked };
}

// Base, 5 Aug 2025: block production stopped for about half an hour (status.base.org). The blocks
// of the halt were made afterwards, empty, with no gap in their times.
test("Base: the halt of 2025-08-05 gives 4 outages and 36.2 minutes", async () => {
  const { portal, rpc, asked } = await replay("halt-base-2025-08-05.json");
  const r = await makeBaseSpeedReader({ rpc }).readSpeed({ day: "2025-08-05", portal });
  assert.equal(r.outages.length, 4);
  assert.equal(minutes(r.outages), 36.2);
  assert.ok(r.outages.every((o) => o.seconds > 60 && o.start.startsWith("2025-08-05")));
  assert.equal(r.blocks, 43_200);
  assert.equal(r.blockSeconds, 2);
  assert.equal(checkChainRow({ day: "2025-08-05", chain: "Base", ...r }), null);
  // sampled, not read whole: one header every 30 s, and close reads only around the halt
  assert.ok(asked.rpc < 3_000, `${asked.rpc} headers`);
  assert.ok(asked.stream.reduce((s, [a, b]) => s + b - a + 1, 0) < 5_000);
});

// Solana, 6 Feb 2024: the chain stopped for about 5 hours (status.solana.com).
test("Solana: the halt of 2024-02-06 gives 1 outage and 298.3 minutes", async () => {
  const { portal } = await replay("halt-solana-2024-02-06.json");
  const r = await makeSolanaSpeedReader().readSpeed({ day: "2024-02-06", portal });
  assert.equal(r.outages.length, 1);
  assert.equal(minutes(r.outages), 298.3);
  assert.equal(checkChainRow({ day: "2024-02-06", chain: "Solana", ...r }), null);
  assert.ok(r.blockSeconds > 0.4, "the halt is in the day's average time between blocks");
});

// ── Base, made up ─────────────────────────────────────────────────────────────────────────
const D0 = T("2026-12-09T00:00:00Z"), D1 = T("2026-12-10T00:00:00Z");
// a Base chain with a block every 2 s from block 1,000,000 at `t0`; empty(n) says which are empty
function baseChain({ empty = () => false, t0 = D0 - 3 * 86_400 } = {}) {
  const N0 = 1_000_000;
  const timeOf = (n) => t0 + 2 * (n - N0);
  const head = (n) => ({ number: n, time: timeOf(n), gasUsed: empty(n) ? 46_000 : 1_500_000 });
  const asked = { stream: [], rpc: [] };
  const portal = {
    async blockAt(ds, t) { return N0 + Math.ceil((t - t0) / 2); },
    async stream(ds, q, from, to) {
      asked.stream.push([from, to]);
      assert.equal(q.type, "evm");
      const out = [];
      for (let n = from; n <= to; n++) { const h = head(n); out.push({ header: { number: n, timestamp: h.time, gasUsed: String(h.gasUsed) } }); }
      return out;
    },
  };
  const rpc = { async headers(nums) { asked.rpc.push(...nums); return new Map(nums.map((n) => [n, head(n)])); } };
  return { portal, rpc, asked, blockAt: (t) => N0 + Math.ceil((t - t0) / 2) };
}
const baseDay = (chain, day = "2026-12-09") => makeBaseSpeedReader({ rpc: chain.rpc }).readSpeed({ day, portal: chain.portal });

test("Base: a single empty block or a single empty sample is not an outage, and is not read in full", async () => {
  const probe = baseChain();
  const at = probe.blockAt(T("2026-12-09T10:00:00Z"));
  await baseDay(probe);
  assert.ok(probe.asked.rpc.includes(at), "the made-up empty block is a sample");
  const one = baseChain({ empty: (n) => n === at });
  const r = await baseDay(one);
  assert.deepEqual(r.outages, []);
  assert.deepEqual(one.asked.stream, [], "one empty sample is never read in full");
  // a run of 29 empty blocks (58 s) that holds two samples is read in full, and is not an outage
  const short = baseChain({ empty: (n) => n >= at - 15 && n < at + 14 });
  const s = await baseDay(short);
  assert.equal(short.asked.stream.length, 1);
  assert.deepEqual(s.outages, []);
  assert.equal(s.blocks, 43_200);
  assert.equal(s.blockSeconds, 2);
});

test("Base: 31 empty blocks in a row (62 s) are an outage, from the first empty block to the next full one", async () => {
  const c = baseChain();
  const at = c.blockAt(T("2026-12-09T10:00:00Z"));
  const run = baseChain({ empty: (n) => n >= at && n < at + 31 });
  assert.deepEqual((await baseDay(run)).outages, [{ start: "2026-12-09T10:00:00Z", seconds: 62, inDay: 62 }]);
  assert.deepEqual(emptyRuns([{ number: 1, time: 0, gasUsed: EMPTY_GAS }, { number: 2, time: 2, gasUsed: EMPTY_GAS - 1 }, { number: 3, time: 62, gasUsed: EMPTY_GAS }], -1e9, 1e9), [], "exactly 60 s is not an outage");
});

test("Base: an empty run across midnight UTC counts once, split between the two days", async () => {
  const c = baseChain();
  const from = c.blockAt(T("2026-12-09T23:58:00Z")), to = c.blockAt(T("2026-12-10T00:03:00Z"));
  const empty = (n) => n >= from && n < to;
  assert.deepEqual((await baseDay(baseChain({ empty }))).outages, [{ start: "2026-12-09T23:58:00Z", seconds: 300, inDay: 120 }]);
  assert.deepEqual((await baseDay(baseChain({ empty }), "2026-12-10")).outages, [{ start: "2026-12-09T23:58:00Z", seconds: 300, inDay: 180 }]);
});

test("Base: a halt that starts in the last 30 s before midnight is counted on both days, though only one sample of the day is empty", async () => {
  const c = baseChain();
  const from = c.blockAt(T("2026-12-09T23:59:40Z")), to = c.blockAt(T("2026-12-10T00:30:00Z"));
  const empty = (n) => n >= from && n < to;
  assert.deepEqual((await baseDay(baseChain({ empty }))).outages, [{ start: "2026-12-09T23:59:40Z", seconds: 1_820, inDay: 20 }]);
  assert.deepEqual((await baseDay(baseChain({ empty }), "2026-12-10")).outages, [{ start: "2026-12-09T23:59:40Z", seconds: 1_820, inDay: 1_800 }]);
});

test("Base: missing samples or an incomplete close read mark the day as not read", async () => {
  // a sample the RPC never answers
  const c = baseChain();
  const holed = { async headers(nums) { const m = await c.rpc.headers(nums); m.delete(nums[3]); return m; } };
  let never;
  const realRpc = makeBaseRpc({ sleep: async () => {}, fetchImpl: async (url, init) => {
    const calls = JSON.parse(init.body);
    never ??= calls[3].id;
    // every header but the fourth one asked for
    return new Response(JSON.stringify(calls.filter((x) => x.id !== never).map((x) => ({ jsonrpc: "2.0", id: x.id, result: { number: x.params[0], timestamp: "0x" + (D0 - 10).toString(16), gasUsed: "0x1" } }))));
  } });
  await assert.rejects(makeBaseSpeedReader({ rpc: holed }).readSpeed({ day: "2026-12-09", portal: c.portal }), /no header for block/);
  await assert.rejects(makeBaseSpeedReader({ rpc: realRpc }).readSpeed({ day: "2026-12-09", portal: c.portal }), /no header for block/);
  // a close read that stops short
  const at = c.blockAt(T("2026-12-09T10:00:00Z"));
  const run = baseChain({ empty: (n) => n >= at && n < at + 40 });
  const short = { ...run.portal, async stream(...a) { return (await run.portal.stream(...a)).slice(0, -1); } };
  await assert.rejects(makeBaseSpeedReader({ rpc: run.rpc }).readSpeed({ day: "2026-12-09", portal: short }), /not complete/);
  const holedRead = { ...run.portal, async stream(...a) { const r = await run.portal.stream(...a); r.splice(5, 1); return r; } };
  await assert.rejects(makeBaseSpeedReader({ rpc: run.rpc }).readSpeed({ day: "2026-12-09", portal: holedRead }), /missing/);
  // a Portal error in the close read
  const down = { ...run.portal, async stream() { throw new Error("SQD Portal 529 overloaded"); } };
  await assert.rejects(makeBaseSpeedReader({ rpc: run.rpc }).readSpeed({ day: "2026-12-09", portal: down }), /529/);
});

test("Base RPC: busy answers and missing results are asked again, then the read goes on", async () => {
  let n = 0;
  const rpc = makeBaseRpc({ sleep: async () => {}, fetchImpl: async (url, init) => {
    assert.equal(url, "https://mainnet.base.org");
    n++;
    if (n === 1) return new Response("busy", { status: 429 });
    const calls = JSON.parse(init.body);
    // the second answer leaves the last call out
    return new Response(JSON.stringify(calls.slice(0, n === 2 ? -1 : undefined).map((x) => ({ jsonrpc: "2.0", id: x.id, result: { number: x.params[0], timestamp: "0x10", gasUsed: "0x20" } }))));
  } });
  const m = await rpc.headers([5, 6, 7]);
  assert.deepEqual([...m.keys()].sort(), [5, 6, 7]);
  assert.deepEqual(m.get(7), { number: 7, time: 16, gasUsed: 32 });
  assert.equal(n, 3);
});

// Base's public RPC allowed about 25 requests a second in the test. The speed reader and the CCTP
// reader's arrival times both use it, at the same time, in the daily job.
test("requests to Base's public RPC stay under 25 per second, with the CCTP arrival times reading at the same time", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 });
  const calls = []; // [ms, number of calls in the request]
  const fetchImpl = async (url, init) => {
    assert.equal(url, "https://mainnet.base.org");
    const body = JSON.parse(init.body);
    const list = Array.isArray(body) ? body : [body];
    calls.push([Date.now(), list.length]);
    const answer = (x) => ({ jsonrpc: "2.0", id: x.id, result: x.method === "eth_getTransactionReceipt" ? { blockNumber: "0x10" } : { number: x.params[0], timestamp: "0x10", gasUsed: "0x20" } });
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)));
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rpc = makeBaseRpc({ fetchImpl, sleep, now: () => Date.now() });
  const net = createCctpNet({ fetchImpl, sleep, now: () => Date.now() });
  let done = false;
  const work = Promise.all([
    rpc.headers(Array.from({ length: 300 }, (_, i) => 1000 + i)),
    ...Array.from({ length: 60 }, (_, i) => net.arrivalTime("Base", `made-up-${i}`)),
  ]).then(() => { done = true; });
  while (!done) { await new Promise((r) => setImmediate(r)); t.mock.timers.tick(5); }
  await work;
  assert.equal(calls.reduce((s, [, k]) => s + k, 0), 300 + 120);
  let most = 0;
  for (const [at] of calls) most = Math.max(most, calls.filter(([x]) => x >= at && x < at + 1000).reduce((s, [, k]) => s + k, 0));
  assert.ok(most < 25, `${most} requests in one second`);
  assert.ok(BASE_RPC_PER_SECOND <= 10, "the speed reader keeps to 10 a second, the CCTP reader to 10");
});

// ── Solana, made up ───────────────────────────────────────────────────────────────────────
// slots every 0.4 s from slot 300,000,000; skipped(n) slots have no block; gap = [slot, seconds]
function solanaChain({ skipped = (n) => n % 25 === 7, gap = null } = {}) {
  const S0 = 300_000_000, t0 = D0 - 2 * 86_400;
  const time = (n) => Math.floor(t0 + 0.4 * (n - S0) + (gap && n >= gap[0] ? gap[1] : 0));
  const height = (n) => n - S0 - Math.floor((n - S0 + 17) / 25); // skipped slots have no height
  const asked = [];
  const portal = {
    async blockAt(ds, t) { let n = S0 + Math.floor((t - t0) / 0.4) - (gap ? Math.ceil(gap[1] / 0.4) + 10 : 10); while (skipped(n) || time(n) < t) n++; return n; },
    async stream(ds, q, from, to) {
      asked.push([from, to]);
      assert.equal(q.type, "solana");
      assert.equal(q.fields.block.height, true);
      const out = [];
      for (let n = from; n <= to; n++) if (!skipped(n)) out.push({ header: { number: n, timestamp: time(n), height: height(n) } });
      return out;
    },
  };
  return { portal, asked, S0, slotAt: (t) => S0 + Math.round((t - t0) / 0.4) };
}

test("Solana: a made-up 90 s stop is found in a close read; a quiet day reads only samples", async () => {
  const quiet = solanaChain();
  const q = await makeSolanaSpeedReader().readSpeed({ day: "2026-12-09", portal: quiet.portal });
  assert.deepEqual(q.outages, []);
  assert.ok(quiet.asked.every(([a, b]) => b - a === 40), "only samples");
  assert.ok(Math.abs(q.blockSeconds - 0.4 / 0.96) < 0.01, "skipped slots make blocks further apart than slots");
  assert.ok(Math.abs(q.blocks - 86_400 / 0.4 * 0.96) < 50);
  const s = solanaChain({ gap: [solanaChain().slotAt(T("2026-12-09T10:00:00Z")) + 3, 90] });
  const r = await makeSolanaSpeedReader().readSpeed({ day: "2026-12-09", portal: s.portal });
  assert.equal(r.outages.length, 1);
  assert.equal(r.outages[0].start.slice(0, 16), "2026-12-09T10:00");
  assert.ok(Math.abs(r.outages[0].seconds - 90.4) <= 1);
  assert.equal(s.asked.filter(([a, b]) => b - a > 40).length, 1, "one step read in full");
});

test("Solana: a step is read in full only when it took more than 40 s longer than its neighbours", () => {
  const steps = (extra) => Array.from({ length: 12 }, (_, i) => ({ number: i * 5000, time: i * 2000 + (i >= 6 ? extra : 0) }));
  assert.deepEqual(slowSteps(steps(40)), []);
  assert.deepEqual(slowSteps(steps(41)), [5]);
  // a short last step is judged on its own slots, at the neighbours' pace
  const short = [...steps(0).slice(0, 10), { number: 45_200, time: 18_080 + 45 }];
  assert.deepEqual(slowSteps(short), [9]);
});

test("Solana: a last sample whose slots reach the next day's first slot is left out, so the samples stay in order", async () => {
  const A = 300_000_000, B = A + 5_000 * 216 + 10, d0 = D0;
  const skipped = (n) => n >= B - 15 && n < B;
  const time = (n) => Math.floor(d0 + 0.4 * (n - A));
  const asked = [];
  const portal = {
    async blockAt(ds, t) { return t === d0 ? A : B; },
    async stream(ds, q, from, to) {
      asked.push([from, to]);
      const out = [];
      for (let n = from; n <= to; n++) if (!skipped(n)) out.push({ header: { number: n, timestamp: time(n), height: n >= B ? n - 15 : n } });
      return out;
    },
  };
  const r = await makeSolanaSpeedReader().readSpeed({ day: "2026-12-09", portal });
  assert.deepEqual(r.outages, []);
  assert.ok(asked.every(([from]) => from === B || from + 40 < B), "no sample but the last reads slot B");
});

test("Solana: missing samples or an incomplete close read mark the day as not read", async () => {
  const s = solanaChain();
  const none = { ...s.portal, async stream(ds, q, from, to) { return to - from === 40 && from % 7 === 0 ? [] : s.portal.stream(ds, q, from, to); } };
  await assert.rejects(makeSolanaSpeedReader().readSpeed({ day: "2026-12-09", portal: none }), /no block/);
  const down = { ...s.portal, async stream() { throw new Error("SQD Portal 529 overloaded"); } };
  await assert.rejects(makeSolanaSpeedReader().readSpeed({ day: "2026-12-09", portal: down }), /529/);
  const g = solanaChain({ gap: [s.slotAt(T("2026-12-09T10:00:00Z")), 90] });
  const holed = { ...g.portal, async stream(ds, q, from, to) { const r = await g.portal.stream(ds, q, from, to); if (to - from > 40) r.splice(100, 1); return r; } };
  await assert.rejects(makeSolanaSpeedReader().readSpeed({ day: "2026-12-09", portal: holed }), /missing/);
  const short = { ...g.portal, async stream(ds, q, from, to) { const r = await g.portal.stream(ds, q, from, to); return to - from > 40 ? r.slice(0, -1) : r; } };
  await assert.rejects(makeSolanaSpeedReader().readSpeed({ day: "2026-12-09", portal: short }), /not complete/);
});
