import { test } from "node:test";
import assert from "node:assert/strict";
import { READERS, RAILS } from "./rails.mjs";

// what each reader asks for on one day, with a Portal that has no transfers
async function asks(reader) {
  const seen = { datasets: new Set(), tokens: new Set(), fields: null, coins: [] };
  const portal = {
    blockAt: async (ds, sec) => (seen.datasets.add(ds), Math.floor(sec)),
    stream: async (ds, q) => { seen.datasets.add(ds); q.transactions[0].to.forEach((t) => seen.tokens.add(t)); seen.fields = q.fields.transaction; return []; },
  };
  await reader.readDay({ day: "2026-12-09", portal, priceOf: async (coin) => (seen.coins.push(coin), 100) });
  return seen;
}

test("USDT on BNB Chain and USDC on Arbitrum and Base are read every day, next to Ethereum", () => {
  for (const id of ["usdt-ethereum", "usdc-ethereum", "usdt-bnb", "usdc-arbitrum", "usdc-base"]) assert.ok(RAILS.some((r) => r.id === id), id);
  assert.deepEqual(RAILS.filter((r) => ["usdt-bnb", "usdc-arbitrum", "usdc-base"].includes(r.id)), [
    { id: "usdt-bnb", chain: "BNB Chain", coin: "USDT" },
    { id: "usdc-arbitrum", chain: "Arbitrum", coin: "USDC" },
    { id: "usdc-base", chain: "Base", coin: "USDC" },
  ]);
  assert.equal(new Set(RAILS.map((r) => r.id)).size, RAILS.length, "rail ids are unique");
});

test("each new chain reads its own dataset and token, priced in its gas coin", async () => {
  const by = Object.fromEntries(READERS.map((r) => [r.chain, r]));
  const bnb = await asks(by["BNB Chain"]);
  assert.deepEqual([...bnb.datasets], ["binance-mainnet"]);
  assert.deepEqual([...bnb.tokens], ["0x55d398326f99059ff775485246999027b3197955"]);
  assert.deepEqual(bnb.coins, ["coingecko:binancecoin"]);
  assert.equal(bnb.fields.l1Fee, undefined);

  const arb = await asks(by.Arbitrum);
  assert.deepEqual([...arb.datasets], ["arbitrum-one"]);
  assert.deepEqual([...arb.tokens], ["0xaf88d065e77c8cc2239327c5edb3a432268e5831"]);
  assert.deepEqual(arb.coins, ["coingecko:ethereum"]);
  assert.equal(arb.fields.transactionIndex, true, "Arbitrum matches receipts by index");

  const base = await asks(by.Base);
  assert.deepEqual([...base.datasets], ["base-mainnet"]);
  assert.deepEqual([...base.tokens], ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"]);
  assert.deepEqual(base.coins, ["coingecko:ethereum"]);
  assert.equal(base.fields.l1Fee, true, "the cost on Base includes the L1 fee");
});
