import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTronReader, NEW_WALLET_RATIO } from "./tron.mjs";

const USDT = "41a614f803b6fd780986a42c78ec9c7f77e6ded13c";
const DAY = "2026-12-09";
const D0 = Date.parse(`${DAY}T00:00:00Z`) / 1000;
const TRX = 0.25;

// The Portal leaves a field null when it is zero, as in these shapes taken from real transfers.
// burned: the sender paid all energy in TRX; staked: the sender used its own staked or rented energy.
const burned = (total, sunPerEnergy = 100, netFee = "345000") => ({ result: "SUCCESS", energyFee: String(total * sunPerEnergy), energyUsage: null, energyUsageTotal: String(total), originEnergyUsage: null, netFee, netUsage: netFee ? null : "345" });
const staked = (total) => ({ result: "SUCCESS", energyFee: null, energyUsage: String(total), energyUsageTotal: String(total), originEnergyUsage: null, netFee: null, netUsage: "345" });

// a fake Portal for one day: a block every 3 seconds from block 1000 at midnight; every stream
// answers with the given transactions
function fakePortal(txsFor) {
  const streams = [], lookups = [];
  return {
    streams, lookups,
    blockAt: async (ds, sec) => { lookups.push([ds, sec]); return 1000 + Math.floor((sec - D0) / 3); },
    stream: async (ds, query, from, to) => { streams.push({ ds, query, from, to }); return [{ header: { number: from }, transactions: txsFor(from) }, { header: { number: to } }]; },
  };
}
const reader = () => makeTronReader({ chain: "Tron", dataset: "tron-mainnet", gasCoin: "coingecko:tron", rails: [{ id: "usdt-tron", coin: "USDT", contract: USDT }] });
const read = (txsFor, price = TRX) => reader().readDay({ day: DAY, portal: fakePortal(txsFor), priceOf: async () => price });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("the cost is all energy at the day's burn price plus bandwidth, in USD at the day's TRX price", async () => {
  // 64,285 energy x 100 sun + 345,000 sun of bandwidth = 6,773,500 sun = 6.7735 TRX = $1.693375
  const r = await read(() => [burned(64_285), staked(64_285)]);
  const fees = r.fees["usdt-tron"];
  assert.equal(fees.length, 48, "both transfers in each of the 24 samples");
  for (const t of fees) near(t.usd, 1.693375);
});

test("the energy price comes from that day's transfers: a new network price needs no code change", async () => {
  // the network moves to 210 sun per energy: every transfer, burned or not, is priced at 210
  const r = await read(() => [burned(64_285, 210), staked(64_285), staked(64_285)]);
  for (const t of r.fees["usdt-tron"]) near(t.usd, ((64_285 * 210 + 345_000) / 1e6) * TRX);
});

test("the burn price leaves out energy the sender or the contract owner paid with staked energy", async () => {
  // 30,000 of 64,285 energy from the sender's stake and 285 from the contract owner: 34,000 burned at 100 sun
  const part = { result: "SUCCESS", energyFee: "3400000", energyUsage: "30000", energyUsageTotal: "64285", originEnergyUsage: "285", netFee: "345000", netUsage: null };
  const r = await read(() => [part]);
  // the sender's full price leaves out the contract owner's part: 64,000 energy at 100 sun
  near(r.fees["usdt-tron"][0].usd, ((64_000 * 100 + 345_000) / 1e6) * TRX);
});

test("the bandwidth price comes from that day's transfers that paid for it", async () => {
  // bandwidth doubles to 690,000 sun on the day
  const r = await read(() => [burned(64_285, 100, "690000"), staked(64_285)]);
  for (const t of r.fees["usdt-tron"]) near(t.usd, ((64_285 * 100 + 690_000) / 1e6) * TRX);
});

test("a transfer to a new wallet (1.5 times the usual energy or more) is kept apart from one to a wallet that holds the coin", async () => {
  // usual energy = 25th percentile = 64,285, so the line is 96,427.5
  assert.equal(NEW_WALLET_RATIO, 1.5);
  const r = await read(() => [burned(64_285), staked(64_285), staked(64_285), staked(96_427), staked(130_285), burned(96_428)]);
  const fees = r.fees["usdt-tron"].slice(0, 6);
  assert.deepEqual(fees.map((t) => t.newWallet), [false, false, false, false, true, true]);
  near(fees[4].usd, ((130_285 * 100 + 345_000) / 1e6) * TRX);
});

