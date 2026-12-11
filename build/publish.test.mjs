import { test } from "node:test";
import assert from "node:assert/strict";
import { costBand, BAND_LABELS, buildPageData, WINDOW_DAYS } from "./publish.mjs";
import { serializeHistory, mergeDay } from "./history.mjs";

const RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC" }];
const NOW = Date.parse("2026-12-10T03:30:00Z");
const row = (day, rail, median, high = median * 3, transfers = 400) => ({ day, rail, median, high, transfers });
const shift = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

test("the cost band is right at and around $0.01 and $1", () => {
  assert.equal(costBand(0), "good");
  assert.equal(costBand(0.00999), "good");
  assert.equal(costBand(0.01), "middle");
  assert.equal(costBand(0.5), "middle");
  assert.equal(costBand(1), "middle");
  assert.equal(costBand(1.0001), "weak");
  assert.deepEqual(BAND_LABELS, { good: "Good", middle: "Middle", weak: "Weak" });
});

test("cost and high fee are the median of the daily figures, with the number of days used", () => {
  const history = [row("2026-12-07", "usdc-ethereum", 0.01, 0.05), row("2026-12-08", "usdc-ethereum", 0.02, 0.06), row("2026-12-09", "usdc-ethereum", 0.04, 0.09)];
  const d = buildPageData({ rails: RAILS, history, now: NOW });
  const usdc = d.rails.find((r) => r.id === "usdc-ethereum");
  assert.deepEqual(usdc.cost, { usd: 0.02, band: "middle", label: "Middle", days: 3 });
  assert.deepEqual(usdc.high, { usd: 0.06, days: 3 });
  assert.equal(usdc.transfers, 400, "transfers measured on the latest day");
  assert.equal(d.dataDay, "2026-12-09");
  assert.equal(d.generatedAt, "2026-12-10T03:30:00.000Z");
  assert.deepEqual(d.bands.cost, { good: "under $0.01", middle: "$0.01 to $1", weak: "over $1" });
});

test("only the last 30 days count", () => {
  const history = Array.from({ length: 40 }, (_, i) => row(shift("2026-12-09", -i), "usdt-ethereum", i < WINDOW_DAYS ? 0.03 : 5));
  const d = buildPageData({ rails: RAILS, history, now: NOW });
  const usdt = d.rails.find((r) => r.id === "usdt-ethereum");
  assert.equal(usdt.cost.usd, 0.03);
  assert.equal(usdt.cost.days, 30);
});

test("a rail with no measured day shows Not measured with a reason, never zero or blank", () => {
  const d = buildPageData({ rails: RAILS, history: [row("2026-12-09", "usdt-ethereum", 0.03)], now: NOW });
  const usdc = d.rails.find((r) => r.id === "usdc-ethereum");
  assert.equal(usdc.cost.usd, undefined);
  assert.match(usdc.cost.notMeasured, /^\S.{10,}$/);
  assert.match(usdc.high.notMeasured, /^\S.{10,}$/);
  assert.equal(usdc.transfers, null);
});

test("days with too few transfers give Not measured with that reason", () => {
  const d = buildPageData({ rails: RAILS, history: [{ day: "2026-12-09", rail: "usdt-ethereum", median: null, high: null, transfers: 4 }], now: NOW });
  const usdt = d.rails.find((r) => r.id === "usdt-ethereum");
  assert.match(usdt.cost.notMeasured, /too few/i);
  assert.equal(usdt.transfers, 4);
});

test("data is checked before it is written: a broken row stops the publish", () => {
  for (const bad of [row("2026-12-09", "usdt-ethereum", -1), row("2026-12-09", "usdt-ethereum", NaN), row("2026-12-09", "usdt-ethereum", 0.05, 0.01), row("2026-12-09", "usdt-ethereum", 0, 0), row("9 Dec", "usdt-ethereum", 0.03), { ...row("2026-12-09", "usdt-ethereum", 0.03), transfers: -2 }])
    assert.throws(() => buildPageData({ rails: RAILS, history: [bad], now: NOW }), /history/, JSON.stringify(bad));
});

