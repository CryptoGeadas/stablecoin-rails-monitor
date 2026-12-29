import { test } from "node:test";
import assert from "node:assert/strict";
import { runDay, previousDay } from "./job.mjs";

const quiet = { log() {}, error() {} };
const transfers = (usd, n = 40) => Array.from({ length: n }, () => ({ usd, newWallet: false }));
const reader = (chain, rails, fees) => ({ chain, rails: rails.map((id) => ({ id })), readDay: async () => (typeof fees === "function" ? fees() : { fees }) });

test("the job builds the previous full UTC day", () => {
  assert.equal(previousDay(Date.parse("2026-12-10T03:17:00Z")), "2026-12-09");
  assert.equal(previousDay(Date.parse("2026-12-10T00:00:00Z")), "2026-12-09");
  assert.equal(previousDay(Date.parse("2026-12-10T23:59:59Z")), "2026-12-09");
});

test("each rail of each chain gets one history row for the day, from its fee figures", async () => {
  const r = await runDay({ day: "2026-12-09", readers: [reader("Ethereum", ["usdt-ethereum", "usdc-ethereum"], { "usdt-ethereum": transfers(0.03), "usdc-ethereum": transfers(0.016) })], log: quiet });
  assert.deepEqual(r.rows, [
    { day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.03, transfers: 40 },
    { day: "2026-12-09", rail: "usdc-ethereum", median: 0.016, high: 0.016, transfers: 40 },
  ]);
  assert.deepEqual(r.failed, []);
});

test("one failed chain leaves the other chains' rows untouched and is reported", async () => {
  const r = await runDay({
    day: "2026-12-09",
    readers: [reader("Tron", ["usdt-tron"], () => { throw new Error("Portal stopped early"); }), reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) })],
    log: quiet,
  });
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum"]);
  assert.deepEqual(r.failed, [{ chain: "Tron", reason: "Portal stopped early" }]);
});

test("a reader that returns no list for one of its rails fails that chain, not with a zero", async () => {
  const r = await runDay({ day: "2026-12-09", readers: [reader("Ethereum", ["usdt-ethereum", "usdc-ethereum"], { "usdt-ethereum": transfers(0.03) })], log: quiet });
  assert.deepEqual(r.rows, []);
  assert.equal(r.failed[0].chain, "Ethereum");
});

import { runDaily } from "./job.mjs";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdt-tron", chain: "Tron", coin: "USDT" }];
const NOW = Date.parse("2026-12-10T03:17:00Z");
async function files(t) {
  const dir = await mkdtemp(join(tmpdir(), "rails-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { historyPath: join(dir, "history", "rails.jsonl"), latestPath: join(dir, "site", "data", "latest.json") };
}
const quietWarn = { ...quiet, warn() {} };
const eth = reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) });
const tronDown = reader("Tron", ["usdt-tron"], () => { throw new Error("Portal stopped early"); });

test("running the same day twice gives byte-identical files", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn });
  const h1 = await readFile(f.historyPath, "utf8"), l1 = await readFile(f.latestPath, "utf8");
  await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn });
  assert.equal(await readFile(f.historyPath, "utf8"), h1);
  assert.equal(await readFile(f.latestPath, "utf8"), l1);
});

test("a failed chain still writes the other chains and reports the failure", async (t) => {
  const f = await files(t);
  const r = await runDaily({ day: "2026-12-09", readers: [tronDown, eth], rails: RAILS, ...f, now: NOW, log: quietWarn });
  assert.deepEqual(r.failed.map((x) => x.chain), ["Tron"]);
  const data = JSON.parse(await readFile(f.latestPath, "utf8"));
  assert.equal(data.rails.find((x) => x.id === "usdt-ethereum").cost.usd, 0.03);
  assert.match(data.rails.find((x) => x.id === "usdt-tron").cost.notMeasured, /No day read/);
});

test("a broken history row means nothing is written", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-08", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn });
  const broken = (await readFile(f.historyPath, "utf8")).replace('"median":0.03', '"median":-1');
  await writeFile(f.historyPath, broken);
  const latest = await readFile(f.latestPath, "utf8");
  await assert.rejects(runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn }), /history row/);
  assert.equal(await readFile(f.historyPath, "utf8"), broken);
  assert.equal(await readFile(f.latestPath, "utf8"), latest);
});

test("a day that has not ended yet is refused", async (t) => {
  const f = await files(t);
  await assert.rejects(runDaily({ day: "2026-12-10", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn }), /not ended/);
  await assert.rejects(runDaily({ day: "10 Dec", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn }), /not a day/);
});

test("a chain that measures new wallets also gets the new-wallet cost and count in its rows", async () => {
  const sol = { ...reader("Solana", ["usdc-solana"], { "usdc-solana": [...transfers(0.0005), ...Array.from({ length: 25 }, () => ({ usd: 0.15, newWallet: true }))] }), measuresNewWallet: true };
  const r = await runDay({ day: "2026-12-09", readers: [sol], log: quiet });
  assert.deepEqual(r.rows, [{ day: "2026-12-09", rail: "usdc-solana", median: 0.0005, high: 0.0005, transfers: 40, newWallet: 0.15, newTransfers: 25 }]);
});

// ---- Tron (issue #6) ----
import { makeTronReader } from "./readers/tron.mjs";
import { RAILS as LIVE_RAILS } from "./rails.mjs";