test("the new-wallet line moves with the network's energy: a higher energy penalty does not make every transfer a new wallet", async () => {
  // the contract's energy penalty rises: a usual transfer now takes 110,000 energy, a new wallet 223,000
  const r = await read(() => [burned(110_000), staked(110_000), staked(223_000)]);
  assert.deepEqual(r.fees["usdt-tron"].slice(0, 3).map((t) => t.newWallet), [false, false, true]);
});

test("each transfer says whether its sender used no staked or rented energy, for the staked or rented share", async () => {
  // a sender with 30,000 staked energy who burns the rest still used staked energy
  const part = { result: "SUCCESS", energyFee: "3428500", energyUsage: "30000", energyUsageTotal: "64285", originEnergyUsage: null, netFee: "345000" };
  const r = await read(() => [burned(64_285), staked(64_285), staked(130_285), part]);
  assert.deepEqual(r.fees["usdt-tron"].slice(0, 4).map((t) => t.burned), [true, false, false, false]);
});

test("failed transfers are left out", async () => {
  const fail = { ...burned(8_624), result: "REVERT" };
  const out = { result: "OUT_OF_ENERGY", energyFee: null, energyUsage: null, energyUsageTotal: null, originEnergyUsage: null, netFee: null, netUsage: "345" };
  const r = await read(() => [burned(64_285), fail, out]);
  assert.equal(r.fees["usdt-tron"].length, 24);
});

test("asks the Portal for USDT transfer() calls and the energy and bandwidth fields, 24 samples of 5 minutes", async () => {
  const portal = fakePortal(() => [burned(64_285)]);
  const prices = [];
  await reader().readDay({ day: DAY, portal, priceOf: async (coin, day) => (prices.push([coin, day]), TRX) });
  assert.deepEqual(prices, [["coingecko:tron", DAY]]);
  assert.equal(portal.lookups.length, 48, "each sample's first and last block found by block time");
  const times = portal.lookups.map(([ds, s]) => (assert.equal(ds, "tron-mainnet"), s)).sort((a, b) => a - b);
  assert.deepEqual(times.slice(0, 4), [D0, D0 + 300, D0 + 3600, D0 + 3900], "samples are read a few at a time, so the lookups may come in any order");
  assert.equal(portal.streams.length, 24);
  assert.deepEqual([portal.streams[1].from, portal.streams[1].to], [2200, 2299], "the sample at 01:00 UTC");
  const q = portal.streams[0].query;
  assert.equal(q.type, "tron");
  assert.deepEqual(q.triggerSmartContractTransactions, [{ contract: [USDT], sighash: ["a9059cbb"] }]);
  for (const f of ["energyFee", "energyUsage", "energyUsageTotal", "originEnergyUsage", "netFee", "result"]) assert.equal(q.fields.transaction[f], true, f);
  assert.equal(portal.streams[0].to - portal.streams[0].from + 1, 100, "5 minutes of 3-second blocks");
});

test("a day where no sender burned TRX for energy has no burn price: an error, never a $0 energy cost", async () => {
  await assert.rejects(read(() => [staked(64_285)]), /burn price/);
});

test("a day where no sender paid for bandwidth has no bandwidth price: an error, never a $0 bandwidth cost", async () => {
  await assert.rejects(read(() => [burned(64_285, 100, null)]), /bandwidth/);
});

test("a successful transfer without its total energy, or a transfer without a result, is an error, never skipped", async () => {
  await assert.rejects(read(() => [burned(64_285), { ...burned(64_285), energyUsageTotal: null }]), /energyUsageTotal/);
  await assert.rejects(read(() => [burned(64_285), { ...burned(64_285), result: undefined }]), /result/);
});

test("a missing or zero TRX price is an error, not a zero fee", async () => {
  await assert.rejects(read(() => [burned(64_285)], 0), /price/);
});

test("a failed Portal read fails the whole day, never a part of it", async () => {
  let n = 0;
  const portal = { blockAt: async (ds, sec) => 1000 + Math.floor((sec - D0) / 3), stream: async () => { if (++n === 5) throw new Error("stopped early"); return []; } };
  await assert.rejects(reader().readDay({ day: DAY, portal, priceOf: async () => TRX }), /stopped early/);
});

