// The page's rendering rules (site/render.js), checked without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { railsTable, dataDate, bandChip, usd, panelStats, viewSay, SORTS, railNotes } from "../site/render.js";
import { buildPageData } from "./publish.mjs";

const RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC" }];
const NOW = Date.parse("2026-12-10T04:00:00Z");
const data = (history) => buildPageData({ rails: RAILS, history, now: NOW });
// the table row of one rail (its main row, not the detail row under it)
const railRow = (html, id) => html.match(new RegExp(`<tr data-rail="${id}"[\\s\\S]*?</tr>`))[0];

test("a band has a text label as well as a colour", () => {
  assert.equal(bandChip("good", "Good"), '<span class="bd good">Good</span>');
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  assert.match(html, /\$0\.030<\/b><span class="bd middle">Middle<\/span>/);
});

test("a missing value shows Not measured with a reason, never zero or blank", () => {
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  const usdc = railRow(html, "usdc-ethereum");
  assert.equal((usdc.match(/<b>Not measured<\/b><small>[^<]{10,}<\/small>/g) || []).length, 4, "cost, high fee, new-wallet cost and transfers");
  assert.doesNotMatch(usdc, /\$0(\.0+)?</);
  assert.doesNotMatch(usdc, /<td[^>]*>\s*<\/td>/, "no empty cell");
  const stats = panelStats(data([]));
  for (const [v] of stats) assert.notEqual(v, "0");
});

test("the rails are a real table with column headers and one row header per rail", () => {
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  assert.match(html, /^<table/);
  assert.equal((html.match(/<th scope="col"/g) || []).length, 5);
  assert.equal((html.match(/<th scope="row"/g) || []).length, 2);
  assert.equal((html.match(/<tr data-rail=/g) || []).length, 2);
});

test("there is no overall score", () => {
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  assert.doesNotMatch(html, /score|overall|rank/i);
});

test("the data date is late (amber) 36 hours after the end of its day", () => {
  const d = { dataDay: "2026-12-09" };
  assert.deepEqual(dataDate(d, Date.parse("2026-12-10T03:30:00Z")), { text: "Data for 9 Dec 2026", late: false });
  assert.equal(dataDate(d, Date.parse("2026-12-11T12:00:00Z")).late, false);
  assert.equal(dataDate(d, Date.parse("2026-12-11T12:00:01Z")).late, true);
});

test("fees keep enough digits to tell small fees apart", () => {
  assert.equal(usd(1.8234), "$1.82");
  assert.equal(usd(0.0161), "$0.016");
  assert.equal(usd(0.00123), "$0.0012");
});

test("a price near a band line never shows on the other side of the line", () => {
  for (const [x, band] of [[1.004, "Weak"], [0.00999, "Good"], [1, "Middle"], [0.01, "Middle"]]) {
    const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: x, high: x * 2, transfers: 400 }]));
    const shown = Number(html.match(/<b>\$([\d.]+)<\/b><span class="bd \w+">(\w+)/)[1]);
    const label = html.match(/<span class="bd \w+">(\w+)/)[1];
    assert.equal(label, band);
    if (band === "Weak") assert.ok(shown > 1, `${shown}`);
    if (band === "Good") assert.ok(shown < 0.01, `${shown}`);
  }
});

test("with no data yet the date says so and is not marked late", () => {
  assert.deepEqual(dataDate({ dataDay: null }, NOW), { text: "No data yet", late: false });
  assert.deepEqual(dataDate({ dataDay: "not a day" }, NOW), { text: "No data yet", late: false });
});

test("days with too few transfers show Not measured with that reason, and the count", () => {
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: null, high: null, transfers: 4 }]));
  const usdt = railRow(html, "usdt-ethereum");
  assert.equal((usdt.match(/<b>Not measured<\/b><small>Too few plain transfers/g) || []).length, 2);
  assert.match(usdt, />4<\/td>/);
});