test("a Tron day gives the burn-price cost, the new-wallet cost and the staked or rented share in its history row", async () => {
  // per sample: 1 sender burned TRX at 100 sun per energy, 8 used staked energy, 1 paid a new wallet
  const t = (total, burned) => ({ result: "SUCCESS", energyFee: burned ? String(total * 100) : null, energyUsage: burned ? null : String(total), energyUsageTotal: String(total), originEnergyUsage: null, netFee: burned ? "345000" : null });
  const d0 = Date.parse("2026-12-09T00:00:00Z") / 1000;
  const portal = {
    blockAt: async (ds, sec) => 1000 + Math.floor((sec - d0) / 3),
    stream: async (ds, q, from, to) => [{ header: { number: from }, transactions: [t(64_285, true), ...Array.from({ length: 8 }, () => t(64_285, false)), t(130_285, false)] }, { header: { number: to } }],
  };
  const tron = makeTronReader({ chain: "Tron", dataset: "tron-mainnet", gasCoin: "coingecko:tron", rails: [{ id: "usdt-tron", coin: "USDT", contract: "41a614f803b6fd780986a42c78ec9c7f77e6ded13c" }] });
  const r = await runDay({ day: "2026-12-09", readers: [tron], portal, priceOf: async () => 0.25, log: quiet });
  const [row] = r.rows;
  assert.equal(row.rail, "usdt-tron");
  assert.ok(Math.abs(row.median - 1.693375) < 1e-9);
  assert.ok(Math.abs(row.newWallet - ((130_285 * 100 + 345_000) / 1e6) * 0.25) < 1e-9);
  assert.equal(row.transfers, 216);
  assert.equal(row.newTransfers, 24);
  assert.equal(row.stakedShare, 0.9);
});

test("the rail list has USDT on Tron as a burn-price rail with a new-wallet cost", () => {
  assert.deepEqual(LIVE_RAILS.find((r) => r.id === "usdt-tron"), { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, burnPrice: true, outages: true });
  assert.deepEqual(LIVE_RAILS.filter((r) => r.burnPrice).map((r) => r.id), ["usdt-tron"]);
});

test("a burn-price reader whose transfers do not say whether they burned TRX fails its day; other chains still give rows", async () => {
  const tronBad = { ...reader("Tron", ["usdt-tron"], { "usdt-tron": transfers(1.8) }), burnPrice: true };
  const r = await runDay({ day: "2026-12-09", readers: [tronBad, reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) })], log: quiet });
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum"]);
  assert.equal(r.failed[0].chain, "Tron");
  assert.match(r.failed[0].reason, /burned/);
});

// ---- Second slot, data checks, saving per chain (issue #13) ----
import { saveRows } from "./job.mjs";