test("each transfer returns only its fee and flags: no address, no hash", async () => {
  const r = await read(() => [{ ...burned(64_285), hash: "ab".repeat(32), from: "41" + "00".repeat(20) }]);
  assert.deepEqual(Object.keys(r.fees["usdt-tron"][0]).sort(), ["burned", "newWallet", "usd"]);
});

test("cheap spam transfers do not move the new-wallet line: normal transfers stay existing wallets", async () => {
  // 2 of 10 transfers are tiny spam at 15,000 energy
  const r = await read(() => [...Array.from({ length: 2 }, () => staked(15_000)), burned(64_285), ...Array.from({ length: 6 }, () => staked(64_285)), staked(130_285)]);
  const fees = r.fees["usdt-tron"].slice(0, 10);
  assert.deepEqual(fees.map((t) => t.newWallet), [false, false, false, false, false, false, false, false, false, true]);
});

test("the burn price is the median of the day's transfers that burned TRX", async () => {
  const r = await read(() => [burned(64_285, 100), burned(64_285, 100), burned(64_285, 420)]);
  for (const t of r.fees["usdt-tron"]) near(t.usd, ((64_285 * 100 + 345_000) / 1e6) * TRX);
});

test("a field left out of the Portal's answer is a broken read, not a zero", async () => {
  for (const f of ["energyFee", "energyUsage", "originEnergyUsage", "netFee"]) {
    const t = burned(64_285);
    delete t[f];
    await assert.rejects(read(() => [burned(64_285), t]), new RegExp(f), f);
  }
});

test("a transfer that paid for energy but burned none is a broken read", async () => {
  const odd = { ...burned(64_285), energyUsage: "64285" };
  await assert.rejects(read(() => [burned(64_285), odd]), /burned none/);
});

test("a day with more new wallets than usual transfers still keeps them apart", async () => {
  // 6 of 10 transfers go to new wallets
  const r = await read(() => [burned(64_285), ...Array.from({ length: 3 }, () => staked(64_285)), ...Array.from({ length: 6 }, () => staked(130_285))]);
  assert.deepEqual(r.fees["usdt-tron"].slice(0, 10).map((t) => t.newWallet), [false, false, false, false, true, true, true, true, true, true]);
});

test("a number the Portal sends that is not a number is a broken read, not a zero", async () => {
  for (const bad of ["x", "", "-5"]) await assert.rejects(read(() => [burned(64_285), { ...staked(64_285), energyUsage: bad }]), /bad number/, bad);
});

test("a transfer whose energy was paid neither in TRX nor with staked energy is a broken read", async () => {
  const owner = { result: "SUCCESS", energyFee: null, energyUsage: null, energyUsageTotal: "64285", originEnergyUsage: "64285", netFee: "345000" };
  await assert.rejects(read(() => [burned(64_285), owner]), /neither in TRX nor with staked energy/);
});

test("a sample with no block (a halt) reads nothing; a day with no blocks or blocks that go back in time is an error", async () => {
  const D = Date.parse(`${DAY}T00:00:00Z`) / 1000;
  const halt = fakePortal(() => [burned(64_285)]);
  const at = halt.blockAt;
  halt.blockAt = async (ds, sec) => (sec >= D + 3600 && sec <= D + 3900 ? at(ds, D + 3600) : at(ds, sec));
  const r = await reader().readDay({ day: DAY, portal: halt, priceOf: async () => TRX });
  assert.equal(halt.streams.length, 23);
  assert.equal(r.fees["usdt-tron"].length, 23);
  const flat = { ...fakePortal(() => []), blockAt: async () => 5000 };
  await assert.rejects(reader().readDay({ day: DAY, portal: flat, priceOf: async () => TRX }), /no blocks found/);
  const back = { ...fakePortal(() => []), blockAt: async (ds, sec) => 1e9 - sec };
  await assert.rejects(reader().readDay({ day: DAY, portal: back, priceOf: async () => TRX }), /do not grow/);
});

test("a TRX price that is missing or not a number is an error", async () => {
  for (const p of [null, NaN, -1]) await assert.rejects(read(() => [burned(64_285)], p), /price/, String(p));
});