test("a rail not read on the last day has no count, and the panel says how many rails the total covers", () => {
  const d = data([{ day: "2026-12-08", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }, { day: "2026-12-09", rail: "usdc-ethereum", median: 0.02, high: 0.05, transfers: 300 }]);
  assert.match(railsTable(d), /Not read on 9 Dec 2026/);
  assert.deepEqual(panelStats(d)[2], ["300", "transfers measured on the last day, 1 of 2 rails"]);
});

const ROOT = new URL("../", import.meta.url);
async function filesUnder(dir, keep) {
  const { readdir } = await import("node:fs/promises");
  const out = [];
  for (const e of await readdir(new URL(dir, ROOT), { withFileTypes: true, recursive: true })) {
    const path = join(e.parentPath ?? e.path, e.name);
    if (e.isFile() && keep(e.name)) out.push(path);
  }
  return out;
}

test("every page has noindex and its copy has no > < ~ symbols", async () => {
  const pages = await filesUnder("site/", (n) => n.endsWith(".html"));
  assert.ok(pages.length >= 1);
  for (const p of pages) {
    const html = await readFile(p, "utf8");
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/, p);
    const text = html.replace(/<!--[\s\S]*?-->|<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ");
    assert.doesNotMatch(text, /[<>~]/, p);
    assert.doesNotMatch(html, /friction|moat/i, p);
  }
});

test("no API key, token or secret is used anywhere in the build, the page or the workflows", async () => {
  const code = [...await filesUnder("build/", (n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs")), ...await filesUnder("site/", (n) => /\.(js|html)$/.test(n)), join(fileURLToPath(ROOT), ".github", "workflows", "daily.yml"), join(fileURLToPath(ROOT), ".github", "workflows", "deploy-pages.yml")];
  assert.ok(code.length >= 12, `only ${code.length} files checked`);
  // the one exception: the alert issue (issue #13) uses the GITHUB_TOKEN every Action already has
  const builtIn = (p, text) => {
    if (p.endsWith("alert.mjs")) { assert.match(text, /GITHUB_TOKEN: token/); return text.replace(/authorization: `Bearer \$\{token\}`/, ""); }
    if (p.endsWith("daily.yml")) return text.replace(/\$\{\{ secrets\.GITHUB_TOKEN \}\}/g, "");
    return text;
  };
  for (const p of code) assert.doesNotMatch(builtIn(p, await readFile(p, "utf8")), /api[_-]?key|authorization|bearer|secrets\./i, p);
});

test("the daily job is scheduled at 03:17 UTC and can be started by hand", async () => {
  const yml = await readFile(new URL(".github/workflows/daily.yml", ROOT), "utf8");
  assert.match(yml, /cron: "17 3 \* \* \*"/);
  assert.match(yml, /workflow_dispatch:/);
  const deploy = await readFile(new URL(".github/workflows/deploy-pages.yml", ROOT), "utf8");
  assert.match(deploy, /workflows: \["daily-rails"\]/, "the deploy runs after the daily job");
  assert.match(yml, /^name: daily-rails$/m);
});

// ---- sorting, coin filter and row detail (issue #5) ----
const FIVE = [
  { id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC" },
  { id: "usdt-bnb", chain: "BNB Chain", coin: "USDT" }, { id: "usdc-arbitrum", chain: "Arbitrum", coin: "USDC" }, { id: "usdc-base", chain: "Base", coin: "USDC" },
];
const five = buildPageData({ rails: FIVE, now: NOW, history: [
  { day: "2026-12-09", rail: "usdt-ethereum", median: 0.022, high: 0.18, transfers: 21000 },
  { day: "2026-12-09", rail: "usdc-ethereum", median: 0.032, high: 0.24, transfers: 7800 },
  { day: "2026-12-09", rail: "usdt-bnb", median: 0.00078, high: 0.0017, transfers: 138000 },
  { day: "2026-12-09", rail: "usdc-arbitrum", median: 0.0013, high: 0.002, transfers: 2100 },
  // Base not measured: too few transfers
  { day: "2026-12-09", rail: "usdc-base", median: null, high: null, transfers: 5 },
] });
const order = (html) => [...html.matchAll(/<tr data-rail="([^"]+)"/g)].map((m) => m[1]);

test("every measure column sorts both ways, and a rail that is not measured stays last", () => {
  assert.deepEqual(Object.keys(SORTS), ["cost", "high", "newWallet", "transfers"]);
  assert.deepEqual(order(railsTable(five, { sort: "cost", dir: 1 })), ["usdt-bnb", "usdc-arbitrum", "usdt-ethereum", "usdc-ethereum", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "cost", dir: -1 })), ["usdc-ethereum", "usdt-ethereum", "usdc-arbitrum", "usdt-bnb", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "high", dir: 1 })), ["usdt-bnb", "usdc-arbitrum", "usdt-ethereum", "usdc-ethereum", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "high", dir: -1 })), ["usdc-ethereum", "usdt-ethereum", "usdc-arbitrum", "usdt-bnb", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "transfers", dir: -1 })), ["usdt-bnb", "usdt-ethereum", "usdc-ethereum", "usdc-arbitrum", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "transfers", dir: 1 })), ["usdc-base", "usdc-arbitrum", "usdc-ethereum", "usdt-ethereum", "usdt-bnb"], "a count of 5 is a number, so it sorts");
});