const RAILS3 = [...RAILS, { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC" }];
const counted = (r) => { const out = { ...r, calls: 0 }; out.readDay = async (a) => { out.calls++; return r.readDay(a); }; return out; };
const eth2 = () => counted(reader("Ethereum", ["usdt-ethereum", "usdc-ethereum"], { "usdt-ethereum": transfers(0.03), "usdc-ethereum": transfers(0.02) }));
const tronOk = () => counted(reader("Tron", ["usdt-tron"], { "usdt-tron": transfers(1.8) }));

test("the second slot does nothing when the day is complete: no read, no write", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [eth2(), tronOk()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  const h = await readFile(f.historyPath, "utf8"), l = await readFile(f.latestPath, "utf8");
  const e = eth2(), tr = tronOk();
  const r = await runDaily({ day: "2026-12-09", readers: [e, tr], rails: RAILS3, ...f, now: NOW + 8 * 3_600_000, log: quietWarn });
  assert.equal(r.nothingToDo, true);
  assert.deepEqual([e.calls, tr.calls], [0, 0]);
  assert.equal(await readFile(f.historyPath, "utf8"), h);
  assert.equal(await readFile(f.latestPath, "utf8"), l, "not even the generated time changes");
});

test("otherwise the second slot reads only the chains with a rail missing for the day", async (t) => {
  const f = await files(t);
  const first = await runDaily({ day: "2026-12-09", readers: [tronDown, eth2()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  assert.deepEqual(first.failed.map((x) => x.chain), ["Tron"]);
  const e = eth2(), tr = tronOk();
  const second = await runDaily({ day: "2026-12-09", readers: [e, tr], rails: RAILS3, ...f, now: NOW + 8 * 3_600_000, log: quietWarn });
  assert.deepEqual([e.calls, tr.calls], [0, 1]);
  assert.deepEqual(second.read, ["Tron"]);
  const rows = (await readFile(f.historyPath, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((x) => x.rail).sort(), ["usdc-ethereum", "usdt-ethereum", "usdt-tron"]);
  const data = JSON.parse(await readFile(f.latestPath, "utf8"));
  assert.equal(data.rails.find((x) => x.id === "usdt-tron").cost.usd, 1.8);
});

test("a chain is saved as soon as it is read, so a job cut off later keeps it", async (t) => {
  const f = await files(t);
  let release;
  const slow = reader("Tron", ["usdt-tron"], () => new Promise((res) => { release = () => res({ fees: { "usdt-tron": transfers(1.8) } }); }));
  const run = runDaily({ day: "2026-12-09", readers: [slow, eth2()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  // the page data file is written after the history, so wait for it (a slow machine needs longer)
  for (let i = 0; i < 400 && !(await readFile(f.latestPath, "utf8").catch(() => "")).includes("usdt-ethereum"); i++) await new Promise((r) => setTimeout(r, 10));
  const mid = await readFile(f.historyPath, "utf8");
  assert.match(mid, /usdt-ethereum/);
  assert.doesNotMatch(mid, /usdt-tron/);
  assert.equal(JSON.parse(await readFile(f.latestPath, "utf8")).rails.find((x) => x.id === "usdt-ethereum").cost.usd, 0.03, "the page data too");
  release();
  await run;
  assert.match(await readFile(f.historyPath, "utf8"), /usdt-tron/);
});

test("a row that fails the data checks is not written and is reported; the chain's other rails are", async (t) => {
  const f = await files(t);
  const half = reader("Ethereum", ["usdt-ethereum", "usdc-ethereum"], { "usdt-ethereum": transfers(0.03), "usdc-ethereum": [] });
  const r = await runDaily({ day: "2026-12-09", readers: [half, tronOk()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  assert.deepEqual(r.refused.map((x) => x.rail), ["usdc-ethereum"]);
  assert.match(r.refused[0].reason, /empty samples/);
  const hist = await readFile(f.historyPath, "utf8");
  assert.doesNotMatch(hist, /usdc-ethereum/);
  assert.match(hist, /usdt-ethereum/);
  assert.match(hist, /usdt-tron/);
});

test("an incomplete day is kept out of the figures and bands: the rail keeps its complete days", async (t) => {
  const f = await files(t);
  for (const day of ["2026-12-07", "2026-12-08"]) await runDaily({ day, readers: [eth2(), tronOk()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  // the read of the 9th stops part-way (the job's deadline, or the Portal not holding the whole day yet)
  const cut = reader("Tron", ["usdt-tron"], () => { throw new Error("SQD Portal 0 out_of_time: the job's deadline was reached before this read finished"); });
  const r = await runDaily({ day: "2026-12-09", readers: [cut, eth2()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  assert.match(r.failed[0].reason, /out_of_time/);
  const tron = JSON.parse(await readFile(f.latestPath, "utf8")).rails.find((x) => x.id === "usdt-tron");
  assert.equal(tron.lastDay, "2026-12-08");
  assert.deepEqual(tron.cost, { usd: 1.8, band: "weak", label: "Weak", days: 2 });
  assert.equal(tron.transfers, null, "no count for a day it was not read");
});

test("saving rows again on a history that moved keeps the other run's rows (a safe data commit)", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [eth2()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  // this run read Tron; meanwhile main got the Ethereum rows from another run
  const mine = [{ day: "2026-12-09", rail: "usdt-tron", median: 1.8, high: 1.8, transfers: 40 }];
  await saveRows({ rows: mine, rails: RAILS3, ...f, now: NOW });
  const rails = (await readFile(f.historyPath, "utf8")).trim().split("\n").map((l) => JSON.parse(l).rail).sort();
  assert.deepEqual(rails, ["usdc-ethereum", "usdt-ethereum", "usdt-tron"]);
  assert.equal(JSON.parse(await readFile(f.latestPath, "utf8")).rails.find((x) => x.id === "usdt-tron").cost.usd, 1.8);
});

test("a chain whose save fails is reported, and every other chain is still saved", async (t) => {
  const f = await files(t);
  // the page's rail list says Tron uses the burn price, but this reader gives no staked share:
  // the row passes the day checks and is refused by the publisher's check when it is saved
  const rails = [...RAILS3.filter((r) => r.id !== "usdt-tron"), { id: "usdt-tron", chain: "Tron", coin: "USDT", burnPrice: true }];
  let release;
  const slowEth = reader("Ethereum", ["usdt-ethereum", "usdc-ethereum"], () => new Promise((res) => { release = () => res({ fees: { "usdt-ethereum": transfers(0.03), "usdc-ethereum": transfers(0.02) } }); }));
  const run = runDaily({ day: "2026-12-09", readers: [tronOk(), slowEth], rails, ...f, now: NOW, log: quietWarn });
  await new Promise((r) => setTimeout(r, 20));
  release();
  const r = await run;
  assert.deepEqual(r.refused.map((x) => x.rail), ["usdt-tron"]);
  assert.match(r.refused[0].reason, /not saved: .*staked or rented share/);
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum", "usdc-ethereum"]);
  const hist = await readFile(f.historyPath, "utf8");
  assert.match(hist, /usdc-ethereum/);
  assert.doesNotMatch(hist, /usdt-tron/);
});

test("a recent day that both slots missed is reported as a gap until it is read; days before a rail's first row are not", async (t) => {
  const f = await files(t);
  const later = Date.parse("2026-12-12T03:17:00Z");
  await runDaily({ day: "2026-12-08", readers: [eth2()], rails: RAILS3, ...f, now: later, log: quietWarn });
  await runDaily({ day: "2026-12-10", readers: [eth2(), tronOk()], rails: RAILS3, ...f, now: later, log: quietWarn });
  const r = await runDaily({ day: "2026-12-11", readers: [eth2(), tronOk()], rails: RAILS3, ...f, now: later, log: quietWarn });
  assert.deepEqual(r.gaps, [{ day: "2026-12-09", rails: ["usdt-ethereum", "usdc-ethereum"] }], "Tron started on the 10th, so it has no gap");
  const filled = await runDaily({ day: "2026-12-09", readers: [eth2(), tronOk()], rails: RAILS3, ...f, now: later, log: quietWarn });
  assert.deepEqual(filled.read, ["Ethereum", "Tron"], "a run by hand reads the chains with a rail missing that day (Tron too: it has no row for the 9th)");
  assert.deepEqual(filled.gaps, []);
});

test("a very large jump the owner accepted is written; without that it is refused", async (t) => {
  const f = await files(t);
  for (const day of ["2026-12-05", "2026-12-06", "2026-12-07"]) await runDaily({ day, readers: [eth2()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  const cheap = () => reader("Ethereum", ["usdt-ethereum", "usdc-ethereum"], { "usdt-ethereum": transfers(0.0003), "usdc-ethereum": transfers(0.02) });
  const no = await runDaily({ day: "2026-12-08", readers: [cheap()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  assert.deepEqual(no.refused.map((x) => x.rail), ["usdt-ethereum"]);
  assert.match(no.refused[0].reason, /very large jump/);
  const yes = await runDaily({ day: "2026-12-08", readers: [cheap()], rails: RAILS3, ...f, now: NOW, log: quietWarn, acceptJump: ["usdt-ethereum"] });
  assert.deepEqual(yes.refused, []);
  assert.deepEqual(yes.rows.map((x) => [x.rail, x.median]), [["usdt-ethereum", 0.0003]], "usdc-ethereum has its row from the first run");
});

test("yesterday is never a gap: a run by hand for an older day, before today's slots, reports none", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [eth2(), tronOk()], rails: RAILS3, ...f, now: NOW, log: quietWarn });
  // 01:00 on the 11th: the 10th is not read yet because its slots have not run
  const r = await runDaily({ day: "2026-12-09", readers: [eth2(), tronOk()], rails: RAILS3, ...f, now: Date.parse("2026-12-11T01:00:00Z"), log: quietWarn });
  assert.equal(r.nothingToDo, true);
  assert.deepEqual(r.gaps, []);
});

// ---- Speed and outages (issue #9): a second part per chain, read and saved on its own ----
const SPEED_RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT", outages: true }, { id: "usdt-tron", chain: "Tron", coin: "USDT", outages: true }];
const day9 = (outages = []) => ({ blocks: 7_200, blockSeconds: 12, outages });
const withSpeed = (r, speed) => {
  const out = counted(r);
  out.speedCalls = 0;
  out.readSpeed = async (a) => { out.speedCalls++; return typeof speed === "function" ? speed(a) : speed; };
  return out;
};
const chainsOf = async (f) => (await readFile(join(dirname(f.historyPath), "chains.jsonl"), "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
import { dirname } from "node:path";

test("a chain's speed and outages are read with its fees and saved as one chain row per day", async (t) => {
  const f = await files(t);
  const e = withSpeed(reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) }), day9([{ start: "2026-12-09T10:00:00Z", seconds: 90, inDay: 90 }]));
  const r = await runDaily({ day: "2026-12-09", readers: [e], rails: SPEED_RAILS.slice(0, 1), ...f, now: NOW, log: quietWarn });
  assert.deepEqual(r.failed, []);
  assert.deepEqual(await chainsOf(f), [{ day: "2026-12-09", chain: "Ethereum", blocks: 7_200, blockSeconds: 12, outages: [{ start: "2026-12-09T10:00:00Z", seconds: 90, inDay: 90 }] }]);
  const eth = JSON.parse(await readFile(f.latestPath, "utf8")).rails[0];
  assert.deepEqual(eth.outages.days90, { minutes: 1.5, count: 1, daysRead: 1 });
  assert.equal(eth.final.from, "chain rules");
});

test("the job's deadline reaches the speed readers, for reads off the Portal (Base's public RPC)", async (t) => {
  const f = await files(t);
  let seen;
  const e = withSpeed(reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) }), (a) => { seen = a.deadline; return day9(); });
  await runDaily({ day: "2026-12-09", readers: [e], rails: SPEED_RAILS.slice(0, 1), ...f, now: NOW, log: quietWarn, deadline: 12_345 });
  assert.equal(seen, 12_345);
});

test("a failed speed read is reported as not read: the fees are still saved, and the outages show no day read, never zero", async (t) => {
  const f = await files(t);
  const e = withSpeed(reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) }), () => { throw new Error("block 105 is missing (next block read: 106)"); });
  const r = await runDaily({ day: "2026-12-09", readers: [e], rails: SPEED_RAILS.slice(0, 1), ...f, now: NOW, log: quietWarn });
  assert.deepEqual(r.failed, [{ chain: "Ethereum", part: "speed and outages", reason: "block 105 is missing (next block read: 106)" }]);
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum"]);
  const eth = JSON.parse(await readFile(f.latestPath, "utf8")).rails[0];
  assert.deepEqual(eth.outages.days90, { minutes: null, count: null, daysRead: 0 });
  assert.equal(eth.outages.strip.at(-1).state, "notRead");
  assert.equal(eth.cost.usd, 0.03);
});

test("the second slot reads only the part that is missing: speed alone, or fees alone", async (t) => {
  const f = await files(t);
  const ethFees = () => reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) });
  const tronFees = () => reader("Tron", ["usdt-tron"], { "usdt-tron": transfers(1.8) });
  // first slot: Ethereum's speed read fails, Tron's fees fail
  await runDaily({ day: "2026-12-09", readers: [withSpeed(ethFees(), () => { throw new Error("stopped_early"); }), withSpeed(reader("Tron", ["usdt-tron"], () => { throw new Error("stopped_early"); }), day9())], rails: SPEED_RAILS, ...f, now: NOW, log: quietWarn });
  const e = withSpeed(ethFees(), day9()), tr = withSpeed(tronFees(), day9());
  const r = await runDaily({ day: "2026-12-09", readers: [e, tr], rails: SPEED_RAILS, ...f, now: NOW + 8 * 3_600_000, log: quietWarn });
  assert.deepEqual([e.calls, e.speedCalls, tr.calls, tr.speedCalls], [0, 1, 1, 0]);
  assert.deepEqual(r.failed, []);
  assert.deepEqual((await chainsOf(f)).map((x) => x.chain), ["Ethereum", "Tron"]);
  // both parts there: nothing to do
  const again = await runDaily({ day: "2026-12-09", readers: [withSpeed(ethFees(), day9()), withSpeed(tronFees(), day9())], rails: SPEED_RAILS, ...f, now: NOW + 9 * 3_600_000, log: quietWarn });
  assert.equal(again.nothingToDo, true);
});

test("a chain row that fails the data checks is not written and is reported", async (t) => {
  const f = await files(t);
  const e = withSpeed(reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) }), { blocks: 7_200, blockSeconds: 12, outages: [{ start: "2026-12-09T10:00:00Z", seconds: 30, inDay: 30 }] });
  const r = await runDaily({ day: "2026-12-09", readers: [e], rails: SPEED_RAILS.slice(0, 1), ...f, now: NOW, log: quietWarn });
  assert.deepEqual(r.refused.map((x) => x.rail), ["Ethereum speed and outages"]);
  assert.match(r.refused[0].reason, /impossible outage/);
  assert.deepEqual(await chainsOf(f).catch(() => []), []);
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum"]);
});

test("a recent day without a chain row is reported as a gap of that chain's speed and outages", async (t) => {
  const f = await files(t);
  const later = Date.parse("2026-12-12T03:17:00Z");
  const e = () => withSpeed(reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) }), day9());
  await runDaily({ day: "2026-12-08", readers: [e()], rails: SPEED_RAILS.slice(0, 1), ...f, now: later, log: quietWarn });
  await runDaily({ day: "2026-12-09", readers: [withSpeed(reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) }), () => { throw new Error("x"); })], rails: SPEED_RAILS.slice(0, 1), ...f, now: later, log: quietWarn });
  const r = await runDaily({ day: "2026-12-10", readers: [e()], rails: SPEED_RAILS.slice(0, 1), ...f, now: later, log: quietWarn });
  assert.deepEqual(r.gaps, [{ day: "2026-12-09", rails: ["Ethereum speed and outages"] }]);
});

test("saving chain rows on a history that moved keeps the other run's chain rows, and leaves the rail file alone", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [withSpeed(reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) }), day9())], rails: SPEED_RAILS, ...f, now: NOW, log: quietWarn });
  const rails = await readFile(f.historyPath, "utf8");
  await saveRows({ rows: [], chainRows: [{ day: "2026-12-09", chain: "Tron", ...day9() }], rails: SPEED_RAILS, ...f, now: NOW });
  assert.deepEqual((await chainsOf(f)).map((x) => x.chain), ["Ethereum", "Tron"]);
  assert.equal(await readFile(f.historyPath, "utf8"), rails);
  assert.equal(JSON.parse(await readFile(f.latestPath, "utf8")).rails.find((x) => x.id === "usdt-tron").outages.days90.daysRead, 1);
});

