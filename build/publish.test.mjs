import { test } from "node:test";
import assert from "node:assert/strict";
import { costBand, BAND_LABELS, buildPageData, WINDOW_DAYS } from "./publish.mjs";
import { serializeHistory, mergeDay, serializeChainHistory } from "./history.mjs";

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
  const chainHistory = [{ day: "2026-12-09", chain: "Ethereum", blocks: 7200, blockSeconds: 12, outages: [{ start: "2026-12-09T10:00:00Z", seconds: 90, inDay: 90, block: 21962149, ...leak }], ...leak }];
  const d = buildPageData({ rails: RAILS.map((r) => ({ ...r, outages: true })), history, chainHistory, now: NOW });
  const text = JSON.stringify(d) + serializeHistory(mergeDay([], history)) + serializeChainHistory(chainHistory);
  assert.doesNotMatch(text, /0x[0-9a-fA-F]{40}/);
  assert.doesNotMatch(text, /score|21962149/i);
  for (const r of d.rails) assert.deepEqual(Object.keys(r).sort(), ["best", "blockTime", "chain", "coin", "cost", "daily", "final", "high", "id", "incidents", "lastDay", "latest", "newWallet", "outages", "supply", "transfers"]);
  // an incidents file with extra fields never passes them to the page
  const inc = buildPageData({ rails: [{ id: "usdc-base", chain: "Base", coin: "USDC" }], history: [], incidents: { Base: { day: "2026-12-09", page: "https://status.base.org", incidents: [{ day: "2026-12-05", title: "a", link: "https://status.base.org/incidents/x", ...leak }], ...leak } }, now: NOW });
  assert.doesNotMatch(JSON.stringify(inc), /0x[0-9a-fA-F]{40}/);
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

// ── speed and outages ──────────────────────────────────────────────────────────────────
import { outageBand, OUTAGE_DAYS } from "./publish.mjs";
const CRAILS = [{ id: "usdt-tron", chain: "Tron", coin: "USDT", outages: true }, { id: "usdc-new", chain: "New chain", coin: "USDC" }, { id: "usdc-arbitrum", chain: "Arbitrum", coin: "USDC", outages: true }];
const crow = (day, chain, outages = [], blockSeconds = 3) => ({ day, chain, blocks: 28_800, blockSeconds, outages });
const page = (chainHistory, history = [row("2026-12-09", "usdt-tron", 1.8)]) => buildPageData({ rails: CRAILS, history, chainHistory, now: NOW });
const tronRail = (d) => d.rails.find((r) => r.id === "usdt-tron");

test("the outage band is right at 0 and around 60 minutes", () => {
  assert.equal(outageBand(0), "good");
  assert.equal(outageBand(0.01), "middle");
  assert.equal(outageBand(59.99), "middle");
  assert.equal(outageBand(60), "weak");
  assert.equal(OUTAGE_DAYS, 90);
});

test("time until final comes from chain rules, with its source link, and is labelled so", () => {
  const d = page([]);
  assert.deepEqual(tronRail(d).final, { seconds: 57, text: "about 57 s", band: "good", label: "Good", from: "chain rules", rule: tronRail(d).final.rule, source: "https://developers.tron.network/docs/concensus" });
  const arb = d.rails.find((r) => r.id === "usdc-arbitrum").final;
  assert.match(arb.text, /^about \d+ min$/);
  assert.equal(arb.band, "weak");
  assert.equal(arb.from, "chain rules");
  assert.match(d.rails.find((r) => r.id === "usdc-new").final.notMeasured, /not added yet/);
  assert.deepEqual(d.bands.final, { good: "under 2 min", middle: "2 to 15 min", weak: "over 15 min" });
  assert.deepEqual(d.bands.outages, { good: "0 minutes", middle: "more than 0 and under 60 minutes", weak: "60 minutes or more" });
});

