// Outage finder and speed reader (build/outages.mjs), on saved real headers and made-up gaps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { findOutages, makeSpeedReader, OUTAGE_SECONDS } from "./outages.mjs";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const T = (iso) => Date.parse(iso) / 1000;
const D0 = T("2026-12-09T00:00:00Z"), D1 = T("2026-12-10T00:00:00Z");
// blocks every `step` s from `from` to `to`, numbered from n
function run(from, to, step, n = 100) {
  const out = [];
  for (let t = from; t <= to; t += step) out.push({ number: n++, time: t });
  return out;
}
// the blocks up to the first one at or after `end`, as a read of a day ends
const upTo = (blocks, end) => blocks.slice(0, blocks.findIndex((x) => x.time >= end) + 1);
// a whole day of blocks with one gap of `gap` seconds starting at `at`
function dayWithGap(at, gap, step = 12) {
  const a = run(D0 - step, at, step, 100);
  const b = run(at + gap, D1 + step, step, a.at(-1).number + 1);
  const all = [...a, ...b];
  return all.slice(0, all.findIndex((x) => x.time >= D1) + 1); // up to the first block of the next day
}
// the same, as a Portal would serve it
function portalOf(blocks, ms = false) {
  return {
    async blockAt(ds, t) { return blocks.find((b) => b.time >= t).number; },
    async stream(ds, q, from, to) { return blocks.filter((b) => b.number >= from && b.number <= to).map((b) => ({ header: { number: b.number, timestamp: ms ? Math.round(b.time * 1000) : b.time } })); },
  };
}

test("a gap of exactly 60 seconds is not an outage; 61 seconds is", () => {
  assert.equal(OUTAGE_SECONDS, 60);
  assert.deepEqual(findOutages(dayWithGap(T("2026-12-09T10:00:00Z"), 60), D0, D1).outages, []);
  assert.deepEqual(findOutages(dayWithGap(T("2026-12-09T10:00:00Z"), 61), D0, D1).outages, [{ start: "2026-12-09T10:00:00Z", seconds: 61, inDay: 61 }]);
  // Tron's timestamps are in ms: 60.000 s is not an outage, 60.001 s is
  assert.deepEqual(findOutages(dayWithGap(T("2026-12-09T10:00:00Z"), 60.001, 3), D0, D1).outages, [{ start: "2026-12-09T10:00:00Z", seconds: 60.001, inDay: 60.001 }]);
});

test("a gap that crosses midnight UTC counts once, split between the two days", () => {
  // 23:58:00 on the 9th to 00:03:00 on the 10th: 2 min on the 9th, 3 min on the 10th
  const start = T("2026-12-09T23:58:00Z"), end = T("2026-12-10T00:03:00Z");
  const blocks = [...run(D0 - 12, start, 12, 100)];
  blocks.push(...run(end, D1 + 86_400 + 12, 12, blocks.at(-1).number + 1));
  const day9 = findOutages(blocks.filter((b) => b.time <= T("2026-12-10T00:03:00Z")), D0, D1);
  const day10 = findOutages(upTo(blocks.filter((b) => b.time >= start), D1 + 86_400), D1, D1 + 86_400);
  assert.deepEqual(day9.outages, [{ start: "2026-12-09T23:58:00Z", seconds: 300, inDay: 120 }]);
  assert.deepEqual(day10.outages, [{ start: "2026-12-09T23:58:00Z", seconds: 300, inDay: 180 }]);
});

test("the measured time between blocks is the day's average", () => {
  const r = findOutages(run(D0 - 12, D1, 12), D0, D1);
  assert.equal(r.blockSeconds, 12);
  assert.equal(r.blocks, 7200);
  // BNB Chain: several blocks share one second; the average still comes out right
  const bnb = [];
  for (let i = 0, n = 1; i <= 86_400 / 0.45 + 4; i++) bnb.push({ number: n++, time: Math.floor(D0 - 0.9 + i * 0.45) });
  assert.ok(Math.abs(findOutages(upTo(bnb, D1), D0, D1).blockSeconds - 0.45) < 0.001);
});

