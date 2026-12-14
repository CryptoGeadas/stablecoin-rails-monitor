import { test } from "node:test";
import assert from "node:assert/strict";
import { makeEvmReader, sampleStarts, NEW_WALLET_EXTRA_GAS } from "./evm.mjs";

const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const DAY = "2026-12-08";
const D0 = Date.parse(`${DAY}T00:00:00Z`) / 1000;

// A fake chain whose block time changes during the day: 1 block a second until noon, then 1 block
// every 10 seconds. Block number arithmetic would put the afternoon samples in the wrong place.
const NOON = D0 + 43_200;
const blockOf = (sec) => (sec <= NOON ? 1000 + (sec - D0) : 1000 + 43_200 + Math.ceil((sec - NOON) / 10));

test("24 samples of 5 minutes start at each UTC hour of the day", () => {
  const s = sampleStarts(DAY);
  assert.equal(s.length, 24);
  assert.equal(s[0], D0);
  assert.equal(s[1], D0 + 3600);
  assert.equal(s[23], D0 + 23 * 3600);
});

test("samples are placed by block timestamps, not by a fixed block time", async () => {
  const portal = fakePortal(() => []);
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  await reader.readDay({ day: DAY, portal, priceOf: async () => 3000 });
  assert.equal(portal.streams.length, 24);
  // every sample is looked up by its start and end time on the Portal's timestamps endpoint
  for (let i = 0; i < 24; i++) {
    const start = D0 + i * 3600;
    assert.deepEqual([portal.streams[i].from, portal.streams[i].to], [blockOf(start), blockOf(start + 300) - 1], `sample ${i}`);
  }
  assert.deepEqual(portal.streams[1].to - portal.streams[1].from + 1, 300, "morning: 300 blocks of 1 s");
  assert.deepEqual(portal.streams[20].to - portal.streams[20].from + 1, 30, "evening: 30 blocks of 10 s");
  assert.ok(portal.lookups.every(([ds]) => ds === "ethereum-mainnet"));
});

test("a sample with no block in its 5 minutes (a halt) reads nothing, and the other samples still run", async () => {
  const streams = [];
  const portal = { blockAt: async (ds, sec) => (sec >= D0 + 3600 && sec <= D0 + 3900 ? 5000 : blockOf(sec)), stream: async (ds, q, from, to) => (streams.push([from, to]), []) };
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  await reader.readDay({ day: DAY, portal, priceOf: async () => 3000 });
  assert.equal(streams.length, 23);
  assert.ok(streams.every(([a, b]) => b >= a));
});

test("block numbers that do not grow with time are an error, never a sample in the wrong place", async () => {
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  const backwards = { blockAt: async (ds, sec) => 100_000 - (sec - D0), stream: async () => [] };
  await assert.rejects(reader.readDay({ day: DAY, portal: backwards, priceOf: async () => 3000 }), /do not grow with time/);
  const flat = { blockAt: async () => 5000, stream: async () => [] };
  await assert.rejects(reader.readDay({ day: DAY, portal: flat, priceOf: async () => 3000 }), /no blocks found/);
});

// a fake Portal for one day: the block at a time follows blockOf; every stream answers with the given transactions
function fakePortal(txsFor) {
  const streams = [], lookups = [];
  return {
    streams, lookups,
    blockAt: async (ds, sec) => { lookups.push([ds, sec]); return blockOf(sec); },
    stream: async (ds, query, from, to) => { streams.push({ ds, query, from, to }); return [{ header: { number: from }, transactions: txsFor(from) }, { header: { number: to } }]; },
  };
}
const tx = (to, gasUsed, gwei, status = 1) => ({ to, gasUsed: String(gasUsed), effectiveGasPrice: "0x" + (BigInt(gwei) * 10n ** 9n).toString(16), status });