test("published data holds totals only: no addresses, no transaction hashes, no score", () => {
  // even if a reader one day leaks extra fields into its rows, they never reach the page or the history
  const leak = { to: "0xdac17f958d2ee523a2206206994597c13d831ec7", hash: "0x" + "ab".repeat(32), from: "0x" + "cd".repeat(20) };
  const history = [{ ...row("2026-12-09", "usdt-ethereum", 0.03), ...leak }, { ...row("2026-12-09", "usdc-ethereum", 0.016), ...leak }];
  const d = buildPageData({ rails: RAILS, history, now: NOW });
  const text = JSON.stringify(d) + serializeHistory(mergeDay([], history));
  assert.doesNotMatch(text, /0x[0-9a-fA-F]{40}/);
  assert.doesNotMatch(text, /score/i);
  for (const r of d.rails) assert.deepEqual(Object.keys(r).sort(), ["chain", "coin", "cost", "high", "id", "lastDay", "latest", "newWallet", "transfers"]);
});

test("a rail not read on the latest day keeps its figures but has no count for that day", () => {
  const d = buildPageData({ rails: RAILS, history: [row("2026-12-08", "usdt-ethereum", 0.03), row("2026-12-09", "usdc-ethereum", 0.016)], now: NOW });
  const usdt = d.rails.find((r) => r.id === "usdt-ethereum");
  assert.equal(usdt.lastDay, "2026-12-08");
  assert.equal(usdt.transfers, null);
  assert.equal(usdt.cost.usd, 0.03);
});

test("the latest daily value is the median of the rail's last day read, with that day", () => {
  const d = buildPageData({ rails: RAILS, history: [row("2026-12-07", "usdt-ethereum", 0.05), row("2026-12-08", "usdt-ethereum", 0.03), row("2026-12-09", "usdc-ethereum", 0.016)], now: NOW });
  assert.deepEqual(d.rails.find((r) => r.id === "usdt-ethereum").latest, { day: "2026-12-08", usd: 0.03 });
  assert.deepEqual(d.rails.find((r) => r.id === "usdc-ethereum").latest, { day: "2026-12-09", usd: 0.016 });
});

test("a last day with too few transfers, or no day at all, gives a latest value of Not measured with a reason", () => {
  const d = buildPageData({ rails: RAILS, history: [row("2026-12-08", "usdt-ethereum", 0.03), { day: "2026-12-09", rail: "usdt-ethereum", median: null, high: null, transfers: 3 }], now: NOW });
  const usdt = d.rails.find((r) => r.id === "usdt-ethereum");
  assert.equal(usdt.latest.day, "2026-12-09");
  assert.match(usdt.latest.notMeasured, /too few/i);
  assert.equal(usdt.latest.usd, undefined);
  assert.match(d.rails.find((r) => r.id === "usdc-ethereum").latest.notMeasured, /^\S.{10,}$/);
});

const SOL_RAILS = [{ id: "usdc-solana", chain: "Solana", coin: "USDC", measuresNewWallet: true }, { id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }];
const solRow = (day, newWallet, newTransfers = 60) => ({ ...row(day, "usdc-solana", 0.0005), newWallet, newTransfers });

test("the new-wallet cost is the median of the daily figures, with the number of days used", () => {
  const history = [solRow("2026-12-07", 0.12), solRow("2026-12-08", 0.15), solRow("2026-12-09", 0.2), row("2026-12-09", "usdt-ethereum", 0.03)];
  const d = buildPageData({ rails: SOL_RAILS, history, now: NOW });
  assert.deepEqual(d.rails[0].newWallet, { usd: 0.15, days: 3 });
});

test("a chain whose new-wallet method is not proven shows Not measured with that reason, even with figures", () => {
  const d = buildPageData({ rails: SOL_RAILS, history: [row("2026-12-09", "usdt-ethereum", 0.03)], now: NOW });
  assert.match(d.rails[1].newWallet.notMeasured, /not proven/i);
});

test("days with too few new-wallet transfers, or no day read, give Not measured with the reason", () => {
  let d = buildPageData({ rails: SOL_RAILS, history: [solRow("2026-12-09", null, 3)], now: NOW });
  assert.match(d.rails[0].newWallet.notMeasured, /too few/i);
  d = buildPageData({ rails: SOL_RAILS, history: [row("2026-12-09", "usdt-ethereum", 0.03)], now: NOW });
  assert.match(d.rails[0].newWallet.notMeasured, /no day read/i);
  // days read before new wallets were measured on this chain are not "too few"
  d = buildPageData({ rails: SOL_RAILS, history: [row("2026-12-09", "usdc-solana", 0.0005)], now: NOW });
  assert.match(d.rails[0].newWallet.notMeasured, /not measured on the days read/i);
});

