import { test } from "node:test";
import assert from "node:assert/strict";
import { railList, supplyOf, checkSupplyRow, JOIN_USD, EXIT_DAYS } from "./raillist.mjs";
import { RAILS } from "./rails.mjs";

const shift = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const END = "2026-12-14";
// one row per day up to END; each chain's figures are in billions, oldest first
const rows = (chains, coin = "USDC") => {
  const n = Math.max(...Object.values(chains).map((l) => l.length));
  return Array.from({ length: n }, (_, i) => {
    const figures = Object.fromEntries(Object.entries(chains).map(([c, l]) => [c, l[i + l.length - n]]).filter(([, b]) => b != null).map(([c, b]) => [c, b * 1e9]));
    const blank = { total: 100e9, chains: {} };
    return { day: shift(END, i + 1 - n), coins: { USDT: blank, USDC: blank, [coin]: { total: 100e9, chains: figures } } };
  });
};
const days = (n, x) => Array(n).fill(x);
const ids = (supplyHistory, rails = RAILS) => railList({ rails, supplyHistory }).map((r) => r.id);

test("the rule is $2 billion to join and 30 days in a row below it to leave", () => {
  assert.equal(JOIN_USD, 2e9);
  assert.equal(EXIT_DAYS, 30);
});

test("a rail joins at $2 billion when its chain has a reader, and not just under it", () => {
  assert.ok(RAILS.find((r) => r.id === "usdc-bnb").waiting, "USDC on BNB Chain has a reader but starts off the list");
  assert.ok(!ids(rows({ "BNB Chain": days(31, 1.999999) })).includes("usdc-bnb"));
  const list = railList({ rails: RAILS, supplyHistory: rows({ "BNB Chain": [...days(30, 1.9), 2] }) });
  const joined = list.find((r) => r.id === "usdc-bnb");
  assert.equal(joined.noReader, undefined, "it has a reader, so it is measured");
  assert.equal(joined.measuresNewWallet, true);
});

test("a rail leaves after 30 days in a row below $2 billion, not after 29", () => {
  assert.ok(ids(rows({ Arbitrum: [2.1, ...days(29, 1.9)] })).includes("usdc-arbitrum"));
  assert.ok(!ids(rows({ Arbitrum: [2.1, ...days(30, 1.9)] })).includes("usdc-arbitrum"));
});

test("one day above $2 billion restarts the count", () => {
  assert.ok(ids(rows({ Arbitrum: [2.1, ...days(29, 1.9), 2, ...days(29, 1.9)] })).includes("usdc-arbitrum"));
  assert.ok(!ids(rows({ Arbitrum: [2.1, ...days(29, 1.9), 2, ...days(30, 1.9)] })).includes("usdc-arbitrum"));
});

test("a day whose supply was not read never counts as a day below", () => {
  const h = rows({ Arbitrum: [2.1, ...days(30, 1.9)] });
  h.splice(10, 1); // a day with no row
  assert.ok(ids(h).includes("usdc-arbitrum"));
  const h2 = rows({ Arbitrum: [2.1, ...days(29, 1.9), null] }); // a row without this rail's figure
  assert.ok(ids(h2).includes("usdc-arbitrum"));
});

test("a rail already on the list needs 30 read days below before it leaves, also when the supply history is new", () => {
  assert.ok(ids(rows({ Arbitrum: days(29, 1.9) })).includes("usdc-arbitrum"));
  assert.ok(!ids(rows({ Arbitrum: days(30, 1.9) })).includes("usdc-arbitrum"));
});

test("with no supply ever read, the list is the rails that start on it", () => {
  assert.deepEqual(ids([]), RAILS.filter((r) => !r.waiting).map((r) => r.id));
  assert.equal(ids([]).length, 8);
});

test("a rail over the line on a chain without a reader is listed last, with the reason", () => {
  const list = railList({ rails: RAILS, supplyHistory: rows({ Hyperliquid: [5.6], Arc: [2.3], Ethereum: [40] }) });
  assert.deepEqual(list.slice(-2).map((r) => [r.id, r.chain, r.coin]), [["usdc-hyperliquid", "Hyperliquid", "USDC"], ["usdc-arc", "Arc", "USDC"]]);
  assert.match(list.at(-2).noReader, /Hyperliquid is a trading venue/);
  assert.match(list.at(-1).noReader, /no reader for Arc/);
});

test("a coin not read yet on a chain that has a reader is listed with its own reason", () => {
  const r = railList({ rails: RAILS, supplyHistory: rows({ Base: [2.5] }, "USDT") }).at(-1);
  assert.equal(r.id, "usdt-base");
  assert.match(r.noReader, /no reader for USDT on Base/);
});

test("a rail's supply comes with its change over 30 days", () => {
  const h = rows({ Arbitrum: [2.5, ...days(29, 2.2), 2] });
  assert.deepEqual(supplyOf({ chain: "Arbitrum", coin: "USDC" }, h, END), { day: END, usd: 2e9, change: { share: -0.2, days: 30 } });
  const short = supplyOf({ chain: "Arbitrum", coin: "USDC" }, h.slice(1), END);
  assert.equal(short.usd, 2e9);
  assert.match(short.change.notMeasured, /14 Nov|2026-11-14/);
});

test("supply that was not read for the data day is Not measured with the last figure apart, never 0", () => {
  const h = rows({ Arbitrum: days(31, 2.1) });
  const s = supplyOf({ chain: "Arbitrum", coin: "USDC" }, h, shift(END, 1));
  assert.equal(s.usd, undefined);
  assert.match(s.notMeasured, /could not be read/);
  assert.deepEqual(s.last, { day: END, usd: 2.1e9 });
  assert.match(supplyOf({ chain: "Arbitrum", coin: "USDC" }, [], END).notMeasured, /not been read yet/);
  assert.match(supplyOf({ chain: "Base", coin: "USDC" }, h, END).notMeasured, /no figure/);
});

test("a supply row with an impossible figure is refused", () => {
  const good = rows({ Arbitrum: [2] })[0];
  assert.equal(checkSupplyRow(good), null);
  const bad = (f) => { const r = structuredClone(good); f(r); return checkSupplyRow(r); };
  assert.match(bad((r) => { r.day = "2026-13-01"; }), /bad day/);
  assert.match(bad((r) => { r.coins.USDT.total = 0; }), /USDT/);
  assert.match(bad((r) => { delete r.coins.USDC; }), /USDC/);
  assert.match(bad((r) => { r.coins.USDC.chains.Arbitrum = 0; }), /Arbitrum/);
  assert.match(bad((r) => { r.coins.USDC.chains.Arbitrum = 200e9; }), /more than/);
});