test("with fewer than 90 complete days, outages give minutes and days read, and no band", () => {
  const d = page([crow("2026-12-08", "Tron"), crow("2026-12-09", "Tron", [{ start: "2026-12-09T10:00:00Z", seconds: 90, inDay: 90 }])]);
  const o = tronRail(d).outages;
  assert.deepEqual(o.days90, { minutes: 1.5, count: 1, daysRead: 2 });
  assert.deepEqual(o.days30, { minutes: 1.5, count: 1, daysRead: 2 });
  assert.equal(o.strip.length, 90);
  assert.deepEqual(o.strip.at(-1), { day: "2026-12-09", state: "outage", minutes: 1.5 });
  assert.deepEqual(o.strip.at(-2), { day: "2026-12-08", state: "clear", minutes: 0 });
  assert.deepEqual(o.strip.at(-3), { day: "2026-12-07", state: "notRead" });
  assert.deepEqual(o.list, [{ day: "2026-12-09", start: "10:00 UTC", minutes: 1.5 }]);
});

test("with 90 complete days, the outage figure gets its band", () => {
  const all = Array.from({ length: 90 }, (_, i) => crow(shift("2026-12-09", -i), "Tron"));
  assert.deepEqual(tronRail(page(all)).outages.days90, { minutes: 0, count: 0, daysRead: 90, band: "good", label: "Good" });
  all[5] = crow(all[5].day, "Tron", [{ start: `${all[5].day}T03:00:00Z`, seconds: 3_600, inDay: 3_600 }]);
  assert.deepEqual(tronRail(page(all)).outages.days90, { minutes: 60, count: 1, daysRead: 90, band: "weak", label: "Weak" });
  assert.equal(tronRail(page(all)).outages.days30.minutes, 60);
  // a day missing in the 90: no band, even though 89 days are clean
  assert.equal(tronRail(page(all.filter((_, i) => i !== 40))).outages.days90.band, undefined);
});

test("an outage that crosses midnight counts once, its minutes split between the two days", () => {
  const d = page([
    crow("2026-12-08", "Tron", [{ start: "2026-12-08T23:58:00Z", seconds: 300, inDay: 120 }]),
    crow("2026-12-09", "Tron", [{ start: "2026-12-08T23:58:00Z", seconds: 300, inDay: 180 }]),
  ]);
  const o = tronRail(d).outages;
  assert.deepEqual(o.days90, { minutes: 5, count: 1, daysRead: 2 });
  assert.deepEqual(o.strip.slice(-2).map((x) => x.minutes), [2, 3]);
  assert.deepEqual(o.list, [{ day: "2026-12-08", start: "23:58 UTC", minutes: 5 }]);
});

test("a day not read is never a day without outages", () => {
  const d = page([]);
  assert.deepEqual(tronRail(d).outages.days90, { minutes: null, count: null, daysRead: 0 });
  assert.ok(tronRail(d).outages.strip.every((x) => x.state === "notRead"));
  assert.match(d.rails.find((r) => r.id === "usdc-new").outages.notMeasured, /not read yet/);
});

test("the measured time between blocks is the median of the daily figures, and Arbitrum says how soon a transfer shows up", () => {
  const d = page([crow("2026-12-08", "Arbitrum", [], 0.25), crow("2026-12-09", "Arbitrum", [], 0.26), crow("2026-12-07", "Arbitrum", [], 0.24)]);
  const arb = d.rails.find((r) => r.id === "usdc-arbitrum");
  assert.deepEqual(arb.blockTime, { seconds: 0.25, days: 3 });
  assert.equal(arb.showsUp, true);
  assert.equal(tronRail(d).showsUp, undefined);
  assert.match(tronRail(d).blockTime.notMeasured, /\w/);
});