test("a broken new-wallet figure stops the publish", () => {
  for (const bad of [solRow("2026-12-09", 0), solRow("2026-12-09", -1), solRow("2026-12-09", NaN), solRow("2026-12-09", 0.1, -1), solRow("2026-12-09", 0.1, 1.5), solRow("2026-12-09", 0.1, null), solRow("2026-12-09", 0.1, 3), solRow("2026-12-09", null, 60)])
    assert.throws(() => buildPageData({ rails: SOL_RAILS, history: [bad], now: NOW }), /history/, JSON.stringify(bad));
});

// ---- Tron: full price and the staked or rented share (issue #6) ----
const TRON = [...RAILS, { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, burnPrice: true }];
// a day without a share is a day with too few transfers
const tron = (day, median, newWallet, stakedShare) => ({ ...(stakedShare === null ? row(day, "usdt-tron", null, null, 4) : row(day, "usdt-tron", median, median)), newWallet, newTransfers: newWallet === null ? 5 : 300, stakedShare });
const tronOf = (history) => buildPageData({ rails: TRON, history, now: NOW }).rails.find((r) => r.id === "usdt-tron");

test("a burn-price rail publishes that its cost is the full price, with the staked or rented share of its days", () => {
  const t = tronOf([tron("2026-12-07", 1.8, 3.5, 0.89), tron("2026-12-08", 1.8, 3.5, 0.93), tron("2026-12-09", 1.83, 3.61, 0.91)]);
  assert.deepEqual(t.fullPrice, { stakedShare: 0.91, days: 3 });
  assert.deepEqual(t.newWallet, { usd: 3.5, days: 3 }, "the cost to a new wallet stays apart from the cost");
  assert.equal(t.cost.usd, 1.8);
  assert.equal(buildPageData({ rails: TRON, history: [tron("2026-12-09", 1.83, 3.61, 0.91)], now: NOW }).rails[0].fullPrice, undefined, "other rails have no full-price note");
});

test("a share of 0 is published as 0, and days without a share are left out of its median", () => {
  assert.deepEqual(tronOf([tron("2026-12-09", 1.83, 3.61, 0)]).fullPrice, { stakedShare: 0, days: 1 });
  assert.deepEqual(tronOf([tron("2026-12-07", 1.8, 3.4, 0.89), tron("2026-12-08", 1.8, 3.4, null), tron("2026-12-09", 1.83, 3.6, 0.93)]).fullPrice, { stakedShare: 0.89, days: 2 });
});

test("a burn-price rail with no measured share says Not measured with a reason, never 0%", () => {
  assert.match(tronOf([tron("2026-12-09", 1.83, 3.61, null)]).fullPrice.notMeasured, /^\S.{10,}$/);
  assert.match(tronOf([]).fullPrice.notMeasured, /No day read/);
});

test("a broken staked or rented share stops the publish", () => {
  for (const bad of [1.2, -0.1, "91%", NaN])
    assert.throws(() => buildPageData({ rails: TRON, history: [tron("2026-12-09", 1.83, 3.6, bad)], now: NOW }), /history/, String(bad));
});

test("a Tron row with enough transfers but no share, or a share on another rail, stops the publish", () => {
  const { stakedShare, ...old } = tron("2026-12-09", 1.83, 3.61, 0.9);
  assert.throws(() => buildPageData({ rails: TRON, history: [old], now: NOW }), /no staked or rented share/);
  assert.throws(() => buildPageData({ rails: TRON, history: [{ ...row("2026-12-09", "usdt-ethereum", 0.03), stakedShare: 0.5 }], now: NOW }), /does not use the burn price/);
  assert.match(tronOf([{ ...old, transfers: 4, median: null, high: null }]).fullPrice.notMeasured, /\S/, "a day with too few transfers has no share and says so");
});

test("a share from before the 30-day window is left out", () => {
  const t = tronOf([tron(shift("2026-12-09", -WINDOW_DAYS), 1.8, 3.5, 0.5), tron("2026-12-09", 1.83, 3.61, 0.91)]);
  assert.deepEqual(t.fullPrice, { stakedShare: 0.91, days: 1 });
});
