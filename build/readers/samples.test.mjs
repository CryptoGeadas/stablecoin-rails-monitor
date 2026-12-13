// Tests for reading a day's samples a few at a time (samples.mjs). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readSamples, mapLimit, SAMPLE_PARALLEL } from "./samples.mjs";
import { makeEvmReader } from "./evm.mjs";

const D0 = Date.parse("2026-12-09T00:00:00Z") / 1000;
const starts = Array.from({ length: 24 }, (_, i) => D0 + i * 3600);

// a fake Portal whose stream answers wait until released, to see how many run at once
function slowPortal() {
  const waiting = [];
  let running = 0, most = 0;
  return {
    waiting, most: () => most,
    blockAt: async (ds, sec) => 1000 + (sec - D0),
    stream: (ds, q, from, to) => new Promise((resolve) => {
      running++; most = Math.max(most, running);
      waiting.push(() => { running--; resolve([{ header: { number: from }, transactions: [{ n: from }] }, { header: { number: to } }]); });
    }),
  };
}
const tick = () => new Promise((r) => setImmediate(r));

test("samples are read a few at a time: one slow answer does not hold up the next samples", async () => {
  const p = slowPortal();
  const run = readSamples({ portal: p, dataset: "binance-mainnet", query: {}, starts, seconds: 300, chain: "BNB Chain", day: "2026-12-09" });
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(p.waiting.length, SAMPLE_PARALLEL, "the first samples all started before any answered");
  // answer them in any order; the rest follow, never more than SAMPLE_PARALLEL at once
  while (p.waiting.length) { p.waiting.pop()(); for (let i = 0; i < 5; i++) await tick(); }
  const r = await run;
  assert.equal(p.most(), SAMPLE_PARALLEL);
  assert.equal(r.samples.length, 24);
  // results stay in the samples' order, whatever order the answers came in
  assert.deepEqual(r.samples.map((b) => b[0].header.number), starts.map((s) => 1000 + (s - D0)));
});

test("the first failed sample fails the day, and no new sample starts after it", async () => {
  let calls = 0;
  const portal = { blockAt: async (ds, sec) => 1000 + (sec - D0), stream: async () => { calls++; throw new Error("SQD Portal 529 overloaded"); } };
  await assert.rejects(readSamples({ portal, dataset: "x", query: {}, starts, seconds: 300, chain: "BNB Chain", day: "2026-12-09" }), /529/);
  assert.ok(calls <= SAMPLE_PARALLEL, `${calls} samples started`);
});

test("mapLimit keeps the order of its items", async () => {
  assert.deepEqual(await mapLimit([30, 10, 20], 2, async (ms) => { await new Promise((r) => setTimeout(r, ms)); return ms; }), [30, 10, 20]);
  assert.deepEqual(await mapLimit([], 4, async () => 1), []);
});

test("an EVM day read a few samples at a time gives the same fees as one by one", async () => {
  const USDT = "0x55d398326f99059ff775485246999027b3197955";
  const tx = (gas) => ({ to: USDT, gasUsed: String(gas), effectiveGasPrice: "0x" + (10n ** 8n).toString(16), status: 1 });
  const portal = (delay) => ({
    blockAt: async (ds, sec) => 1000 + (sec - D0),
    stream: async (ds, q, from, to) => { await new Promise((r) => setTimeout(r, delay(from))); return [{ header: { number: from }, transactions: [tx(21_000 + (from % 97)), tx(51_000 + (from % 89))] }, { header: { number: to } }]; },
  });
  const reader = makeEvmReader({ chain: "BNB Chain", dataset: "binance-mainnet", gasCoin: "coingecko:binancecoin", rails: [{ id: "usdt-bnb", token: USDT }] });
  const a = await reader.readDay({ day: "2026-12-09", portal: portal((from) => (from % 7)), priceOf: async () => 600 });
  const b = await reader.readDay({ day: "2026-12-09", portal: portal(() => 0), priceOf: async () => 600 });
  assert.equal(a.fees["usdt-bnb"].length, 48);
  assert.deepEqual(a, b);
});

// ---- a failed sample stops the chain's other reads (review of issue #13) ----
import { createPortal } from "../portal.mjs";

test("once one sample fails, the chain's other reads stop retrying instead of taking the shared limit", async () => {
  let requests = 0;
  const fetchImpl = async (url, init) => {
    requests++;
    if (url.includes("/timestamps/")) return new Response(JSON.stringify({ block_number: 1000 + Number(url.split("/timestamps/")[1].split("/")[0]) - D0 }));
    const { fromBlock } = JSON.parse(init.body);
    // the first sample has a bad request; the others are refused as overloaded, again and again
    if (fromBlock === 1000) return new Response(JSON.stringify({ error: { code: "invalid_request", message: "bad" } }), { status: 400 });
    return new Response(JSON.stringify({ error: { code: "overloaded" } }), { status: 529, headers: { "retry-after": "10" } });
  };
  const portal = createPortal({ fetchImpl, sleep: () => new Promise((r) => setImmediate(r)), now: () => 0, minGapMs: 0 });
  await assert.rejects(readSamples({ portal, dataset: "binance-mainnet", query: {}, starts, seconds: 300, chain: "BNB Chain", day: "2026-12-09" }), /400/);
  await new Promise((r) => setTimeout(r, 50));
  const after = requests;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(requests, after, "no request after the failure");
  // 48 lookups, the failed read, and at most one more try for each of the 3 others in flight
  assert.ok(requests <= 48 + 1 + 3 * 2, `${requests} requests`);
});

test("a number of reads at a time below 1 is an error, not a hang", async () => {
  await assert.rejects(mapLimit([1], 0, async () => 1), /at least 1/);
});