test("a rail gap and a speed gap on the same day are one entry", async (t) => {
  const f = await files(t);
  const later = Date.parse("2026-12-12T03:17:00Z");
  const e = () => withSpeed(reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) }), day9());
  await runDaily({ day: "2026-12-08", readers: [e()], rails: SPEED_RAILS.slice(0, 1), ...f, now: later, log: quietWarn });
  const r = await runDaily({ day: "2026-12-10", readers: [e()], rails: SPEED_RAILS.slice(0, 1), ...f, now: later, log: quietWarn });
  assert.deepEqual(r.gaps, [{ day: "2026-12-09", rails: ["usdt-ethereum", "Ethereum speed and outages"] }]);
});

// ── incidents from status pages ──
import { STATUS_PAGES, mergeIncidents } from "./incidents.mjs";
const INC_RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-base", chain: "Base", coin: "USDC" }];
const baseFees = () => counted(reader("Base", ["usdc-base"], { "usdc-base": transfers(0.0004) }));
const feed = '{"incidents":[{"id":"314ld3l8pm1w","name":"Base Mainnet withdrawal delays","created_at":"2026-12-05T22:24:50Z","impact":"major","components":[]}]}';
// a fetch that answers the Base feed with `body` (or fails), counting its calls
const feedFetch = (body) => { const f = async (url) => { f.calls++; if (url !== STATUS_PAGES.Base.feed) throw new Error(`unexpected ${url}`); if (body instanceof Error) throw body; return { ok: true, status: 200, text: async () => body }; }; f.calls = 0; return f; };
const incidentsPath = (f) => join(dirname(f.historyPath), "incidents.json");
const pageRail = async (f, id) => JSON.parse(await readFile(f.latestPath, "utf8")).rails.find((r) => r.id === id);