test("reads fees of successful plain transfers of each rail's token, in USD at the day's price", async () => {
  const portal = fakePortal(() => [
    tx(USDT, 50_000, 10), // 50,000 gas x 10 gwei = 0.0005 ETH = $1.50 at $3,000
    tx(USDC, 40_000, 5), // 0.0002 ETH = $0.60
    tx(USDC, 40_000, 5, 0), // failed: not counted
    tx(USDC, 40_000 + NEW_WALLET_EXTRA_GAS, 5), // new wallet: counted, flagged
  ]);
  const prices = [];
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }, { id: "usdc-ethereum", token: USDC }] });
  const r = await reader.readDay({ day: DAY, portal, priceOf: async (coin, day) => (prices.push([coin, day]), 3000) });

  assert.deepEqual(prices, [["coingecko:ethereum", DAY]]);
  assert.equal(portal.streams.length, 24, "one query per sample, both tokens together");
  const q = portal.streams[0].query;
  assert.deepEqual(q.transactions, [{ to: [USDT, USDC], sighash: ["0xa9059cbb"] }]);
  assert.ok(portal.streams.every((s) => s.to < blockOf(D0 + 86400) && s.from >= blockOf(D0)));

  assert.equal(r.fees["usdt-ethereum"].length, 24);
  assert.ok(Math.abs(r.fees["usdt-ethereum"][0].usd - 1.5) < 1e-9);
  const usdc = r.fees["usdc-ethereum"];
  assert.equal(usdc.length, 48, "two successful USDC transfers per sample, the failed one left out");
  assert.ok(Math.abs(usdc[0].usd - 0.6) < 1e-9);
  assert.equal(usdc.filter((t) => t.newWallet).length, 24);
  assert.equal(usdc.filter((t) => !t.newWallet).length, 24);
});

test("token addresses in any case match their rail", async () => {
  const portal = fakePortal(() => [tx(USDT.toUpperCase().replace("0X", "0x"), 50_000, 10)]);
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  const r = await reader.readDay({ day: DAY, portal, priceOf: async () => 3000 });
  assert.equal(r.fees["usdt-ethereum"].length, 24);
});

test("a failed Portal read fails the whole day for the chain, never a part of it", async () => {
  let n = 0;
  const portal = { blockAt: async (ds, sec) => blockOf(sec), stream: async () => { if (++n === 5) throw new Error("stopped early"); return []; } };
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  await assert.rejects(reader.readDay({ day: DAY, portal, priceOf: async () => 3000 }), /stopped early/);
});

test("a missing or zero price is an error, not a zero fee", async () => {
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  await assert.rejects(reader.readDay({ day: DAY, portal: fakePortal(() => []), priceOf: async () => 0 }), /price/);
});

test("asks the Portal for the fields the fee needs: gas used, gas price and status", async () => {
  const portal = fakePortal(() => []);
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  await reader.readDay({ day: DAY, portal, priceOf: async () => 3000 });
  assert.deepEqual(portal.streams[0].query.fields.transaction, { to: true, gasUsed: true, effectiveGasPrice: true, status: true });
});

test("a transaction without gas used, gas price or status is an error, never a $0 or a skipped transfer", async () => {
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  for (const drop of ["gasUsed", "effectiveGasPrice", "status"]) {
    const t = tx(USDT, 50_000, 10);
    delete t[drop];
    await assert.rejects(reader.readDay({ day: DAY, portal: fakePortal(() => [t]), priceOf: async () => 3000 }), /no status, gasUsed or effectiveGasPrice/, drop);
  }
});

test("each transfer returns only its fee and the new-wallet flag: no address, no hash", async () => {
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  const r = await reader.readDay({ day: DAY, portal: fakePortal(() => [{ ...tx(USDT, 50_000, 10), hash: "0x" + "ab".repeat(32), from: USDC }]), priceOf: async () => 3000 });
  assert.deepEqual(Object.keys(r.fees["usdt-ethereum"][0]).sort(), ["newWallet", "usd"]);
});

test("the new-wallet line sits at the token's usual gas (5th percentile, not the lowest) plus the extra gas", async () => {
  // per sample: 1 odd cheap transfer, 39 usual ones at 40,000, one just under the line, one on it
  const portal = fakePortal(() => [tx(USDT, 21_000, 1), ...Array.from({ length: 39 }, () => tx(USDT, 40_000, 1)), tx(USDT, 40_000 + NEW_WALLET_EXTRA_GAS - 1, 1), tx(USDT, 40_000 + NEW_WALLET_EXTRA_GAS, 1)]);
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  const r = await reader.readDay({ day: DAY, portal, priceOf: async () => 3000 });
  assert.equal(r.fees["usdt-ethereum"].filter((t) => t.newWallet).length, 24, "only the one on the line, once per sample");
});

// ---- Base: the fee includes the L1 fee ----
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const baseReader = () => makeEvmReader({ chain: "Base", dataset: "base-mainnet", gasCoin: "coingecko:ethereum", l1Fee: true, rails: [{ id: "usdc-base", token: BASE_USDC }] });

