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
  assert.deepEqual(LIVE_RAILS.find((r) => r.id === "usdt-tron"), { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, burnPrice: true });
  assert.deepEqual(LIVE_RAILS.filter((r) => r.burnPrice).map((r) => r.id), ["usdt-tron"]);
});

test("a burn-price reader whose transfers do not say whether they burned TRX fails its day; other chains still give rows", async () => {
  const tronBad = { ...reader("Tron", ["usdt-tron"], { "usdt-tron": transfers(1.8) }), burnPrice: true };
  const r = await runDay({ day: "2026-12-09", readers: [tronBad, reader("Ethereum", ["usdt-ethereum"], { "usdt-ethereum": transfers(0.03) })], log: quiet });
  assert.deepEqual(r.rows.map((x) => x.rail), ["usdt-ethereum"]);
  assert.equal(r.failed[0].chain, "Tron");
  assert.match(r.failed[0].reason, /burned/);
});