test("the daily run reads each chain's status page and puts its incidents in the page data", async (t) => {
  const f = await files(t);
  const fetchImpl = feedFetch(feed);
  const r = await runDaily({ day: "2026-12-09", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl, ...f, now: NOW, log: quietWarn });
  assert.deepEqual(r.failed, []);
  assert.equal(fetchImpl.calls, 1, "only chains with a feed are read: Ethereum has no status page");
  assert.deepEqual((await pageRail(f, "usdc-base")).incidents, { page: "https://status.base.org", day: "2026-12-09", list: [{ day: "2026-12-05", title: "Base Mainnet withdrawal delays", link: "https://status.base.org/incidents/314ld3l8pm1w" }], since: "2026-12-05" });
  assert.equal((await pageRail(f, "usdt-ethereum")).incidents.noPage, true);
  assert.equal(JSON.parse(await readFile(incidentsPath(f), "utf8")).Base.day, "2026-12-09");
});

test("a status page that cannot be read is reported as not read; every other part is still saved", async (t) => {
  const f = await files(t);
  const r = await runDaily({ day: "2026-12-09", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: feedFetch(new Error("getaddrinfo ENOTFOUND status.base.org")), ...f, now: NOW, log: quietWarn });
  assert.equal(r.failed.length, 1);
  assert.deepEqual([r.failed[0].chain, r.failed[0].part], ["Base", "incidents"]);
  assert.match(r.failed[0].reason, /ENOTFOUND/);
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum", "usdc-base"]);
  const inc = (await pageRail(f, "usdc-base")).incidents;
  assert.match(inc.notRead, /ENOTFOUND/);
  assert.equal(inc.list, undefined, "never shown as a clean record");
});

test("the second slot reads a status page again only when the first read failed", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: feedFetch(new Error("timed out after 15 s")), ...f, now: NOW, log: quietWarn });
  const second = feedFetch(feed), b = baseFees();
  const r = await runDaily({ day: "2026-12-09", readers: [eth, b], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: second, ...f, now: NOW + 8 * 3_600_000, log: quietWarn });
  assert.deepEqual([second.calls, b.calls, r.nothingToDo], [1, 0, false]);
  const inc = (await pageRail(f, "usdc-base")).incidents;
  assert.deepEqual([inc.list.length, inc.day, inc.notRead], [1, "2026-12-09", undefined], "a good retry clears could not be read");
  assert.deepEqual(r.incidentsRead, ["Base"]);
  const third = feedFetch(feed);
  const again = await runDaily({ day: "2026-12-09", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: third, ...f, now: NOW + 9 * 3_600_000, log: quietWarn });
  assert.deepEqual([third.calls, again.nothingToDo], [0, true]);
});

test("a failed read after a good one keeps the last good list apart, marked not read", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-08", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: feedFetch(feed), ...f, now: NOW, log: quietWarn });
  await runDaily({ day: "2026-12-09", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: feedFetch("<html>maintenance</html>"), ...f, now: NOW, log: quietWarn });
  const inc = (await pageRail(f, "usdc-base")).incidents;
  assert.equal(inc.failedDay, "2026-12-09");
  assert.match(inc.notRead, /not JSON/);
  assert.equal(inc.last.day, "2026-12-08");
});

test("saving rows on a history that moved keeps this run's incidents read (a safe data commit)", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: feedFetch(feed), ...f, now: NOW, log: quietWarn });
  const ours = JSON.parse(await readFile(incidentsPath(f), "utf8"));
  const older = { Base: { day: "2026-12-08", page: "https://status.base.org", incidents: [] } };
  assert.deepEqual(mergeIncidents(older, ours), ours);
  assert.deepEqual(mergeIncidents(ours, older), ours, "an older read never replaces a newer one");
  await saveRows({ rows: [], rails: INC_RAILS, ...f, now: NOW, incidents: mergeIncidents(older, ours), writeIncidents: true });
  assert.equal((await pageRail(f, "usdc-base")).incidents.day, "2026-12-09");
});