test("the table starts sorted by cost per transfer, lowest first", () => {
  assert.deepEqual(order(railsTable(five)), order(railsTable(five, { sort: "cost", dir: 1 })));
});

test("each measure header is a button, and only the sorted column carries aria-sort", () => {
  const html = railsTable(five, { sort: "high", dir: -1 });
  for (const k of ["cost", "high", "transfers"]) assert.match(html, new RegExp(`<button type="button" class="th-sort[^"]*" data-sort="${k}"`), k);
  assert.equal((html.match(/aria-sort=/g) || []).length, 1);
  assert.match(html, /<th scope="col"[^>]* aria-sort="descending"><button[^>]*data-sort="high"/);
  assert.match(railsTable(five, { sort: "cost", dir: 1 }), /<th scope="col"[^>]* aria-sort="ascending"><button[^>]*data-sort="cost"/);
});

test("the sorted column and the filter are said in words for screen readers", () => {
  assert.equal(viewSay(five, { sort: "cost", dir: 1, coin: "all" }), "Sorted by cost per transfer, lowest first. Showing all 5 rails.");
  assert.equal(viewSay(five, { sort: "transfers", dir: -1, coin: "USDC" }), "Sorted by transfers measured, highest first. Showing the 3 USDC rails.");
  assert.equal(viewSay(five, { sort: "high", dir: 1, coin: "USDT" }), "Sorted by high fee, lowest first. Showing the 2 USDT rails.");
});

test("the coin filter shows all rails, only USDT or only USDC", () => {
  assert.deepEqual(order(railsTable(five, { coin: "all" })).sort(), FIVE.map((r) => r.id).sort());
  assert.deepEqual(order(railsTable(five, { coin: "USDT" })).sort(), ["usdt-bnb", "usdt-ethereum"]);
  assert.deepEqual(order(railsTable(five, { coin: "USDC" })).sort(), ["usdc-arbitrum", "usdc-base", "usdc-ethereum"]);
});

test("a row opens to show the high fee, the latest daily value and the number of transfers measured", () => {
  const closed = railsTable(five);
  assert.match(closed, /<button type="button" class="rail-open" data-open="usdt-bnb" aria-expanded="false" aria-controls="detail-usdt-bnb"/);
  assert.match(closed, /<tr class="detail" id="detail-usdt-bnb" hidden>/);
  const open = railsTable(five, { open: "usdt-bnb" });
  assert.match(open, /data-open="usdt-bnb" aria-expanded="true"/);
  const d = open.match(/<tr class="detail" id="detail-usdt-bnb">[\s\S]*?<\/tr>/)[0];
  assert.match(d, /High fee[^<]*<\/dt><dd>\$0\.0017<\/dd>/);
  assert.match(d, /Median on 9 Dec 2026<\/dt><dd>\$0\.0008<\/dd>/);
  assert.match(d, /Transfers measured on 9 Dec 2026<\/dt><dd>138,000<\/dd>/);
  // only one row is open at a time
  assert.equal((open.match(/aria-expanded="true"/g) || []).length, 1);
});