test("the cost on Base includes the L1 fee", async () => {
  // 50,000 gas x 0.01 gwei = 500 gwei of L2 fee, plus an L1 fee of 1,500 gwei: 2,000 gwei = $0.006 at $3,000
  const t = { ...tx(BASE_USDC, 50_000, 0), effectiveGasPrice: "0x" + (10n ** 7n).toString(16), l1Fee: "0x" + (1500n * 10n ** 9n).toString(16) };
  const portal = fakePortal(() => [t]);
  const r = await baseReader().readDay({ day: DAY, portal, priceOf: async () => 3000 });
  assert.equal(portal.streams[0].query.fields.transaction.l1Fee, true, "asks the Portal for the L1 fee");
  assert.ok(Math.abs(r.fees["usdc-base"][0].usd - 0.006) < 1e-12, `${r.fees["usdc-base"][0].usd}`);
});

test("a Base transfer without an L1 fee is an error, never a cost without it", async () => {
  const portal = fakePortal(() => [tx(BASE_USDC, 50_000, 1)]);
  await assert.rejects(baseReader().readDay({ day: DAY, portal, priceOf: async () => 3000 }), /l1Fee/);
});

test("chains without an L1 fee do not ask for it", async () => {
  const portal = fakePortal(() => []);
  const reader = makeEvmReader({ chain: "BNB Chain", dataset: "binance-mainnet", gasCoin: "coingecko:binancecoin", rails: [{ id: "usdt-bnb", token: USDT }] });
  await reader.readDay({ day: DAY, portal, priceOf: async () => 600 });
  assert.equal(portal.streams[0].query.fields.transaction.l1Fee, undefined);
});

// ---- Arbitrum: the gas used holds an L1 part, taken out before the new-wallet check ----
const ARB_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const withIndex = (t, i) => ({ ...t, transactionIndex: i });

// fake receipts: the L1 part of each transfer, by block:index
const receipts = (partOf) => {
  const asked = [];
  const l1Gas = async (txs) => (asked.push(...txs), new Map(txs.map((t) => [`${t.block}:${t.index}`, partOf(t)])));
  return { asked, l1Gas };
};
const arbReader = (l1Gas) => makeEvmReader({ chain: "Arbitrum", dataset: "arbitrum-one", gasCoin: "coingecko:ethereum", l1Gas, rails: [{ id: "usdc-arbitrum", token: ARB_USDC }] });

test("on Arbitrum, an existing-wallet transfer whose gas is high only from its L1 part is not a new wallet", async () => {
  // per sample: 40 usual transfers at 40,000 gas (L1 part 0), 1 existing-wallet transfer at 45,000 L2 gas
  // + 60,000 L1 gas, and 1 new-wallet transfer at 58,000 L2 gas + 60,000 L1 gas
  const portal = fakePortal(() => [
    ...Array.from({ length: 40 }, (_, i) => withIndex(tx(ARB_USDC, 40_000, 1), i)),
    withIndex(tx(ARB_USDC, 105_000, 1), 40),
    withIndex(tx(ARB_USDC, 118_000, 1), 41),
  ]);
  const { asked, l1Gas } = receipts((t) => (t.gas > 100_000 ? 60_000 : 0));
  const r = await arbReader(l1Gas).readDay({ day: DAY, portal, priceOf: async () => 3000 });
  assert.equal(portal.streams[0].query.fields.transaction.transactionIndex, true, "asks for the index to match the receipts");
  const fees = r.fees["usdc-arbitrum"];
  assert.equal(fees.filter((t) => t.newWallet).length, 24, "only the 58,000 L2-gas transfer, once per sample");
  assert.equal(fees.filter((t) => !t.newWallet).length, 24 * 41);
  // receipts are read for the usual transfers and for those that can reach the line, never for the rest
  assert.equal(asked.filter((t) => t.gas === 40_000).length, 24 * 40);
  assert.equal(asked.filter((t) => t.gas > 100_000).length, 48);
  // the cost keeps the whole fee, L1 part included
  const dear = fees.filter((t) => !t.newWallet).map((t) => t.usd).sort((a, b) => b - a)[0];
  assert.ok(Math.abs(dear - 105_000 * 1e-9 * 3000) < 1e-12);
});

