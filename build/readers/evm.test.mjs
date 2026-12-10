import { test } from "node:test";
import assert from "node:assert/strict";
import { makeEvmReader, sampleWindows, NEW_WALLET_EXTRA_GAS } from "./evm.mjs";

const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const DAY = "2026-12-08";
const D0 = Date.parse(`${DAY}T00:00:00Z`) / 1000;

test("24 samples of 5 minutes are placed evenly by block number between the day's first and last block", () => {
  const w = sampleWindows(1000, 8199, { samples: 24, seconds: 300 }); // 7200 blocks, 12 s each
  assert.equal(w.length, 24);
  assert.deepEqual(w[0], [1000, 1024]); // 25 blocks = 5 minutes
  assert.deepEqual(w[1], [1300, 1324]);
  assert.deepEqual(w[23], [7900, 7924]);
  for (const [a, b] of w) assert.ok(a >= 1000 && b <= 8199 && b >= a);
});

test("a window never runs past the day's last block, and a short day still gets one block per window", () => {
  const w = sampleWindows(10, 19, { samples: 24, seconds: 300 });
  for (const [a, b] of w) assert.ok(a >= 10 && b <= 19 && b >= a);
});

// a fake Portal for one day: blocks 1000..8199, every stream answers with the given transactions
function fakePortal(txsFor) {
  const streams = [], lookups = [];
  return {
    streams, lookups,
    blockAt: async (ds, sec) => { lookups.push([ds, sec]); return sec === D0 ? 1000 : sec === D0 + 86400 ? 8200 : NaN; },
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
  assert.deepEqual(portal.lookups, [["ethereum-mainnet", D0], ["ethereum-mainnet", D0 + 86400]]);
  assert.equal(portal.streams.length, 24, "one query per sample, both tokens together");
  const q = portal.streams[0].query;
  assert.deepEqual(q.transactions, [{ to: [USDT, USDC], sighash: ["0xa9059cbb"] }]);
  assert.ok(portal.streams.every((s) => s.to <= 8199 && s.from >= 1000));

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
  const portal = { blockAt: async (ds, sec) => (sec === D0 ? 1000 : 8200), stream: async () => { if (++n === 5) throw new Error("stopped early"); return []; } };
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