test("in the detail, missing values say Not measured with a reason", () => {
  const d = railsTable(five, { open: "usdc-base" }).match(/<tr class="detail" id="detail-usdc-base">[\s\S]*?<\/tr>/)[0];
  assert.equal((d.match(/<b>Not measured<\/b><small>[^<]{10,}<\/small>/g) || []).length, 3, "high fee, new-wallet cost and latest value");
  assert.match(d, /Transfers measured on 9 Dec 2026<\/dt><dd>5<\/dd>/);
  assert.doesNotMatch(d, /\$0(\.0+)?</);
});

test("at phone width only rail and cost stay in the row: the other columns carry the phone-hide class", () => {
  const html = railsTable(five);
  const head = html.match(/<thead>[\s\S]*?<\/thead>/)[0];
  assert.match(head, /<th scope="col" class="hs[^"]*"[^>]*><button[^>]*data-sort="high"/);
  assert.match(head, /<th scope="col" class="hs[^"]*"[^>]*><button[^>]*data-sort="transfers"/);
  assert.match(head, /<th scope="col" class="hs[^"]*"[^>]*><button[^>]*data-sort="newWallet"/);
  assert.doesNotMatch(head, /class="hs[^"]*"[^>]*><button[^>]*data-sort="cost"/);
  const row = railRow(html, "usdt-bnb");
  assert.equal((row.match(/<td class="[^"]*\bhs\b/g) || []).length, 3);
});

test("sorting by transfers keeps a rail not read on the last day last, both ways", () => {
  const d = buildPageData({ rails: FIVE, now: NOW, history: [
    { day: "2026-12-08", rail: "usdt-bnb", median: 0.0008, high: 0.0017, transfers: 138000 },
    { day: "2026-12-09", rail: "usdt-ethereum", median: 0.022, high: 0.18, transfers: 21000 },
    { day: "2026-12-09", rail: "usdc-base", median: 0.0004, high: 0.001, transfers: 12000 },
  ] });
  assert.equal(order(railsTable(d, { sort: "transfers", dir: 1 })).indexOf("usdt-bnb") > 1, true);
  for (const dir of [1, -1]) {
    const o = order(railsTable(d, { sort: "transfers", dir }));
    assert.deepEqual(o.slice(0, 2), dir === 1 ? ["usdc-base", "usdt-ethereum"] : ["usdt-ethereum", "usdc-base"]);
  }
});

test("a row hidden by the coin filter is not open, and one rail is said in the singular", () => {
  const html = railsTable(five, { coin: "USDT", open: "usdc-base" });
  assert.doesNotMatch(html, /aria-expanded="true"/);
  const one = buildPageData({ rails: FIVE.slice(0, 2), now: NOW, history: [] });
  assert.equal(viewSay(one, { coin: "USDT" }), "Sorted by cost per transfer, lowest first. Showing the 1 USDT rail.");
});

test("a coin with no rail shows a message, never an empty table", () => {
  const usdtOnly = buildPageData({ rails: FIVE.filter((r) => r.coin === "USDT"), now: NOW, history: [] });
  assert.match(railsTable(usdtOnly, { coin: "USDC" }), /No USDC rail is in the data\./);
});

test("a data file without the latest value says so in the detail, not a zero", () => {
  const old = structuredClone(five);
  delete old.rails[0].latest;
  const d = railsTable(old, { open: old.rails[0].id }).match(/<tr class="detail" id="detail-[^"]+">[\s\S]*?<\/tr>/)[0];
  assert.match(d, /Not measured<\/b><small>Not in this data file\./);
});

test("Solana rails show cost, band, high fee and the cost to a new wallet; unproven chains say why not", () => {
  const rails = [...RAILS, { id: "usdc-solana", chain: "Solana", coin: "USDC", measuresNewWallet: true }];
  const d = buildPageData({ rails, history: [{ day: "2026-12-09", rail: "usdc-solana", median: 0.00048, high: 0.0065, transfers: 3700, newWallet: 0.124, newTransfers: 560 }, { day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }], now: NOW });
  const html = railsTable(d);
  const sol = railRow(html, "usdc-solana");
  assert.match(sol, /\$0\.0005<\/b><span class="bd good">Good<\/span>/);
  assert.match(sol, /<b>\$0\.0065<\/b>/);
  assert.match(sol, /<b>\$0\.124<\/b><small class="days">median of 1 day<\/small>/);
  assert.match(html, /Cost to a new wallet/);
  const eth = railRow(html, "usdt-ethereum");
  assert.match(eth, /<b>Not measured<\/b><small>The method for new wallets on this chain is not proven yet\.<\/small>/);
});