test("a broken incidents file stops the run before any read", async (t) => {
  const f = await files(t);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(dirname(incidentsPath(f)), { recursive: true });
  await writeFile(incidentsPath(f), "{ broken");
  const fetchImpl = feedFetch(feed), b = baseFees();
  await assert.rejects(runDaily({ day: "2026-12-09", readers: [eth, b], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl, ...f, now: NOW, log: quietWarn }), /incidents\.json/);
  assert.deepEqual([fetchImpl.calls, b.calls], [0, 0]);
});

test("an incidents read whose save fails is reported as not written; the fees are still saved", async (t) => {
  const f = await files(t);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(`${incidentsPath(f)}.tmp`, { recursive: true }); // the new file cannot be written
  const r = await runDaily({ day: "2026-12-09", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: feedFetch(feed), ...f, now: NOW, log: quietWarn });
  assert.deepEqual(r.refused.map((x) => x.rail), ["Base incidents"]);
  assert.match(r.refused[0].reason, /^not saved: /);
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum", "usdc-base"]);
  assert.equal((await pageRail(f, "usdc-base")).cost.usd, 0.0004);
});

test("a run by hand for an old day leaves a later failed read alone", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl: feedFetch(new Error("HTTP 503")), ...f, now: NOW, log: quietWarn });
  const fetchImpl = feedFetch(feed);
  await runDaily({ day: "2026-12-07", readers: [eth, baseFees()], rails: INC_RAILS, statusPages: STATUS_PAGES, feedWait: 0, fetchImpl, ...f, now: NOW, log: quietWarn });
  assert.equal(fetchImpl.calls, 0);
  assert.equal((await pageRail(f, "usdc-base")).incidents.failedDay, "2026-12-09");
});

// ── the CCTP part ──
const NET = { messages() {}, arrivalTime() {} };
import { CCTP_PART } from "./job.mjs";
const cLine = (n, secs = 30) => ({ sent: n, times: Array(n).fill(secs), fees: Array(n).fill(0.0001) });
const cctpRowOf = (day, source) => {
  const routes = Object.fromEntries(["Ethereum", "Arbitrum", "Base", "Solana"].filter((c) => c !== source).map((to, i) => [to, { fast: cLine(i === 0 ? 12 : 0), standard: cLine(0) }]));
  return { day, source, windows: 1, seconds: 86400, burns: { routes: 12, other: 30 }, chosen: 12, notTimed: { notArrived: 0, notReadable: 0 }, routes };
};
const cctpReader = (source, fail) => { const calls = []; return { source, calls, readCctpDay: async ({ day, net }) => { calls.push({ day, net }); if (fail) throw new Error(fail); return cctpRowOf(day, source); } }; };

test("each CCTP source is its own part: saved in history/cctp.jsonl and on the page, with Circle's and the RPCs' client passed in", async (t) => {
  const f = await files(t);
  const net = { messages() {}, arrivalTime() {} };
  const eth = cctpReader("Ethereum");
  const r = await runDaily({ day: "2026-12-09", readers: [], rails: RAILS, ...f, now: NOW, log: quietWarn, cctp: [eth], net });
  assert.equal(eth.calls[0].net, net);
  assert.deepEqual(r.cctpRead, ["Ethereum"]);
  const lines = (await readFile(join(f.historyPath, "..", "cctp.jsonl"), "utf8")).trim().split("\n");
  assert.equal(lines.length, 1);
  const data = JSON.parse(await readFile(f.latestPath, "utf8"));
  assert.equal(data.cctp.routes.find((x) => x.from === "Ethereum" && x.to === "Arbitrum").fast.timed, 12);
});

test("a failed CCTP source is reported as its own part and never stops the other parts or sources", async (t) => {
  const f = await files(t);
  const r = await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn, net: NET, cctp: [cctpReader("Base", "SQD Portal 0 out_of_time: the job's deadline was reached"), cctpReader("Arbitrum")] });
  assert.deepEqual(r.failed, [{ chain: "Base", part: CCTP_PART, reason: "SQD Portal 0 out_of_time: the job's deadline was reached" }]);
  assert.deepEqual(r.cctpRows.map((x) => x.source), ["Arbitrum"]);
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum"]);
  const data = JSON.parse(await readFile(f.latestPath, "utf8"));
  assert.match(data.cctp.sources.find((s) => s.chain === "Base").notMeasured, /No day read yet/);
});

test("the second slot reads only the CCTP sources still missing for the day, and nothing once all are in", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn, net: NET, cctp: [cctpReader("Ethereum"), cctpReader("Base", "Circle down")] });
  const again = [cctpReader("Ethereum"), cctpReader("Base")];
  const r = await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn, net: NET, cctp: again });
  assert.equal(again[0].calls.length, 0);
  assert.equal(again[1].calls.length, 1);
  assert.equal(r.nothingToDo, false);
  const third = await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn, net: NET, cctp: [cctpReader("Ethereum"), cctpReader("Base")] });
  assert.equal(third.nothingToDo, true);
});

test("a CCTP row that fails its checks is not written and is reported", async (t) => {
  const f = await files(t);
  const bad = { source: "Ethereum", readCctpDay: async ({ day }) => ({ ...cctpRowOf(day, "Ethereum"), chosen: 11 }) };
  const r = await runDaily({ day: "2026-12-09", readers: [], rails: RAILS, ...f, now: NOW, log: quietWarn, net: NET, cctp: [bad] });
  assert.equal(r.refused[0].rail, "Ethereum CCTP");
  assert.match(r.refused[0].reason, /do not add up/);
  assert.deepEqual(r.cctpRows, []);
});

test("a CCTP source with no row on a recent day is a gap", async (t) => {
  const f = await files(t);
  const now = Date.parse("2026-12-12T03:17:00Z");
  await runDaily({ day: "2026-12-08", readers: [], rails: RAILS, ...f, now, log: quietWarn, net: NET, cctp: [cctpReader("Ethereum")] });
  const r = await runDaily({ day: "2026-12-10", readers: [], rails: RAILS, ...f, now, log: quietWarn, net: NET, cctp: [cctpReader("Ethereum")] });
  assert.ok(r.gaps.some((g) => g.day === "2026-12-09" && g.rails.includes("Ethereum CCTP")));
});

