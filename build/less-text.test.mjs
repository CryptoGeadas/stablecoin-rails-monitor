// Issue #25: less text on the page. Rails without a reader are one line under the table, cells say
// a thing once, routes show their figures when opened, and the moved text is on the methodology page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { railsTable, rankList, supplyBar, metaLine, payoutPanel, viewSay, cctpSection, cctpSources } from "../site/render.js";
import { buildPageData } from "./publish.mjs";

const NOW = Date.parse("2026-12-10T03:30:00Z");
const RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC" }];
const supplyRow = (day) => ({ day, coins: { USDT: { total: 100e9, chains: { Ethereum: 60e9 } }, USDC: { total: 100e9, chains: { Ethereum: 40e9, Hyperliquid: 5.6e9 } } } });
const history = (days) => Array.from({ length: days }, (_, i) => {
  const day = new Date(Date.parse("2026-12-09") - i * 864e5).toISOString().slice(0, 10);
  return [{ day, rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }, { day, rail: "usdc-ethereum", median: 0.02, high: 0.06, transfers: 300 }];
}).flat();
// the not-measured line sits under the ranking at the top (#34)
const under = (d, v = {}) => rankList(d, { form: { amount: 200, count: 5000, newPct: 0 }, ...v });
const withHyperliquid = (days = 30) => buildPageData({ rails: RAILS, history: history(days), supplyHistory: [supplyRow("2026-12-09")], now: NOW });

test("a rail without a reader is not a row: one line under the ranking names it with its supply, and Why shows the reason", () => {
  const d = withHyperliquid();
  assert.ok(d.rails.some((r) => r.noReader), "the data still lists it");
  const html = railsTable(d);
  assert.doesNotMatch(html, /data-rail="usdc-hyperliquid"/);
  assert.equal((html.match(/<tr data-rail=/g) || []).length, 2);
  assert.match(under(d), /Also over \$2B but not measured: <span class="lg sm" aria-hidden="true"><img src="assets\/logos\/chains\/hyperliquid\.webp" alt="" width="20" height="20"><\/span>Hyperliquid <span class="coin" title="USDC">[^]*?<span class="sr-only">USDC<\/span><\/span> \(\$5\.60B\)\. <button type="button" class="why" data-why aria-expanded="false" aria-controls="unm-why">Why<\/button>/);
  assert.match(under(d), /<ul id="unm-why" hidden><li><b>Hyperliquid <span class="coin" title="USDC">[^]*?<span class="sr-only">USDC<\/span><\/span>:<\/b> Hyperliquid is a trading venue/);
  assert.match(under(d, { why: true }), /aria-expanded="true"[^]*<ul id="unm-why">/);
  assert.doesNotMatch(html, /not measured:/, "not under the table as well");
  // the share of supply on the measured rails is over the supply bar (#26), its own section (#34)
  assert.match(supplyBar(d), /<p class="sb-h">The 2 measured rails hold/);
});

test("the coin filter applies to the line under the ranking too", () => {
  const d = withHyperliquid();
  assert.doesNotMatch(under(d, { coin: "USDT" }), /Hyperliquid/);
  assert.match(under(d, { coin: "USDC" }), /Hyperliquid/);
  assert.match(viewSay(d, { coin: "all" }), /Showing all 2 rails/);
});

test("the payout panel still counts every rail on the list, measured or not", () => {
  // no new wallets, so the two Ethereum rails have a monthly cost and only the rail without a reader is out
  const html = payoutPanel(withHyperliquid(), { amount: 200, count: 5000, newPct: 0 });
  assert.match(html, /1 of 3 rails left out: a cost they need is not measured\./);
  assert.doesNotMatch(html, /the table shows Not measured/);
});

test("a closed row is one line, without a median's days; the opened row always says them (#26)", () => {
  const full = railsTable(withHyperliquid(30));
  assert.doesNotMatch(full.match(/<tr data-rail="usdt-ethereum"[^]*?<\/tr>/)[0], /days</);
  const short = railsTable(withHyperliquid(25), { open: "usdt-ethereum" });
  assert.doesNotMatch(short.match(/<tr data-rail="usdt-ethereum"[^]*?<\/tr>/)[0], /of 30 days|median of/);
  assert.match(short, /1 in 10 pay more than<\/dt><dd>\$0\.090<small class="days">median of 25 days<\/small>/);
  // the opened row always says them, in its cost per transfer card (#34); its chart says the days measured
  assert.match(railsTable(withHyperliquid(30), { open: "usdt-ethereum" }), /1 in 10 pay more than<\/dt><dd>\$0\.090<small class="days">median of 30 days<\/small>/);
  assert.match(short, /25 of 90 days measured\./);
});