test("the cost to a new wallet sorts both ways, with rails where it is not measured last", () => {
  const rails = [...FIVE, { id: "usdc-solana", chain: "Solana", coin: "USDC", measuresNewWallet: true }, { id: "usdt-solana", chain: "Solana", coin: "USDT", measuresNewWallet: true }];
  const d = buildPageData({ rails, now: NOW, history: [
    { day: "2026-12-09", rail: "usdc-solana", median: 0.0005, high: 0.006, transfers: 3000, newWallet: 0.12, newTransfers: 400 },
    { day: "2026-12-09", rail: "usdt-solana", median: 0.0006, high: 0.005, transfers: 1500, newWallet: 0.15, newTransfers: 200 },
  ] });
  assert.deepEqual(order(railsTable(d, { sort: "newWallet", dir: 1 })).slice(0, 2), ["usdc-solana", "usdt-solana"]);
  assert.deepEqual(order(railsTable(d, { sort: "newWallet", dir: -1 })).slice(0, 2), ["usdt-solana", "usdc-solana"]);
  assert.match(viewSay(d, { sort: "newWallet" }), /Sorted by cost to a new wallet/);
});

// ---- Tron: full price (issue #6) ----
const TRON_RAILS = [...RAILS, { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, burnPrice: true }];
const tronData = (stakedShare, median = 1.83) => buildPageData({ rails: TRON_RAILS, history: [{ day: "2026-12-09", rail: "usdt-tron", median, high: median, transfers: median === null ? 4 : 900, newWallet: 3.61, newTransfers: 200, stakedShare }], now: NOW });
const tronCost = (html) => railRow(html, "usdt-tron").split("<td")[1];
const tronDetail = (html) => html.match(/<tr class="detail" id="detail-usdt-tron"[\s\S]*?<\/tr>/)[0];

test("the Tron cost shows Full price and the staked or rented share next to it, in the closed row", () => {
  const cost = tronCost(railsTable(tronData(0.912)));
  assert.match(cost, /\$1\.83<\/b><span class="bd weak">Weak<\/span>/);
  assert.match(cost, /Full price/);
  assert.match(cost, /91% used staked or rented energy/);
  assert.doesNotMatch(railRow(railsTable(tronData(0.9)), "usdt-ethereum"), /Full price/, "only burn-price rails get the note");
});

test("a share of 0 shows 0%; a share not measured shows Not measured, never 0%", () => {
  assert.match(tronCost(railsTable(tronData(0))), /0% used staked or rented energy/);
  const d = tronData(0.9);
  d.rails.find((r) => r.id === "usdt-tron").fullPrice = { notMeasured: "The share was not measured on the days read." };
  const cost = tronCost(railsTable(d));
  assert.match(cost, /Full price/);
  assert.match(cost, /Not measured/);
  assert.doesNotMatch(cost, /\b0%/);
});

test("the Tron detail, closed at first, says the cost with staked or rented energy is not measured", () => {
  const html = railsTable(tronData(0.91));
  const detail = tronDetail(html);
  assert.match(detail, /hidden/);
  assert.match(detail, /The cost with staked or rented energy is not measured/);
  assert.match(detail, /91% of transfers used staked or rented energy/);
  assert.equal((html.match(/class="notes"/g) || []).length, 1, "other rails have no notes");
  assert.doesNotMatch(tronDetail(railsTable(tronData(0.91), { open: "usdt-tron" })), /hidden/);
  assert.deepEqual(railNotes(tronData(0.91).rails[0]), []);
});