// ---- new wallets on every chain (issue #8) ----
test("every rail measures its new-wallet cost, and none is est.: every method was checked against wallet balances (#30 for Tron)", () => {
  assert.ok(LIVE_RAILS.every((r) => r.measuresNewWallet), "EVM rails use the gas line from the new-wallet check, Solana and Tron their own");
  assert.deepEqual(LIVE_RAILS.filter((r) => r.newWalletEst).map((r) => r.chain), [], "Tron's rule was checked in #30");
  for (const chain of ["Ethereum", "BNB Chain", "Arbitrum", "Base", "Solana", "Tron"]) assert.ok(LIVE_RAILS.some((r) => r.chain === chain && !r.newWalletEst), chain);
});

// ---- supply and the rail list (issue #12) ----
import { supplyPathOf } from "./job.mjs";
const supRow = (day, tron, bnb = 1.5e9) => ({ day, coins: { USDT: { total: 170e9, chains: { Ethereum: 60e9, Tron: tron } }, USDC: { total: 70e9, chains: { Ethereum: 40e9, "BNB Chain": bnb } } } });
const supDays = (day, n, tron, bnb) => Array.from({ length: n }, (_, i) => supRow(new Date(Date.parse(day) - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10), tron, bnb));
const supplyOk = (f) => ({ calls: 0, async readSupply({ day }) { this.calls++; return f(day); } });
const supplyDown = { readSupply: async () => { throw new Error("HTTP 503"); } };
const RAILS4 = [...RAILS3, { id: "usdc-bnb", chain: "BNB Chain", coin: "USDC", waiting: true }];
const bnbOk = () => counted(reader("BNB Chain", ["usdc-bnb"], { "usdc-bnb": transfers(0.001) }));
const page = async (f) => JSON.parse(await readFile(f.latestPath, "utf8"));

test("the supply is read once a day and kept in history/supply.jsonl; a second run reads nothing", async (t) => {
  const f = await files(t), s = supplyOk((d) => supDays(d, 31, 90e9));
  const go = () => runDaily({ day: "2026-12-09", readers: [eth2(), tronOk(), bnbOk()], rails: RAILS4, supply: s, ...f, now: NOW, log: quietWarn });
  const r = await go();
  assert.equal(r.supplyRows.length, 31);
  assert.equal((await readFile(supplyPathOf(f.historyPath), "utf8")).trim().split("\n").length, 31);
  assert.equal((await page(f)).rails.find((x) => x.id === "usdt-tron").supply.usd, 90e9);
  assert.equal((await go()).nothingToDo, true);
  assert.equal(s.calls, 1);
});

test("only a rail on the list is read: one that joins is read the same day, one that left keeps its history", async (t) => {
  const f = await files(t), tr = tronOk(), b = bnbOk();
  await runDaily({ day: "2026-12-08", readers: [eth2(), tr, b], rails: RAILS4, supply: supplyOk((d) => [supRow(d, 90e9)]), ...f, now: NOW, log: quietWarn });
  assert.deepEqual([tr.calls, b.calls], [1, 0]);
  // the next day USDC on BNB Chain is over the line; Tron is below it, but not yet for 30 days
  const r = await runDaily({ day: "2026-12-09", readers: [eth2(), tr, b], rails: RAILS4, supply: supplyOk((d) => [...supDays("2026-12-07", 29, 1e9), supRow(d, 1e9, 2e9)]), ...f, now: NOW, log: quietWarn });
  assert.deepEqual([tr.calls, b.calls], [2, 1], "one day at $90 billion is still among Tron's last 30 days, so it is still read");
  assert.ok((await page(f)).rails.some((x) => x.id === "usdc-bnb"));
  assert.deepEqual(r.failed, []);

  const g = await files(t), tr2 = tronOk();
  await runDaily({ day: "2026-12-08", readers: [eth2(), tr2], rails: RAILS3, ...g, now: NOW, log: quietWarn });
  const r2 = await runDaily({ day: "2026-12-09", readers: [eth2(), tr2], rails: RAILS3, supply: supplyOk((d) => supDays(d, 31, 1.9e9)), ...g, now: NOW, log: quietWarn });
  assert.equal(tr2.calls, 1, "off the list, so not read");
  assert.ok(!(await page(g)).rails.some((x) => x.id === "usdt-tron"));
  assert.match(await readFile(g.historyPath, "utf8"), /"day":"2026-12-08","rail":"usdt-tron"/);
  assert.deepEqual(r2.gaps, []);
});

test("if supply cannot be read, the rail list stays as it was, supply shows as not read and the other parts still save", async (t) => {
  const f = await files(t);
  await runDaily({ day: "2026-12-08", readers: [eth2(), tronOk(), bnbOk()], rails: RAILS4, supply: supplyOk((d) => supDays(d, 31, 90e9, 2.5e9)), ...f, now: NOW, log: quietWarn });
  const before = (await page(f)).rails.map((r) => r.id);
  assert.deepEqual(before, RAILS4.map((r) => r.id));
  const r = await runDaily({ day: "2026-12-09", readers: [eth2(), tronOk(), bnbOk()], rails: RAILS4, supply: supplyDown, ...f, now: NOW, log: quietWarn });
  const d = await page(f);
  assert.deepEqual(d.rails.map((x) => x.id), before);
  assert.deepEqual(r.failed, [{ chain: "Supply", reason: "HTTP 503" }]);
  assert.equal(r.rows.length, 4);
  for (const x of d.rails) { assert.equal(x.supply.usd, undefined); assert.match(x.supply.notMeasured, /could not be read/); }
});