test("time until final and outages say their source and window once, in the column header", () => {
  const html = railsTable(withHyperliquid());
  assert.match(html, /Final in<span class="arr"[^>]*>↕<\/span><span class="th-note">from chain rules<\/span>/);
  assert.match(html, /Outages, 90 days<span class="arr"/);
  const row = html.match(/<tr data-rail="usdt-ethereum"[^]*?<\/tr>/)[0];
  assert.doesNotMatch(row, /from chain rules/);
});

test("Tron's closed row says Full price and the share that paid less; the opened row says what full price means", () => {
  const d = buildPageData({ rails: [{ id: "usdt-tron", chain: "Tron", coin: "USDT", burnPrice: true }], history: [{ day: "2026-12-09", rail: "usdt-tron", median: 1.8, high: 2, transfers: 400, stakedShare: 0.9 }], now: NOW });
  const html = railsTable(d, { open: "usdt-tron" });
  const row = html.match(/<tr data-rail="usdt-tron"[^]*?<\/tr>/)[0];
  assert.match(row, /<small class="fp"><b>Full price<\/b> · <span title="90% of Tron transfers paid less with staked or rented energy" aria-hidden="true">90% paid less<\/span>/);
  assert.equal((row.match(/Full price/g) || []).length, 1, "said once in the row (#31)");
  const panel = html.slice(html.indexOf('id="detail-usdt-tron"'));
  assert.doesNotMatch(panel.replace(/ style="[^"]*"/g, ""), /90%/, "the share is not again in the panel (#30)");
  assert.match(panel, /<b>Full price:<\/b> no staked or rented energy\. The cost with it is not measured\./, "the panel says what full price means");
});

// ── CCTP routes ──
const line = (n, secs, fee) => ({ sent: n, times: Array(n).fill(secs), fees: Array(n).fill(fee) });
const ccRow = (day, source, fast, standard) => {
  const routes = Object.fromEntries(["Ethereum", "Arbitrum", "Base", "Solana"].filter((c) => c !== source).map((to) => [to, { fast: to === "Base" ? fast : line(0, 0, 0), standard: to === "Base" ? standard : line(0, 0, 0) }]));
  const timed = fast.times.length + standard.times.length;
  return { day, source, windows: 1, seconds: 86400, burns: { routes: fast.sent + standard.sent, other: 3 }, chosen: timed, notTimed: { notArrived: 0, notReadable: 0 }, routes, delays: { checked: 40, delayed: 4, reasons: { insufficient_fee: 4 } } };
};
const ccData = () => buildPageData({ rails: [], history: [], cctpHistory: [ccRow("2026-12-09", "Ethereum", line(20, 25, 0.0001), line(20, 1128, 0))], now: NOW });

// a route's square in the grid (#26)
const squareOf = (html, i) => html.match(new RegExp(`<button type="button" class="sq [^"]*" data-route="${i}"[^]*?</button>`))[0];

test("a route's square shows its median times with bands; the figures are under the grid when it is open", () => {
  const d = ccData();
  const i = d.cctp.routes.findIndex((r) => r.from === "Ethereum" && r.to === "Base");
  const html = cctpSection(d);
  const sq = squareOf(html, i);
  assert.match(sq, /aria-expanded="false" aria-controls="route-detail"/);
  assert.match(sq, /<b class="sq-t">25 s<\/b><span class="bd good">Good<\/span>/);
  assert.match(sq, /Standard 18 min 48 s <span class="bd weak">Weak<\/span>/);
  assert.doesNotMatch(sq, /90th percentile|Median fee|timed transfer|sent as fast/);
  assert.match(html, /<div class="rd" id="route-detail" hidden><\/div>/);
  const open = cctpSection(d, i);
  const detail = open.slice(open.indexOf('id="route-detail"'));
  assert.match(detail, /<li title="90th percentile">1 in 10 slower than 25 s<\/li><li>Fee 0\.010%<\/li>/);
  assert.match(detail, /<p class="card-s">\d+ read on 1 of the 7 days · /);
});

test("delays show in a square only at 1% or more; the open route's figures always have them", () => {
  const d = ccData();
  const i = d.cctp.routes.findIndex((r) => r.from === "Ethereum" && r.to === "Base");
  const r = d.cctp.routes[i];
  if (r.delayed && !r.delayed.notMeasured && r.delayed.share >= 0.01) assert.match(squareOf(cctpSection(d), i), /<small class="dl">\d+% delayed<\/small>/);
  const low = structuredClone(d); low.cctp.routes[i].delayed = { checked: 400, delayed: 1, share: 0.0025, reasons: [{ text: "fee set too low for a fast transfer", count: 1 }] };
  assert.doesNotMatch(squareOf(cctpSection(low), i), /delayed/);
  assert.match(cctpSection(low, i), /<p class="card-s">Delayed: 1 of the 400 checked \(under 1%\): fee set too low for a fast transfer <a href="\.\/methodology\.html#cctp">How/);
});

test("the fee is in each open route's Fast and Standard cards, not over the grid (#32)", () => {
  const d = ccData();
  const i = d.cctp.routes.findIndex((r) => r.from === "Ethereum" && r.to === "Base");
  const html = cctpSection(d, i);
  assert.doesNotMatch(html.slice(0, html.indexOf('<div class="grid-wrap">')), /fee/i);
  assert.match(html, /<li>Fee 0\.010%<\/li>[^]*<li>No fee<\/li>/);
});

test("the notes on what each chain read are on the methodology page, not under the routes", async () => {
  const d = ccData();
  assert.doesNotMatch(cctpSection(d), /cctp-notes|From Ethereum/);
  assert.match(cctpSources(d), /<ul class="cctp-notes"><li><b>From Ethereum<\/b> \(1 day read, the whole day\)/);
  assert.match(cctpSources({}), /Not measured/);
  const meth = await readFile(new URL("../site/methodology.html", import.meta.url), "utf8");
  const js = await readFile(new URL("../site/methodology.js", import.meta.url), "utf8");
  assert.match(meth, /data-cctp-sources/);
  assert.match(js, /cctpSources\(data\)/);
});

test("the text taken from above the tables is on the methodology page", async () => {
  const index = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  const meth = await readFile(new URL("../site/methodology.html", import.meta.url), "utf8");
  // the window and the unit are in the meta line under the top (#34)
  assert.match(metaLine(withHyperliquid()), /fees are 30-day medians in US dollars/);
  assert.doesNotMatch(index, /data-hold|The time runs from the block/);
  for (const moved of [
    "The cost per transfer is for a plain transfer to a wallet that already holds the coin",
    "every USDT or USDC rail with at least $2 billion of supply, as counted by DefiLlama",
    "A rail leaves after 30 days in a row below $2 billion",
    "The time runs from the block that sent the transfer to the block it arrived in",
    "for all chains together",
  ]) assert.ok(meth.includes(moved), moved);
});

// Issue #29: a rail stays on the list until it is under the line for 30 days, so the line under
// the table cannot say "over $2B" when one of its rails is now under it (Arc at $1.89B).
test("the not-measured line says over $2B only when every rail in it is over $2B now", () => {
  const d = withHyperliquid();
  const hl = d.rails.find((r) => r.noReader);
  assert.match(under(d), /Also over \$2B but not measured: /);
  hl.supply = { ...hl.supply, usd: 1.89e9 };
  const line = under(d);
  assert.match(line, /Also on the list but not measured: <span class="lg sm"[^]*?<\/span>Hyperliquid <span class="coin" title="USDC">[^]*?<span class="sr-only">USDC<\/span><\/span> \(\$1\.89B\)\./);
  assert.doesNotMatch(line, /over \$2B/);
  hl.supply = { notMeasured: "not read" };
  assert.match(under(d), /Also on the list but not measured: [^]*?Hyperliquid <span class="coin" title="USDC">[^]*?<span class="sr-only">USDC<\/span><\/span> \(supply Not measured\)/, "a supply not read is not known to be over $2B");
});