test("a Tron cost that is Not measured shows no Full price label next to it; the detail still explains", () => {
  const html = railsTable(tronData(0.9, null));
  assert.doesNotMatch(tronCost(html), /Full price/);
  assert.match(tronDetail(html), /cost with staked or rented energy is not measured/);
});

test("a not-measured reason in the Tron note is escaped", () => {
  const d = tronData(0.9);
  d.rails.find((r) => r.id === "usdt-tron").fullPrice = { notMeasured: "a <b> reason" };
  assert.match(tronCost(railsTable(d)), /a &lt;b&gt; reason/);
});

test("a share near 0 or 100 never shows as 0% or 100%, and the detail gives the days behind the share", () => {
  assert.match(tronCost(railsTable(tronData(0.004))), /under 1% used staked or rented energy/);
  assert.match(tronCost(railsTable(tronData(0.996))), /over 99% used staked or rented energy/);
  assert.match(tronDetail(railsTable(tronData(0.91))), /\(median of 1 day\)/);
});

// ---- old data after a failed update (issue #13) ----
test("a rail whose last update failed shows Data from [date] in its row, never zero; up-to-date rails do not", () => {
  const d = data([
    { day: "2026-12-08", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 },
    { day: "2026-12-08", rail: "usdc-ethereum", median: 0.02, high: 0.05, transfers: 300 },
    { day: "2026-12-09", rail: "usdc-ethereum", median: 0.02, high: 0.05, transfers: 300 },
  ]);
  const html = railsTable(d);
  const old = railRow(html, "usdt-ethereum");
  assert.match(old, /Data from 8 Dec 2026/);
  assert.match(old, /\$0\.030</, "it keeps its last good figure");
  assert.doesNotMatch(old, /\$0(\.0+)?</);
  assert.doesNotMatch(railRow(html, "usdc-ethereum"), /Data from/);
  // the note sits in the cost cell, which stays at phone width
  assert.match(old.match(/<td>[\s\S]*?<\/td>/)[0], /Data from 8 Dec 2026/);
  // a rail whose old days give no figure still says how old its data is
  const nm = railsTable(data([
    { day: "2026-12-08", rail: "usdt-ethereum", median: null, high: null, transfers: 3 },
    { day: "2026-12-09", rail: "usdc-ethereum", median: 0.02, high: 0.05, transfers: 300 },
  ]));
  assert.match(railRow(nm, "usdt-ethereum"), /Not measured[\s\S]*Data from 8 Dec 2026/);
});

test("the daily job has a second slot at 11:17 UTC, never two runs at once, and opens the alert issue with the built-in token only", async () => {
  const yml = await readFile(new URL(".github/workflows/daily.yml", ROOT), "utf8");
  assert.match(yml, /cron: "17 11 \* \* \*"/);
  assert.match(yml, /concurrency:\s*\n\s*group: daily\s*\n\s*cancel-in-progress: false/);
  assert.match(yml, /permissions:\s*\n\s*contents: write\s*\n\s*issues: write\s*\n/);
  assert.match(yml, /node build\/alert\.mjs/);
  assert.match(yml, /ref: main/, "a queued run starts from the latest main, with what earlier runs committed");
  assert.doesNotMatch(yml, /pull --rebase/, "the data commit never text-merges the history");
});

test("the data commit and the alert still run when a chain failed, and the alert hears how each step ended", async () => {
  const yml = await readFile(new URL(".github/workflows/daily.yml", ROOT), "utf8");
  const step = (name) => yml.slice(yml.indexOf(`- name: ${name}`)).split(/\n\s*- (?:name|uses):/)[0];
  assert.match(step("Commit data if changed"), /if: always\(\) && steps\.tests\.outcome == 'success'/);
  assert.match(step("Commit data if changed"), /node build\/check-data\.mjs/);
  const alert = step('Report problems to the "Daily update problems" issue');
  assert.match(alert, /if: always\(\)/);
  for (const s of ["tests", "daily", "commit"]) assert.match(alert, new RegExp(`${s.toUpperCase()}_OUTCOME: \\$\\{\\{ steps\\.${s}\\.outcome \\}\\}`));
  assert.match(step("Read the day and build the page data"), /timeout-minutes: 44/);
});