test("a figure DefiLlama corrected replaces the one on file, unless a rail over the line is gone from it; an older bad day is not reported", async (t) => {
  const f = await files(t);
  const go = (day, s) => runDaily({ day, readers: [eth2(), tronOk()], rails: RAILS3, supply: s, ...f, now: NOW, log: quietWarn });
  await go("2026-12-08", supplyOk((d) => [supRow(d, 90e9)]));
  const onFile = async () => (await readFile(supplyPathOf(f.historyPath), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).map((x) => [x.day, x.coins.USDT.chains.Tron]);
  const bad = await go("2026-12-09", supplyOk((d) => [supRow("2026-12-08", 80e9), supRow(d, -1)]));
  assert.equal(bad.refused[0].rail, "Supply");
  assert.deepEqual(await onFile(), [["2026-12-08", 80e9]]);
  const lost = supRow("2026-12-08", 70e9);
  delete lost.coins.USDC.chains.Ethereum;
  const r = await go("2026-12-09", supplyOk((d) => [supRow("2026-12-07", -1), lost, supRow(d, 81e9)]));
  assert.deepEqual(r.refused, []);
  assert.deepEqual(await onFile(), [["2026-12-08", 80e9], ["2026-12-09", 81e9]]);
});

test("the daily job runs on the live list: 8 rails start on it, and the supply reader is set up", async () => {
  assert.equal(LIVE_RAILS.filter((r) => !r.waiting).length, 8);
  const { READERS } = await import("./rails.mjs");
  const bnb = READERS.find((r) => r.chain === "BNB Chain");
  assert.deepEqual(bnb.only(["usdt-bnb"]).rails.map((r) => r.id), ["usdt-bnb"]);
  assert.match(await readFile(new URL("./daily.mjs", import.meta.url), "utf8"), /supply: makeSupplyReader\(/);
});

test("a rail on the list that loses its figure stays listed and is reported on every run", async (t) => {
  const f = await files(t);
  const go = (supply) => runDaily({ day: "2026-12-09", readers: [eth2(), tronOk()], rails: RAILS3, supply, ...f, now: NOW, log: quietWarn });
  const noTron = supplyOk((d) => { const l = supDays(d, 31, 90e9); delete l.at(-1).coins.USDT.chains.Tron; return l; });
  for (const r of [await go(noTron), await go(noTron)]) assert.match(r.failed.find((x) => x.chain === "Supply").reason, /no supply for USDT on Tron on 2026-12-09/);
  assert.ok((await page(f)).rails.some((x) => x.id === "usdt-tron"));
});

test("days on which a chain had no rail on the list are not gaps of its speed and outages", async (t) => {
  const f = await files(t);
  const tr = () => ({ ...tronOk(), readSpeed: async () => ({ blocks: 100, blockSeconds: 3, outages: [] }) });
  const go = (day, supply) => runDaily({ day, readers: [tr()], rails: RAILS3, supply, ...f, now: NOW, log: quietWarn });
  await go("2026-12-03", undefined);
  // below the line for 30 days up to 7 December, over it again from 8 December
  const r = await go("2026-12-09", supplyOk(() => [...supDays("2026-12-07", 35, 1e9), ...supDays("2026-12-09", 2, 3e9)]));
  assert.deepEqual(r.gaps.flatMap((g) => g.rails.filter((x) => /tron/i.test(x)).map((x) => [g.day, x])), [["2026-12-08", "usdt-tron"], ["2026-12-08", "Tron speed and outages"]]);
});

// ── Circle's fast capacity ──
import { capacityPathOf, CAPACITY_PART } from "./job.mjs";
const capRow = (day = "2026-12-10", usdc = 5e7) => ({ day, usdc, at: `${day}T03:17:05.000Z` });
test("the fast capacity is read once a day: saved in history/capacity.jsonl and on the page, and not read again that day", async (t) => {
  const f = await files(t);
  let reads = 0;
  const capacity = async () => { reads++; return capRow(); };
  const r = await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn, capacity });
  assert.deepEqual(r.capacityRows, [capRow()]);
  assert.equal(await readFile(capacityPathOf(f.historyPath), "utf8"), JSON.stringify(capRow()) + "\n");
  assert.deepEqual(JSON.parse(await readFile(f.latestPath, "utf8")).cctp.capacity, capRow());
  const again = await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW + 8 * 3600e3, log: quietWarn, capacity });
  assert.equal(again.nothingToDo, true);
  assert.equal(reads, 1);
  await runDaily({ day: "2026-12-10", readers: [eth], rails: RAILS, ...f, now: NOW + 86_400e3, log: quietWarn, capacity: async () => capRow("2026-12-11", 4e7) });
  assert.equal(JSON.parse(await readFile(f.latestPath, "utf8")).cctp.capacity.usdc, 4e7);
});

test("a fast capacity that cannot be read is reported, stops nothing else, shows no figure for the day, and is tried again by the next run", async (t) => {
  const f = await files(t);
  const r = await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn, capacity: async () => { throw new Error("Circle: HTTP 503"); } });
  assert.deepEqual(r.failed, [{ chain: "Circle", part: CAPACITY_PART, reason: "today's figure (2026-12-10): Circle: HTTP 503" }]);
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum"]);
  assert.match(JSON.parse(await readFile(f.latestPath, "utf8")).cctp.capacity.notMeasured, /Not read on 2026-12-10/);
  const second = await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn, capacity: async () => capRow() });
  assert.equal(second.nothingToDo, false);
  assert.equal(second.data.cctp.capacity.usdc, 5e7);
});

test("a fast capacity row that fails its checks is not written and is reported", async (t) => {
  const f = await files(t);
  const r = await runDaily({ day: "2026-12-09", readers: [eth], rails: RAILS, ...f, now: NOW, log: quietWarn, capacity: async () => ({ ...capRow(), usdc: null }) });
  assert.equal(r.refused[0].rail, `Circle ${CAPACITY_PART}`);
  assert.deepEqual(r.capacityRows, []);
});

test("adding a run's rows to a main branch that moved keeps the fast capacity rows of both", async (t) => {
  const f = await files(t);
  await saveRows({ rows: [], capacityRows: [capRow("2026-12-09", 1)], rails: RAILS, ...f, now: NOW });
  const r = await saveRows({ rows: [], capacityRows: [capRow()], rails: RAILS, ...f, now: NOW });
  assert.deepEqual(r.capacityHistory.map((x) => x.day), ["2026-12-09", "2026-12-10"]);
});