test("Base and Solana show speed, time until final from chain rules and outages like the other chains; Base says how soon a transfer shows up", () => {
  const rails = [{ id: "usdc-base", chain: "Base", coin: "USDC", outages: true }, { id: "usdc-solana", chain: "Solana", coin: "USDC", outages: true }];
  const chainHistory = [
    { day: "2026-12-09", chain: "Base", blocks: 43_200, blockSeconds: 2, outages: [{ start: "2026-12-09T06:07:00Z", seconds: 1_980, inDay: 1_980 }] },
    { day: "2026-12-09", chain: "Solana", blocks: 210_000, blockSeconds: 0.411, outages: [] },
  ];
  const d = buildPageData({ rails, history: [row("2026-12-09", "usdc-base", 0.001), row("2026-12-09", "usdc-solana", 0.001)], chainHistory, now: NOW });
  const [base, sol] = d.rails;
  assert.deepEqual([base.final.text, base.final.band, base.final.from], ["about 17 min", "weak", "chain rules"]);
  assert.match(base.final.source, /^https:\/\/docs\.base\.org\//);
  assert.deepEqual([sol.final.text, sol.final.band, sol.final.from], ["about 0.15 s", "good", "chain rules"]);
  assert.match(sol.final.source, /^https:\/\/solana\.com\//);
  assert.deepEqual(base.blockTime, { seconds: 2, days: 1 });
  assert.equal(base.showsUp, true);
  assert.equal(sol.showsUp, undefined, "Solana is final in seconds: nothing to add");
  assert.deepEqual(base.outages.days90, { minutes: 33, count: 1, daysRead: 1 });
  assert.deepEqual(sol.outages.days90, { minutes: 0, count: 0, daysRead: 1 });
});

test("a broken chain row stops the publish", () => {
  assert.throws(() => page([crow("2026-12-09", "Tron", [{ start: "2026-12-09T10:00:00Z", seconds: 30, inDay: 30 }])]), /chain row/);
});

test("the 90-day band is set on the exact minutes: 3599 s is Middle, 3600 s is Weak", () => {
  const days = (sec) => Array.from({ length: 90 }, (_, i) => crow(shift("2026-12-09", -i), "Tron", i === 3 ? [{ start: `${shift("2026-12-09", -3)}T05:00:00Z`, seconds: sec, inDay: sec }] : []));
  assert.equal(tronRail(page(days(3599))).outages.days90.band, "middle");
  assert.ok(tronRail(page(days(3599))).outages.days90.minutes < 60);
  assert.equal(tronRail(page(days(3600))).outages.days90.band, "weak");
  // 2 s of a real outage is not 0
  assert.equal(tronRail(page(days(62).map((r, i) => (i === 3 ? { ...r, outages: [{ start: `${r.day}T23:59:58Z`, seconds: 62, inDay: 2 }] } : r)))).outages.days90.band, "middle");
});

test("an outage that started before the 90-day window is listed on the window's first day", () => {
  const first = shift("2026-12-09", -89);
  const o = tronRail(page([crow(first, "Tron", [{ start: `${shift(first, -1)}T23:58:00Z`, seconds: 300, inDay: 180 }])])).outages;
  assert.deepEqual(o.list, [{ day: first, start: "before 00:00 UTC", minutes: 5 }]);
  assert.equal(o.days90.minutes, 3, "only its part inside the window counts");
});

test("the outage window ends on the data day, like the cost", () => {
  const o = tronRail(page([crow("2026-12-09", "Tron"), crow("2026-12-10", "Tron")])).outages;
  assert.equal(o.strip.at(-1).day, "2026-12-09");
});

test("every chain with outages has its time until final from chain rules, with a source", () => {
  const rails = ["Ethereum", "Tron", "BNB Chain", "Arbitrum"].map((chain, i) => ({ id: `r${i}`, chain, coin: "USDT", outages: true }));
  for (const r of buildPageData({ rails, history: [], now: NOW }).rails) {
    assert.equal(r.final.from, "chain rules", r.chain);
    assert.match(r.final.source, /^https:\/\//, r.chain);
  }
});

// ── incidents (status pages) ──
const INC_RAILS = [{ id: "usdc-base", chain: "Base", coin: "USDC" }, { id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }];
const incOf = (incidents, id = "usdc-base") => buildPageData({ rails: INC_RAILS, history: [], incidents, now: NOW }).rails.find((r) => r.id === id).incidents;
const good = { day: "2026-12-09", page: "https://status.base.org", incidents: [{ day: "2026-12-05", title: "Base Mainnet withdrawal delays", link: "https://status.base.org/incidents/314ld3l8pm1w" }] };

test("incidents: a chain read from its status page gives the list, the page and the day it was read for", () => {
  assert.deepEqual(incOf({ Base: good }), { page: "https://status.base.org", day: "2026-12-09", list: good.incidents });
  assert.deepEqual(incOf({ Base: { ...good, incidents: [], since: "2026-11-01" } }), { page: "https://status.base.org", day: "2026-12-09", list: [], since: "2026-11-01" });
});

test("incidents: a chain with no official status page says so, with the places checked, never an empty list", () => {
  const e = incOf({}, "usdt-ethereum");
  assert.equal(e.noPage, true);
  assert.ok(e.checked.length);
  assert.equal(e.list, undefined);
});

test("incidents: a feed that failed is not read, with its reason, and keeps its last good list apart", () => {
  const failed = { ...good, failed: { day: "2026-12-10", reason: "HTTP 503" } };
  assert.deepEqual(incOf({ Base: failed }), { page: "https://status.base.org", notRead: "HTTP 503", failedDay: "2026-12-10", last: { day: "2026-12-09", list: good.incidents } });
  assert.deepEqual(incOf({ Base: { page: "https://status.base.org", failed: { day: "2026-12-10", reason: "timed out" } } }), { page: "https://status.base.org", notRead: "timed out", failedDay: "2026-12-10" });
  assert.deepEqual(incOf({}), { page: "https://status.base.org", notYet: true });
});

test("incidents: a broken incidents file stops the publish", () => {
  for (const bad of [{ Base: { ...good, incidents: [{ day: "2026-12-05", title: 5, link: "https://status.base.org/x" }] } }, { Base: { ...good, incidents: [{ day: "x", title: "a", link: "https://status.base.org/x" }] } }, { Base: { ...good, incidents: [{ day: "2026-12-05", title: "a", link: "javascript:alert(1)" }] } }, { Base: { ...good, day: "soon" } }, { Base: { page: "https://status.base.org" } }, { Nowhere: good }, { Base: { ...good, page: "https://evil.example" } }, { Ethereum: good }, { Base: { ...good, since: "x" } }, { Base: { ...good, failed: { day: "2026-12-10", reason: "" } } }])
    assert.throws(() => incOf(bad), /incidents/, JSON.stringify(bad).slice(0, 80));
});

// ── CCTP ──
const cLine = (n, secs = 30, fee = 0.0001) => ({ sent: n, times: Array(n).fill(secs), fees: Array(n).fill(fee) });
const cRow = (day, source, { arb = cLine(0), notArrived = 0, notReadable = 0 } = {}) => {
  const dests = ["Ethereum", "Arbitrum", "Base", "Solana"].filter((c) => c !== source);
  const timed = arb.times.length, a = { ...arb, sent: timed + notArrived + notReadable };
  const routes = Object.fromEntries(dests.map((to) => [to, { fast: to === "Arbitrum" ? a : cLine(0), standard: cLine(0) }]));
  return { day, source, windows: 1, seconds: 86400, burns: { routes: a.sent, other: 7 }, chosen: timed + notArrived + notReadable, notTimed: { notArrived, notReadable }, routes };
};

test("the page data has the 12 CCTP routes, each Not measured with its reason before any day is read", () => {
  const d = buildPageData({ rails: RAILS, history: [row("2026-12-09", "usdc-ethereum", 0.02)], now: NOW });
  assert.equal(d.cctp.routes.length, 12);
  assert.equal(d.cctp.days, 7);
  for (const r of d.cctp.routes) assert.match(r.notMeasured, /No day read yet/);
  assert.deepEqual(d.cctp.sources.map((s) => s.chain), ["Ethereum", "Arbitrum", "Base", "Solana"]);
  assert.match(d.cctp.sources[0].notMeasured, /No day read yet/);
});

test("CCTP lines pool the last 7 days up to the data day, and each source says what was read and what was not timed", () => {
  const cctpHistory = [cRow("2026-12-08", "Ethereum", { arb: cLine(6), notArrived: 1 }), cRow("2026-12-09", "Ethereum", { arb: cLine(6, 40), notReadable: 2 })];
  const d = buildPageData({ rails: RAILS, history: [row("2026-12-09", "usdc-ethereum", 0.02)], cctpHistory, now: NOW });
  const r = d.cctp.routes.find((x) => x.from === "Ethereum" && x.to === "Arbitrum");
  assert.equal(r.fast.timed, 12);
  assert.equal(r.fast.median.seconds, 30);
  assert.equal(d.cctp.end, "2026-12-09");
  const s = d.cctp.sources[0];
  assert.deepEqual({ days: s.days, lastDay: s.lastDay, burns: s.burns, chosen: s.chosen, timed: s.timed, notTimed: s.notTimed, read: s.read }, { days: 2, lastDay: "2026-12-09", burns: { routes: 15, other: 14 }, chosen: 15, timed: 12, notTimed: { notArrived: 1, notReadable: 2 }, read: "the whole day" });
});

test("the published CCTP data holds totals only: no list of times or fees, no address or hash", () => {
  const cctpHistory = [cRow("2026-12-09", "Ethereum", { arb: cLine(25) })];
  const d = buildPageData({ rails: RAILS, history: [row("2026-12-09", "usdc-ethereum", 0.02)], cctpHistory, now: NOW });
  const text = JSON.stringify(d.cctp);
  assert.doesNotMatch(text, /"times"|"fees"|0x[0-9a-f]{20,}/i);
  assert.ok(!JSON.stringify(d.cctp).includes("[30,"));
});

test("a broken CCTP row stops the publish", () => {
  const bad = cRow("2026-12-09", "Ethereum", { arb: cLine(5) }); bad.chosen = 99;
  assert.throws(() => buildPageData({ rails: RAILS, history: [], cctpHistory: [bad], now: NOW }), /cctp row 1/);
});

// ---- est. for a new-wallet method not proven yet (issue #8) ----
test("a rail whose new-wallet method is not proven yet gets est. on its new-wallet cost, others do not", () => {
  const rails = [{ ...SOL_RAILS[0], newWalletEst: true }, { id: "usdt-solana", chain: "Solana", coin: "USDT", measuresNewWallet: true }];
  const history = [solRow("2026-12-09", 0.12), { ...row("2026-12-09", "usdt-solana", 0.0005), newWallet: 0.1, newTransfers: 60 }];
  const d = buildPageData({ rails, history, now: NOW });
  assert.deepEqual(d.rails[0].newWallet, { usd: 0.12, days: 1, est: true });
  assert.deepEqual(d.rails[1].newWallet, { usd: 0.1, days: 1 });
  // Not measured stays Not measured, with no est.
  const none = buildPageData({ rails, history: [solRow("2026-12-09", null, 3)], now: NOW });
  assert.equal(none.rails[0].newWallet.est, undefined);
});

// ---- rail list, supply, best tags (issue #12) ----
const supplyRow = (day, chains, total = 100e9) => ({ day, coins: { USDT: { total, chains: chains.USDT ?? {} }, USDC: { total, chains: chains.USDC ?? {} } } });
const daysOf = (n, f, end = "2026-12-09") => Array.from({ length: n }, (_, i) => f(shift(end, i + 1 - n), n - 1 - i));
const BOTH = { USDT: { Ethereum: 60e9 }, USDC: { Ethereum: 40e9 } };

test("a rail that leaves the list keeps its history, and the page drops it", () => {
  const history = [row("2026-12-09", "usdt-ethereum", 0.03), row("2026-12-09", "usdc-ethereum", 0.02)];
  const below = (n) => daysOf(n, (d) => supplyRow(d, { USDT: { Ethereum: 60e9 }, USDC: { Ethereum: 1.9e9 } }));
  const d29 = buildPageData({ rails: RAILS, history, supplyHistory: below(29), now: NOW });
  assert.deepEqual(d29.rails.map((r) => r.id), ["usdt-ethereum", "usdc-ethereum"]);
  const before = structuredClone(history);
  const d30 = buildPageData({ rails: RAILS, history, supplyHistory: below(30), now: NOW });
  assert.deepEqual(d30.rails.map((r) => r.id), ["usdt-ethereum"]);
  assert.deepEqual(history, before);
});

test("a burn-price rail that left the list does not break the publish with its old rows", () => {
  const rails = [...RAILS, { id: "usdt-tron", chain: "Tron", coin: "USDT", burnPrice: true }];
  const history = [{ ...row("2026-12-09", "usdt-tron", 1.8), stakedShare: 0.9 }, row("2026-12-09", "usdt-ethereum", 0.03)];
  const d = buildPageData({ rails, history, supplyHistory: daysOf(30, (x) => supplyRow(x, { USDT: { Ethereum: 60e9, Tron: 1e9 }, USDC: { Ethereum: 40e9 } })), now: NOW });
  assert.ok(!d.rails.some((r) => r.id === "usdt-tron"));
});

test("a rail without a reader is Not measured on every measure, with the reason, and keeps its supply", () => {
  const d = buildPageData({ rails: RAILS, history: [row("2026-12-09", "usdt-ethereum", 0.03)], supplyHistory: [supplyRow("2026-12-09", { ...BOTH, USDC: { Ethereum: 40e9, Hyperliquid: 5.6e9 } })], now: NOW });
  const r = d.rails.at(-1);
  assert.equal(r.id, "usdc-hyperliquid");
  assert.match(r.noReader, /trading venue/);
  for (const k of ["cost", "high", "newWallet", "latest", "final", "blockTime", "outages", "incidents"]) assert.ok(r[k].notMeasured.length > 10, k);
  assert.equal(r.transfers, null);
  assert.equal(r.supply.usd, 5.6e9);
});

test("the page data gives the rule and the share of all USDT and USDC on the measured rails only", () => {
  const supplyHistory = [supplyRow("2026-12-09", { USDT: { Ethereum: 60e9 }, USDC: { Ethereum: 40e9, Hyperliquid: 5e9 } })];
  const one = buildPageData({ rails: RAILS, history: [row("2026-12-09", "usdt-ethereum", 0.03)], supplyHistory, now: NOW });
  assert.deepEqual(one.rule, { joinUsd: 2e9, exitDays: 30 });
  assert.deepEqual(one.hold, { day: "2026-12-09", rails: 1, usd: 60e9, total: 200e9, share: 0.3 });
  const none = buildPageData({ rails: RAILS, history: [row("2026-12-10", "usdt-ethereum", 0.03)], supplyHistory, now: NOW });
  assert.match(none.hold.notMeasured, /could not be read/);
  assert.ok(none.rails.every((r) => r.supply.notMeasured && r.supply.usd === undefined), "supply not read is never 0");
  assert.equal(none.rails.length, 3, "and the list stays as it was");
});

test("a broken supply row stops the publish", () => {
  const bad = supplyRow("2026-12-09", BOTH); bad.coins.USDT.chains.Ethereum = -1;
  assert.throws(() => buildPageData({ rails: RAILS, history: [], supplyHistory: [bad], now: NOW }), /supply row 1/);
});

const TAGS = [{ id: "a", chain: "Ethereum", coin: "USDT", outages: true }, { id: "b", chain: "Solana", coin: "USDT", outages: true }, { id: "c", chain: "Solana", coin: "USDC", outages: true }];
const tagged = (history, chainHistory = []) => Object.fromEntries(buildPageData({ rails: TAGS, history, chainHistory, now: NOW }).rails.map((r) => [r.id, r.best]));
const clean = (chain, n, out = () => []) => daysOf(n, (day, ago) => ({ day, chain, blocks: 7000, blockSeconds: 12, outages: out(day, ago) }));

test("the best rail on a measure gets its tag; one that is not measured is never the best", () => {
  const t = tagged([row("2026-12-09", "a", 0.03), row("2026-12-09", "b", 0.002)]);
  assert.deepEqual(t, { a: [], b: ["cost", "final"], c: ["final"] });
});

test("a tag is shared when some rails tie, also when they only show the same price, and left out when all tie", () => {
  const r = (x) => ["a", "b", "c"].map((id, i) => row("2026-12-09", id, x[i]));
  const cost = (x) => Object.entries(tagged(r(x))).filter(([, b]) => b.includes("cost")).map(([id]) => id);
  assert.deepEqual(cost([0.03, 0.002, 0.002]), ["b", "c"]);
  assert.deepEqual(cost([0.03, 0.000373, 0.000376]), ["b", "c"], "both show $0.0004");
  assert.deepEqual(cost([0.002, 0.002, 0.002]), []);
  assert.deepEqual(cost([0.03, 0.002, 0.003]), ["b"]);
});

test("a rail without a reader never gets a tag, also on a chain whose outages are read", () => {
  const rails = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT", outages: true }, { id: "usdc-solana", chain: "Solana", coin: "USDC", outages: true }];
  const d = buildPageData({ rails, history: [row("2026-12-09", "usdt-ethereum", 0.03), row("2026-12-09", "usdc-solana", 0.002)], supplyHistory: [supplyRow("2026-12-09", { USDT: { Ethereum: 60e9, Solana: 2.1e9 }, USDC: { Solana: 6e9 } })], now: NOW });
  assert.deepEqual(d.rails.map((r) => [r.id, r.best]), [["usdt-ethereum", []], ["usdc-solana", ["cost", "final"]], ["usdt-solana", []]]);
});

test("with all rails at zero outages there is no outage tag; with one outage the others share it", () => {
  const h = ["a", "b", "c"].map((id) => row("2026-12-09", id, 0.03));
  const out = (t) => Object.entries(t).filter(([, b]) => b.includes("outages")).map(([id]) => id);
  assert.deepEqual(out(tagged(h, [...clean("Ethereum", 90), ...clean("Solana", 90)])), []);
  const one = (day, ago) => (ago === 5 ? [{ start: `${day}T10:00:00.000Z`, seconds: 600, inDay: 600 }] : []);
  assert.deepEqual(out(tagged(h, [...clean("Ethereum", 90, one), ...clean("Solana", 90)])), ["b", "c"]);
  // not all 90 days read: the minutes cannot be compared, so no tag
  assert.deepEqual(out(tagged(h, [...clean("Ethereum", 90, one), ...clean("Solana", 3)])), []);
});

// ---- fast capacity (issue #15) ----
const capAt = (rows, now = "2026-12-15T04:00:00Z") => buildPageData({ rails: RAILS, history: [], capacityHistory: rows, now: Date.parse(now) }).cctp.capacity;
const capRow = (day, usdc) => ({ day, usdc, at: `${day}T03:20:00.000Z` });
test("the fast capacity is the latest read with its day; not read that day is Not measured with the last read, never 0", () => {
  assert.deepEqual(capAt([capRow("2026-12-14", 5), capRow("2026-12-15", 6)]), capRow("2026-12-15", 6));
  assert.deepEqual(capAt([capRow("2026-12-14", 5)]), { notMeasured: "Not read on 2026-12-15.", day: "2026-12-15", last: capRow("2026-12-14", 5) });
  assert.deepEqual(capAt([]), { notMeasured: "Not read on 2026-12-15.", day: "2026-12-15" });
});
test("a broken fast capacity row stops the publish", () => {
  assert.throws(() => capAt([{ ...capRow("2026-12-15", 5), usdc: null }]), /capacity row 1/);
});