test("a day with no block at all is one outage over the whole day, with no block time", () => {
  const r = findOutages([{ number: 5, time: D0 - 3 }, { number: 6, time: D1 + 7 }], D0, D1);
  assert.deepEqual(r.outages, [{ start: "2026-12-08T23:59:57Z", seconds: 86_410, inDay: 86_400 }]);
  assert.equal(r.blocks, 0);
  assert.equal(r.blockSeconds, null);
});

test("an incomplete read is an error, never a day without outages", () => {
  const full = run(D0 - 12, D1, 12);
  assert.throws(() => findOutages(full.slice(1), D0, D1), /does not start before the day/);
  assert.throws(() => findOutages(full.slice(0, -2), D0, D1), /does not reach the end of the day/);
  const holed = [...full.slice(0, 50), ...full.slice(51)];
  assert.throws(() => findOutages(holed, D0, D1), /missing/);
  const back = full.map((b, i) => (i === 40 ? { ...b, time: b.time - 30 } : b));
  assert.throws(() => findOutages(back, D0, D1), /goes back in time/);
  assert.throws(() => findOutages([], D0, D1), /no block/);
});

// ── known past halts, from saved real headers (SQD Portal) ────────────────────────────────
// The fixtures hold the real headers around each halt. The rest of each day is filled with
// blocks at the chain's usual pace, so the reader runs on whole days as it does every night.
async function haltPortal(file, step) {
  const f = JSON.parse(await readFile(join(FIX, file), "utf8"));
  const last = f.first + f.times.length - 1, pad = Math.ceil((2 * 86_400) / step);
  const lo = f.first - pad, hi = last + pad;
  const timeOf = (n) => (n < f.first ? Math.floor(f.times[0] - step * (f.first - n)) : n > last ? Math.floor(f.times.at(-1) + step * (n - last)) : f.times[n - f.first]);
  return {
    async blockAt(ds, t) { // the first block at or after t
      let a = lo, b = hi;
      while (a < b) { const m = Math.floor((a + b) / 2); if (timeOf(m) >= t) b = m; else a = m + 1; }
      return a;
    },
    async stream(ds, query, from, to) {
      assert.equal(query.includeAllBlocks, true, "every block, not only blocks with matching transactions");
      const out = [];
      for (let n = from; n <= to; n++) out.push({ header: { number: n, timestamp: timeOf(n) } });
      return out;
    },
  };
}
const outagesOf = async (portal, ds, day) => (await makeSpeedReader({ dataset: ds, type: "evm", chunk: 5_000 }).readSpeed({ day, portal })).outages;

// BNB Chain, 6-7 Oct 2022: the validators stopped the chain after the exploit of its bridge
// (BSC Token Hub). Reported at https://www.theblock.co/post/175403 and /post/175437.
test("BNB Chain: the halt of 6-7 Oct 2022 is found, split across midnight UTC", async () => {
  const portal = await haltPortal("halt-bnb-2022-10-06.json", 3);
  assert.deepEqual(await outagesOf(portal, "binance-mainnet", "2022-10-06"), [{ start: "2022-10-06T22:13:14Z", seconds: 26_276, inDay: 6_406 }]);
  assert.deepEqual(await outagesOf(portal, "binance-mainnet", "2022-10-07"), [
    { start: "2022-10-06T22:13:14Z", seconds: 26_276, inDay: 19_870 },
    { start: "2022-10-07T05:36:43Z", seconds: 762, inDay: 762 },
  ]);
});

// Arbitrum One, 15 Dec 2023: the sequencer stalled under a surge of inscriptions.
// Reported at https://www.theblock.co/post/267950.
test("Arbitrum: the stall of 15 Dec 2023 gives 13 outages and 55.6 minutes", async () => {
  const portal = await haltPortal("halt-arbitrum-2023-12-15.json", 0.25);
  const o = await outagesOf(portal, "arbitrum-one", "2023-12-15");
  assert.equal(o.length, 13);
  assert.equal(o[0].start, "2023-12-15T15:52:39Z");
  assert.equal(o.at(-1).start, "2023-12-15T17:56:53Z");
  assert.equal(Math.round(o.reduce((s, x) => s + x.inDay, 0) / 6) / 10, 55.6);
  assert.ok(o.every((x) => x.seconds > 60));
});