test("on Arbitrum, the line is in L2 gas: the usual transfer's L1 part is taken off it too", async () => {
  // usual: 40,000 L2 + 8,000 L1 = 48,000; new wallet: 60,000 L2 + 8,000 L1 = 68,000; existing: 45,000 + 8,000 = 53,000
  const portal = fakePortal(() => [
    ...Array.from({ length: 40 }, (_, i) => withIndex(tx(ARB_USDC, 48_000, 1), i)),
    withIndex(tx(ARB_USDC, 53_000, 1), 40),
    withIndex(tx(ARB_USDC, 68_000, 1), 41),
  ]);
  const { asked, l1Gas } = receipts(() => 8_000);
  const fees = (await arbReader(l1Gas).readDay({ day: DAY, portal, priceOf: async () => 3000 })).fees["usdc-arbitrum"];
  assert.equal(fees.filter((t) => t.newWallet).length, 24, "the 60,000 L2-gas transfer is a new wallet");
  assert.equal(asked.filter((t) => t.gas === 53_000).length, 0, "53,000 cannot reach the 55,000 L2 line: no receipt");
});

test("on Arbitrum, a transfer with no L1 gas found, or an L1 part over its gas, is an error, never a guess", async () => {
  const portal = fakePortal(() => [...Array.from({ length: 40 }, (_, i) => withIndex(tx(ARB_USDC, 40_000, 1), i)), withIndex(tx(ARB_USDC, 105_000, 1), 40)]);
  await assert.rejects(arbReader(async () => new Map()).readDay({ day: DAY, portal, priceOf: async () => 3000 }), /L1 gas/);
  await assert.rejects(arbReader(receipts((t) => t.gas + 1).l1Gas).readDay({ day: DAY, portal, priceOf: async () => 3000 }), /L1 gas/);
});

test("on Arbitrum, a transfer without its index is an error", async () => {
  const portal = fakePortal(() => [tx(ARB_USDC, 40_000, 1)]);
  await assert.rejects(arbReader(receipts(() => 0).l1Gas).readDay({ day: DAY, portal, priceOf: async () => 3000 }), /no transactionIndex/);
});

test("on Arbitrum, a day with no transfer reads no receipts", async () => {
  const { asked, l1Gas } = receipts(() => 0);
  await arbReader(l1Gas).readDay({ day: DAY, portal: fakePortal(() => []), priceOf: async () => 3000 });
  assert.equal(asked.length, 0);
});

// ---- BNB Chain: transfers paid by a sponsor ----
test("on BNB Chain, a transfer with a gas price of 0 is paid by a sponsor and left out, not a $0 cost", async () => {
  const portal = fakePortal(() => [tx(USDT, 50_000, 0), tx(USDT, 50_000, 1)]);
  const reader = makeEvmReader({ chain: "BNB Chain", dataset: "binance-mainnet", gasCoin: "coingecko:binancecoin", sponsored: true, rails: [{ id: "usdt-bnb", token: USDT }] });
  const r = await reader.readDay({ day: DAY, portal, priceOf: async () => 600 });
  assert.equal(r.fees["usdt-bnb"].length, 24);
  assert.ok(r.fees["usdt-bnb"].every((t) => t.usd > 0));
});

test("on other chains, a gas price of 0 is not left out: it reaches the fee check as a broken read", async () => {
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  const r = await reader.readDay({ day: DAY, portal: fakePortal(() => [tx(USDT, 50_000, 0)]), priceOf: async () => 3000 });
  assert.equal(r.fees["usdt-ethereum"][0].usd, 0);
});

test("a Base day where every L1 fee is 0 is an error, never a cost without the L1 fee", async () => {
  const portal = fakePortal(() => [{ ...tx(BASE_USDC, 50_000, 1), l1Fee: "0x0" }]);
  await assert.rejects(baseReader().readDay({ day: DAY, portal, priceOf: async () => 3000 }), /l1Fee of 0/);
});

test("the reader says it measures new wallets, so the daily job keeps a new-wallet cost for EVM rails (issue #8)", async () => {
  const reader = makeEvmReader({ chain: "Ethereum", dataset: "ethereum-mainnet", gasCoin: "coingecko:ethereum", rails: [{ id: "usdt-ethereum", token: USDT }] });
  assert.equal(reader.measuresNewWallet, true);
  // per sample: 40 usual transfers at 40,000 gas and 1 at 70,000 (a new wallet)
  const portal = fakePortal(() => [...Array.from({ length: 40 }, () => tx(USDT, 40_000, 1)), tx(USDT, 70_000, 1)]);
  const { runDay } = await import("../job.mjs");
  const { rows, failed } = await runDay({ day: DAY, readers: [reader], portal, priceOf: async () => 3000, log: { log() {}, error() {} } });
  assert.deepEqual(failed, []);
  assert.equal(rows[0].newTransfers, 24);
  assert.ok(rows[0].newWallet > rows[0].median, "a new wallet costs more gas");
});
