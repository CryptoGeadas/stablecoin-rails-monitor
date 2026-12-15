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
    { id: "usdt-bnb", chain: "BNB Chain", coin: "USDT", measuresNewWallet: true, outages: true },
    { id: "usdc-arbitrum", chain: "Arbitrum", coin: "USDC", measuresNewWallet: true, outages: true },
    { id: "usdc-base", chain: "Base", coin: "USDC", measuresNewWallet: true, outages: true },
  ]);
  assert.equal(new Set(RAILS.map((r) => r.id)).size, RAILS.length, "rail ids are unique");
});

test("each new chain reads its own dataset and token, priced in its gas coin", async () => {
  const by = Object.fromEntries(READERS.map((r) => [r.chain, r]));
  const bnb = await asks(by["BNB Chain"].only(["usdt-bnb"]));
  assert.deepEqual([...bnb.datasets], ["binance-mainnet"]);
  assert.deepEqual([...bnb.tokens], ["0x55d398326f99059ff775485246999027b3197955"]);
  assert.deepEqual(bnb.coins, ["coingecko:binancecoin"]);
  assert.equal(bnb.fields.l1Fee, undefined);

  const arb = await asks(by.Arbitrum.only(["usdc-arbitrum"]));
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

test("a rail waiting to join is read only when it is on the list, with its own token", async () => {
  const by = Object.fromEntries(READERS.map((r) => [r.chain, r]));
  assert.deepEqual(RAILS.filter((r) => r.waiting).map((r) => r.id), ["usdc-bnb", "usdt-arbitrum"]);
  assert.deepEqual([...(await asks(by["BNB Chain"].only(["usdc-bnb"]))).tokens], ["0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d"]);
  assert.deepEqual([...(await asks(by.Arbitrum.only(["usdt-arbitrum"]))).tokens], ["0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9"]);
});

test("speed and outages are read on all six chains, each with its time until final", async () => {
  const { READERS, RAILS } = await import("./rails.mjs");
  const { FINALITY } = await import("./finality.mjs");
  const all = ["Ethereum", "BNB Chain", "Arbitrum", "Base", "Tron", "Solana"];
  assert.deepEqual(READERS.filter((r) => r.readSpeed).map((r) => r.chain), all);
  assert.deepEqual([...new Set(RAILS.filter((r) => r.outages).map((r) => r.chain))], all);
  assert.ok(RAILS.every((r) => r.outages), "every rail shows its chain's outages");
  for (const r of READERS.filter((x) => x.readSpeed)) assert.ok(FINALITY[r.chain], r.chain);
});

test("each speed reader reads its own chain's dataset with the right block type", async () => {
  const asked = [];
  for (const r of READERS.filter((x) => x.readSpeed)) {
    const portal = { async blockAt(ds) { asked.push(ds); throw new Error("stop"); }, async stream() { throw new Error("stop"); } };
    await assert.rejects(r.readSpeed({ day: "2026-12-09", portal }), /stop/);
  }
  assert.deepEqual(asked, ["ethereum-mainnet", "binance-mainnet", "arbitrum-one", "base-mainnet", "tron-mainnet", "solana-mainnet"]);
  // the block type of the full-day readers: Tron reads tron headers, the others evm (Base and
  // Solana sample first: their types are checked in sampled-outages.test.mjs)
  const types = [];
  for (const r of READERS.filter((x) => x.readSpeed && !["Base", "Solana"].includes(x.chain))) {
    let n = 0;
    const portal = { async blockAt() { return 100 + n++; }, async stream(ds, q) { types.push(`${ds}/${q.type}`); throw new Error("stop"); } };
    await assert.rejects(r.readSpeed({ day: "2026-12-09", portal }), /stop/);
  }
  assert.deepEqual(types, ["ethereum-mainnet/evm", "binance-mainnet/evm", "arbitrum-one/evm", "tron-mainnet/tron"]);
});