// Ethereum and Tron: no halt in the data the Portal serves, so a made-up gap.
test("Ethereum: a made-up gap of 72 s (5 missed slots) is an outage; 4 missed slots (60 s) are not", async () => {
  const portal = (gap) => portalOf(dayWithGap(T("2026-12-09T08:00:00Z"), gap, 12));
  assert.deepEqual(await outagesOf(portal(72), "ethereum-mainnet", "2026-12-09"), [{ start: "2026-12-09T08:00:00Z", seconds: 72, inDay: 72 }]);
  assert.deepEqual(await outagesOf(portal(60), "ethereum-mainnet", "2026-12-09"), []);
});

test("Tron: a made-up gap in ms timestamps is read in seconds", async () => {
  const p = portalOf(dayWithGap(T("2026-12-09T08:00:00Z"), 90.5, 3), true);
  const portal = { blockAt: p.blockAt, async stream(ds, q, from, to) { assert.equal(q.type, "tron"); return p.stream(ds, q, from, to); } };
  const r = await makeSpeedReader({ dataset: "tron-mainnet", type: "tron" }).readSpeed({ day: "2026-12-09", portal });
  assert.deepEqual(r.outages, [{ start: "2026-12-09T08:00:00Z", seconds: 90.5, inDay: 90.5 }]);
  assert.ok(Math.abs(r.blockSeconds - 3) < 0.01);
});

test("a Portal error stops the read: the day is not read", async () => {
  const portal = { async blockAt() { return 10; }, async stream() { throw new Error("SQD Portal 0 stopped_early"); } };
  await assert.rejects(makeSpeedReader({ dataset: "ethereum-mainnet", type: "evm" }).readSpeed({ day: "2026-12-09", portal }), /stopped_early/);
});

test("a gap that ends exactly at midnight belongs to the day before only; one that starts at midnight to the day after only", () => {
  const ends = [...run(D0 - 12, T("2026-12-09T23:58:00Z"), 12), { number: 0, time: D1 }];
  ends.at(-1).number = ends.at(-2).number + 1;
  assert.deepEqual(findOutages(ends, D0, D1).outages, [{ start: "2026-12-09T23:58:00Z", seconds: 120, inDay: 120 }]);
  const after = [...ends, ...run(D1 + 120, D1 + 86_400, 12, ends.at(-1).number + 1)];
  // the 10th's read starts at the 23:58 block: the gap to 00:00:00 is not in it, the gap from 00:00:00 is
  const day10 = findOutages(upTo(after.filter((b) => b.time >= T("2026-12-09T23:58:00Z")), D1 + 86_400), D1, D1 + 86_400);
  assert.deepEqual(day10.outages, [{ start: "2026-12-10T00:00:00Z", seconds: 120, inDay: 120 }]);
});

test("a day whose blocks all fall in one second has no measurable block time", () => {
  assert.equal(findOutages([{ number: 1, time: D0 - 5 }, { number: 2, time: D0 + 10 }, { number: 3, time: D0 + 10 }, { number: 4, time: D1 + 1 }], D0, D1).blockSeconds, null);
});

// ---- reading the day's ranges a few at a time (issue #13) ----
test("the day's block ranges are read a few at a time, and give the same result as one by one", async () => {
  const p = await haltPortal("halt-bnb-2022-10-06.json", 3);
  let running = 0, most = 0;
  const slow = { blockAt: p.blockAt, async stream(ds, q, from, to) { running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, (from * 7) % 5)); running--; return p.stream(ds, q, from, to); } };
  const read = (portal, parallel) => makeSpeedReader({ dataset: "binance-mainnet", type: "evm", chunk: 2_000, parallel }).readSpeed({ day: "2022-10-07", portal });
  const together = await read(slow, 4);
  assert.equal(most, 4, "up to 4 ranges at once");
  assert.deepEqual(together, await read(p, 1));
});
