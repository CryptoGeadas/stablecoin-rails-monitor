// The page's rendering rules (site/render.js), checked without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { railsTable, dataDate, bandChip, usd, panelStats, viewSay, SORTS, DEFAULT_VIEW, payoutPanel, money, shareText } from "../site/render.js";
import { buildPageData } from "./publish.mjs";

const RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC" }];
const NOW = Date.parse("2026-12-10T04:00:00Z");
const data = (history) => buildPageData({ rails: RAILS, history, now: NOW });
// the table row of one rail (its main row, not the detail row under it)
const railRow = (html, id) => html.match(new RegExp(`<tr data-rail="${id}"[\\s\\S]*?</tr>`))[0];

test("a band has a text label as well as a colour", () => {
  assert.equal(bandChip("good", "Good"), '<span class="bd good">Good</span>');
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  assert.match(html, /\$0\.030<\/b><button type="button" class="bd middle" data-band="\w+"[^>]*>Middle<\/button>/);
});

test("a missing value shows Not measured with a reason, never zero or blank", () => {
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  const usdc = railRow(html, "usdc-ethereum");
  assert.equal((usdc.match(/<b>Not measured<\/b><small>[^<]{10,}<\/small>/g) || []).length, 8, "monthly cost, cost, trend, high fee, new-wallet cost, outages (not read on this chain), supply and transfers");
  assert.doesNotMatch(usdc, /\$0(\.0+)?</);
  assert.doesNotMatch(usdc, /<td[^>]*>\s*<\/td>/, "no empty cell");
  const stats = panelStats(data([]));
  for (const [v] of stats) assert.notEqual(v, "0");
});

test("the rails are a real table with column headers and one row header per rail", () => {
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  assert.match(html, /^<div class="sb">[^]*<\/div><table class="rails">/, "the supply bar, then the table");
  assert.equal((html.match(/<th scope="col"/g) || []).length, 10);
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
    const shown = Number(html.match(/<b>\$([\d.]+)<\/b><button type="button" class="bd \w+"[^>]*>(\w+)/)[1]);
    const label = html.match(/<button type="button" class="bd \w+"[^>]*>(\w+)/)[1];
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
  assert.match(deploy, /workflows: \["daily-rails", "backfill"\]/, "the deploy runs after the daily job and after a backfill part");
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
  assert.deepEqual(Object.keys(SORTS), ["monthly", "cost", "high", "newWallet", "transfers", "final", "outages", "supply"]);
  assert.deepEqual(order(railsTable(five, { sort: "cost", dir: 1 })), ["usdt-bnb", "usdc-arbitrum", "usdt-ethereum", "usdc-ethereum", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "cost", dir: -1 })), ["usdc-ethereum", "usdt-ethereum", "usdc-arbitrum", "usdt-bnb", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "high", dir: 1 })), ["usdt-bnb", "usdc-arbitrum", "usdt-ethereum", "usdc-ethereum", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "high", dir: -1 })), ["usdc-ethereum", "usdt-ethereum", "usdc-arbitrum", "usdt-bnb", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "transfers", dir: -1 })), ["usdt-bnb", "usdt-ethereum", "usdc-ethereum", "usdc-arbitrum", "usdc-base"]);
  assert.deepEqual(order(railsTable(five, { sort: "transfers", dir: 1 })), ["usdc-base", "usdc-arbitrum", "usdc-ethereum", "usdt-ethereum", "usdt-bnb"], "a count of 5 is a number, so it sorts");
});

test("the table starts sorted by your monthly cost for the example payouts, lowest first", () => {
  const rails = [...RAILS, { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, newWalletEst: true, burnPrice: true }, { id: "usdc-solana", chain: "Solana", coin: "USDC", measuresNewWallet: true }, { id: "usdc-base", chain: "Base", coin: "USDC", measuresNewWallet: true }];
  const d = buildPageData({ rails, now: NOW, history: [
    { day: "2026-12-09", rail: "usdt-tron", median: 1.8, high: 1.8, transfers: 900, newWallet: 3.6, newTransfers: 200, stakedShare: 0.9 },
    // Solana: the cheapest transfer, but a dear new wallet
    { day: "2026-12-09", rail: "usdc-solana", median: 0.0004, high: 0.006, transfers: 3000, newWallet: 0.12, newTransfers: 400 },
    { day: "2026-12-09", rail: "usdc-base", median: 0.0006, high: 0.001, transfers: 3000, newWallet: 0.002, newTransfers: 300 },
    { day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 },
  ] });
  assert.equal(DEFAULT_VIEW.sort, "monthly");
  assert.deepEqual(DEFAULT_VIEW.form, { amount: 200, count: 5000, newPct: 20 });
  // 20% new wallets: Base, then Solana, then Tron; Ethereum has no new-wallet cost so it is last
  assert.deepEqual(order(railsTable(d)), ["usdc-base", "usdc-solana", "usdt-tron", "usdt-ethereum", "usdc-ethereum"]);
  assert.deepEqual(order(railsTable(d, { sort: "monthly", dir: -1 })).slice(0, 3), ["usdt-tron", "usdc-solana", "usdc-base"]);
  // at 0% new wallets Solana is the lowest and Ethereum USDT has a monthly cost
  assert.deepEqual(order(railsTable(d, { form: { amount: 200, count: 5000, newPct: 0 } })), ["usdc-solana", "usdc-base", "usdt-ethereum", "usdt-tron", "usdc-ethereum"]);
  assert.equal(viewSay(d), "Sorted by your monthly cost, lowest first. Showing all 5 rails.");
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

test("a row opens; at phone width its panel shows the high fee and the number of transfers measured (#30)", () => {
  const closed = railsTable(five);
  assert.match(closed, /<button type="button" class="rail-open" data-open="usdt-bnb" aria-expanded="false" aria-controls="detail-usdt-bnb"/);
  assert.match(closed, /<tr class="detail" id="detail-usdt-bnb" hidden>/);
  const open = railsTable(five, { open: "usdt-bnb" });
  assert.match(open, /data-open="usdt-bnb" aria-expanded="true"/);
  const d = open.match(/<tr class="detail" id="detail-usdt-bnb">[\s\S]*?<\/tr>/)[0];
  const pho = d.match(/<dl class="pho">[^]*?<\/dl>/)[0];
  assert.match(pho, /High fee[^<]*<\/dt><dd>\$0\.0017<small class="days">median of 1 day<\/small><\/dd>/);
  assert.match(pho, /Transfers measured on 9 Dec 2026<\/dt><dd>138,000<\/dd>/);
  assert.doesNotMatch(d, /Median on/, "the one-day median is gone (#30)");
  // only one row is open at a time
  assert.equal((open.match(/aria-expanded="true"/g) || []).length, 1);
});

test("in the detail, missing values say Not measured with a reason", () => {
  const d = railsTable(five, { open: "usdc-base" }).match(/<tr class="detail" id="detail-usdc-base">[\s\S]*?<\/tr>/)[0];
  assert.equal((d.match(/<b>Not measured<\/b><small>[^<]{10,}<\/small>/g) || []).length, 7, "monthly cost; high fee, new-wallet cost and supply at phone width; how soon it shows up, the daily cost chart and outages (#30)");
  assert.equal((d.match(/Outages on this chain are not read yet/g) || []).length, 1, "said once, also on a phone");
  assert.match(d, /Transfers measured on 9 Dec 2026<\/dt><dd>5<\/dd>/);
  assert.doesNotMatch(d, /\$0(\.0+)?</);
});

test("at phone width only rail, monthly cost and time until final stay in the row: the other columns carry the phone-hide class", () => {
  const html = railsTable(five);
  const head = html.match(/<thead>[\s\S]*?<\/thead>/)[0];
  assert.match(head, /<th scope="col" class="hs[^"]*"[^>]*><button[^>]*data-sort="high"/);
  assert.match(head, /<th scope="col" class="hs[^"]*"[^>]*><button[^>]*data-sort="transfers"/);
  assert.match(head, /<th scope="col" class="hs[^"]*"[^>]*><button[^>]*data-sort="newWallet"/);
  assert.match(head, /<th scope="col" class="hs[^"]*"[^>]*><button[^>]*data-sort="outages"/);
  assert.match(head, /<th scope="col" class="hs[^"]*"[^>]*><button[^>]*data-sort="cost"/);
  assert.doesNotMatch(head, /class="hs[^"]*"[^>]*><button[^>]*data-sort="monthly"/);
  assert.doesNotMatch(head, /class="hs[^"]*"[^>]*><button[^>]*data-sort="final"/, "time until final stays on a phone");
  const row = railRow(html, "usdt-bnb");
  assert.equal((row.match(/<td class="[^"]*\bhs\b/g) || []).length, 7);
  // the cost per transfer and its band show under the monthly cost, at phone width only
  assert.match(row.match(/<td class="mo">[\s\S]*?<\/td>/)[0], /<span class="ph ce"><small>\$0\.0008 per transfer<\/small><button type="button" class="bd good" data-band="\w+"[^>]*>Good<\/button><span class="tag">Lowest<\/span><\/span>/);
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
  assert.equal(viewSay(one, { coin: "USDT" }), "Sorted by your monthly cost, lowest first. Showing the 1 USDT rail.");
});

test("a coin with no rail shows a message, never an empty table", () => {
  const usdtOnly = buildPageData({ rails: FIVE.filter((r) => r.coin === "USDT"), now: NOW, history: [] });
  assert.match(railsTable(usdtOnly, { coin: "USDC" }), /No USDC rail is in the data\./);
});

test("a data file without the latest value says so in the detail, not a zero", () => {
  const old = structuredClone(five);
  delete old.rails[0].latest;
  delete old.rails[0].newWallet;
  const d = railsTable(old, { open: old.rails[0].id }).match(/<tr class="detail" id="detail-[^"]+">[\s\S]*?<\/tr>/)[0];
  assert.match(d, /Cost to a new wallet<\/dt><dd><span class="nm-cell"><b>Not measured<\/b><small>Not in this data file\./);
});

test("Solana rails show cost, band, high fee and the cost to a new wallet; unproven chains say why not", () => {
  const rails = [...RAILS, { id: "usdc-solana", chain: "Solana", coin: "USDC", measuresNewWallet: true }];
  const d = buildPageData({ rails, history: [{ day: "2026-12-09", rail: "usdc-solana", median: 0.00048, high: 0.0065, transfers: 3700, newWallet: 0.124, newTransfers: 560 }, { day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }], now: NOW });
  const html = railsTable(d);
  const sol = railRow(html, "usdc-solana");
  assert.match(sol, /\$0\.0005<\/b><button type="button" class="bd good" data-band="\w+"[^>]*>Good<\/button>/);
  assert.match(sol, /<b>\$0\.0065<\/b>/);
  assert.match(sol, /<b>\$0\.124<\/b><\/td>/, "one line: the day count is in the opened row");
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
// the monthly cost cell, where Full price sits; the cost per transfer is the cell after it
const tronCost = (html) => railRow(html, "usdt-tron").split("<td")[1];
const tronPer = (html) => railRow(html, "usdt-tron").split("<td")[2];
const tronDetail = (html) => html.match(/<tr class="detail" id="detail-usdt-tron"[\s\S]*?<\/tr>/)[0];

test("the Tron row shows Full price and the share that paid less directly under its monthly cost; its cost has no band (#30)", () => {
  const cost = tronCost(railsTable(tronData(0.912)));
  assert.match(tronPer(railsTable(tronData(0.912))), /\$1\.83<\/b><\/span><\/td>/, "Full price once in the row, under the monthly cost (#31)");
  assert.match(cost, /^ class="mo"><span class="ce"><b>\$[\d,.]+<\/b>[^]*?<\/span><small class="fp"><b>Full price<\/b> · <span title="91% of Tron transfers paid less with staked or rented energy" aria-hidden="true">91% paid less<\/span><span class="sr-only">: 91% of Tron transfers paid less with staked or rented energy<\/span><\/small>/, "directly under the monthly cost");
  assert.doesNotMatch(tronDetail(railsTable(tronData(0.912))), /used staked or rented energy and paid less/, "not again in the panel (#30)");
  assert.doesNotMatch(railRow(railsTable(tronData(0.9)), "usdt-ethereum"), /Full price/, "only burn-price rails get the note");
});

test("a share of 0 shows 0%; a share not measured shows Not measured, never 0%", () => {
  assert.match(tronCost(railsTable(tronData(0))), />0% paid less</);
  const d = tronData(0.9);
  d.rails.find((r) => r.id === "usdt-tron").fullPrice = { notMeasured: "The share was not measured on the days read." };
  assert.match(tronCost(railsTable(d)), /Full price/);
  const detail = tronDetail(railsTable(d));
  assert.match(detail, /the share that did was not measured: The share was not measured on the days read\./);
  assert.match(tronCost(railsTable(d)), />share paying less not measured</);
  assert.doesNotMatch(detail.replace(/ style="[^"]*"/g, ""), /\b0%/, "bar widths aside");
});

test("the Tron detail, closed at first, says the cost with staked or rented energy is not measured", () => {
  const html = railsTable(tronData(0.91));
  const detail = tronDetail(html);
  assert.match(detail, /^<tr[^>]* hidden>/);
  assert.match(detail, /The cost with it is not measured\./);
  assert.doesNotMatch(detail, /91%/, "the row says it");
  assert.equal((html.match(/class="card-s fp-note"/g) || []).length, 1, "other rails have no full-price note");
  assert.doesNotMatch(tronDetail(railsTable(tronData(0.91), { open: "usdt-tron" })), /^<tr[^>]* hidden>/);
});

test("a Tron cost that is Not measured shows no Full price label next to it; the detail still explains", () => {
  const html = railsTable(tronData(0.9, null));
  assert.doesNotMatch(tronCost(html), /Full price/);
  assert.match(tronDetail(html), /The cost with it is not measured\./);
});

test("a not-measured reason in the Tron note is escaped", () => {
  const d = tronData(0.9);
  d.rails.find((r) => r.id === "usdt-tron").fullPrice = { notMeasured: "a <b> reason" };
  assert.match(tronDetail(railsTable(d)), /a &lt;b&gt; reason/);
});

test("a share near 0 or 100 never shows as 0% or 100%; with no cost in the row, the detail gives the share and its days", () => {
  assert.match(tronCost(railsTable(tronData(0.004))), />under 1% paid less</);
  assert.match(tronCost(railsTable(tronData(0.996))), />over 99% paid less</);
  assert.match(tronDetail(railsTable(tronData(0.91, null))), /91% of Tron transfers paid less with staked or rented energy \(median of 1 day\)\./);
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
  // the note sits in the monthly cost cell, which stays at phone width
  assert.match(old.match(/<td class="mo">[\s\S]*?<\/td>/)[0], /Data from 8 Dec 2026/);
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

// ---- Speed and outages (issue #9) ----
import { minutesText } from "../site/render.js";
const SPEED = [{ id: "usdt-tron", chain: "Tron", coin: "USDT", outages: true }, { id: "usdc-arbitrum", chain: "Arbitrum", coin: "USDC", outages: true }, { id: "usdc-new", chain: "New chain", coin: "USDC" }];
const shiftDay = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const crow = (day, chain, outages = [], blockSeconds = 3) => ({ day, chain, blocks: 28_800, blockSeconds, outages });
const speedData = (chainHistory) => buildPageData({ rails: SPEED, now: NOW, history: [{ day: "2026-12-09", rail: "usdt-tron", median: 1.8, high: 2, transfers: 400 }, { day: "2026-12-09", rail: "usdc-arbitrum", median: 0.001, high: 0.002, transfers: 400 }], chainHistory });
// a rail's detail row: up to the next rail's row, or the end of the table
const detailOf = (html, id) => { const rest = html.slice(html.indexOf(`<tr class="detail" id="detail-${id}">`)); const end = rest.indexOf("<tr data-rail="); return end < 0 ? rest : rest.slice(0, end); };

test("the table says once, in the column header, that time until final comes from chain rules", () => {
  const html = railsTable(speedData([]));
  assert.match(html.match(/<thead>[\s\S]*?<\/thead>/)[0], /data-sort="final">Time until final<span class="arr"[^>]*>↕<\/span><span class="th-note">from chain rules<\/span>/);
  const tron = railRow(html, "usdt-tron");
  assert.match(tron, /<b>about 57 s<\/b><button type="button" class="bd good" data-band="\w+"[^>]*>Good<\/button><span class="tag">Fastest<\/span><\/span><\/td>/);
  assert.match(railRow(html, "usdc-arbitrum"), /<b>about \d+ min<\/b><button type="button" class="bd weak" data-band="\w+"[^>]*>Weak<\/button>/);
});

test("with fewer than 90 complete days, the outage cell shows minutes and days read, and no band", () => {
  const html = railsTable(speedData([crow("2026-12-08", "Tron"), crow("2026-12-09", "Tron", [{ start: "2026-12-09T10:00:00Z", seconds: 90, inDay: 90 }])]));
  const cell = railRow(html, "usdt-tron").match(/<td class="q hs">([\s\S]*?)<\/td>/g)[0];
  assert.match(cell, /<b>1\.5 min<\/b><small class="days">2 of 90 days read<\/small>/);
  assert.doesNotMatch(cell, /class="bd/);
  // a chain with no day read yet: Not measured, never 0
  assert.match(railRow(html, "usdc-arbitrum"), /<b>Not measured<\/b><small>No day read yet\.<\/small>/);
});

test("with 90 complete days, the outage cell gets its band", () => {
  const all = Array.from({ length: 90 }, (_, i) => crow(shiftDay("2026-12-09", -i), "Tron"));
  const cell = railRow(railsTable(speedData(all)), "usdt-tron");
  assert.match(cell, /<b>0 min<\/b><button type="button" class="bd good" data-band="\w+"[^>]*>Good<\/button><\/span><\/td>/, "the 90 days are in the column header");
});

test("the row detail has a 90-day strip where days not read look different from days without an outage, and lists each outage", () => {
  const d = detailOf(railsTable(speedData([
    crow("2026-12-07", "Tron"),
    crow("2026-12-08", "Tron", [{ start: "2026-12-08T23:58:00Z", seconds: 300, inDay: 120 }]),
    crow("2026-12-09", "Tron", [{ start: "2026-12-08T23:58:00Z", seconds: 300, inDay: 180 }, { start: "2026-12-09T14:03:10Z", seconds: 75, inDay: 75 }]),
  ]), { open: "usdt-tron" }), "usdt-tron");
  assert.equal((d.match(/<span class="sd /g) || []).length, 90);
  assert.equal((d.match(/<span class="sd notRead"/g) || []).length, 87);
  assert.equal((d.match(/<span class="sd clear"/g) || []).length, 1);
  assert.equal((d.match(/<span class="sd outage"/g) || []).length, 2);
  assert.match(d, /title="7 Dec 2026: no outage"/);
  assert.match(d, /title="6 Dec 2026: not read"/);
  assert.match(d, /role="img" aria-label="Outages, last 90 days: 3 read, 2 with an outage, 87 not read"/);
  assert.match(d, /<i class="sd notRead"><\/i>Not read/);
  // each outage once, newest first, with date, start and length
  const list = d.match(/<table class="out-list">[\s\S]*?<\/table>/)[0];
  assert.deepEqual([...list.matchAll(/<tr><td>([^<]+)<\/td><td>([^<]+)<\/td><td class="r">([^<]+)<\/td><\/tr>/g)].map((m) => m.slice(1)), [["9 Dec 2026", "14:03 UTC", "1.3 min"], ["8 Dec 2026", "23:58 UTC", "5.0 min"]]);
  assert.match(d, /<dt>Final<\/dt><dd><b>about 57 s<\/b> <a href="\.\/methodology\.html#final-tron">How\?<\/a><\/dd>/, "the rule is in the methodology (#31)");
  assert.doesNotMatch(d, /<dt>(Time until final|Minutes without new blocks)/, "the row shows them (#30)");
});

test("a chain with no day read says so in the detail, with no strip of clean days", () => {
  const d = detailOf(railsTable(speedData([]), { open: "usdt-tron" }), "usdt-tron");
  assert.doesNotMatch(d, /<span class="sd /, "no strip at all (#30)");
  assert.doesNotMatch(d, /none in|none on the/);
  assert.match(d, /<dt>Outages<\/dt><dd><span class="nm-cell"><b>Not measured<\/b><small>No day read yet in the last 90 days\./);
});

test("the Arbitrum detail says how soon a transfer shows up, from the measured block time", () => {
  const data = speedData([crow("2026-12-09", "Arbitrum", [], 0.25), crow("2026-12-08", "Arbitrum", [], 0.26), crow("2026-12-07", "Arbitrum", [], 0.25)]);
  const d = detailOf(railsTable(data, { open: "usdc-arbitrum" }), "usdc-arbitrum");
  assert.match(d, /<dt>In a block<\/dt><dd>about 0\.25 s<\/dd>/);
  assert.doesNotMatch(detailOf(railsTable(data, { open: "usdt-tron" }), "usdt-tron"), /In a block/);
});

test("outage minutes never show 0 for a real outage, nor 60 for a figure under the line", () => {
  assert.equal(minutesText(0), "0 min");
  assert.equal(minutesText(0.01), "0.1 min");
  assert.equal(minutesText(59.97), "59.9 min");
  assert.equal(minutesText(60), "60.0 min");
  assert.equal(minutesText(1234.5), "1,234.5 min");
});

test("sorting by time until final and by outages keeps rails not measured last", () => {
  const data = speedData([crow("2026-12-09", "Tron", [{ start: "2026-12-09T10:00:00Z", seconds: 90, inDay: 90 }]), crow("2026-12-09", "Arbitrum")]);
  assert.deepEqual(order(railsTable(data, { sort: "final", dir: 1 })), ["usdt-tron", "usdc-arbitrum", "usdc-new"]);
  assert.deepEqual(order(railsTable(data, { sort: "final", dir: -1 })), ["usdc-arbitrum", "usdt-tron", "usdc-new"]);
  assert.deepEqual(order(railsTable(data, { sort: "outages", dir: 1 })), ["usdc-arbitrum", "usdt-tron", "usdc-new"]);
  assert.deepEqual(order(railsTable(data, { sort: "outages", dir: -1 })), ["usdt-tron", "usdc-arbitrum", "usdc-new"]);
});

test("the data commit passes the chain rows to the merge as well", async () => {
  const yml = await readFile(new URL(".github/workflows/daily.yml", ROOT), "utf8");
  assert.match(yml, /node build\/merge-rows\.mjs "\$RUNNER_TEMP\/base\.jsonl" "\$RUNNER_TEMP\/ours\.jsonl" "\$RUNNER_TEMP\/chains-base\.jsonl" "\$RUNNER_TEMP\/chains-ours\.jsonl"/);
  assert.match(yml, /git show HEAD:history\/chains\.jsonl/);
});

test("the data commit passes the CCTP rows to the merge as well", async () => {
  const yml = await readFile(new URL(".github/workflows/daily.yml", ROOT), "utf8");
  assert.match(yml, /node build\/merge-rows\.mjs .* "\$RUNNER_TEMP\/incidents-ours\.json" "\$RUNNER_TEMP\/cctp-base\.jsonl" "\$RUNNER_TEMP\/cctp-ours\.jsonl"/);
  assert.match(yml, /git show HEAD:history\/cctp\.jsonl/);
});

test("the Arbitrum detail says Not measured with a reason when its block time is not read", () => {
  const d = detailOf(railsTable(speedData([]), { open: "usdc-arbitrum" }), "usdc-arbitrum");
  assert.match(d, /<dt>In a block<\/dt><dd><span class="nm-cell"><b>Not measured<\/b><small>No day read yet/);
});

// ── incidents from status pages, in a rail's detail ──
const INC_RAILS = [{ id: "usdc-base", chain: "Base", coin: "USDC" }, { id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-solana", chain: "Solana", coin: "USDC" }];
const incHtml = (incidents, id) => {
  const d = buildPageData({ rails: INC_RAILS, history: [{ day: "2026-12-09", rail: "usdc-base", median: 0.0004, high: 0.0007, transfers: 400 }], incidents, now: NOW });
  const html = railsTable(d, { open: id }), from = html.indexOf(`<tr class="detail" id="detail-${id}"`), to = html.indexOf("<tr data-rail=", from);
  return html.slice(from, to === -1 ? undefined : to);
};
const baseRead = { day: "2026-12-09", page: "https://status.base.org", incidents: [{ day: "2026-12-05", title: "Base Mainnet withdrawal delays", link: "https://status.base.org/incidents/314ld3l8pm1w" }] };

test("incidents show date, title and a link to the chain's own page", () => {
  const html = incHtml({ Base: baseRead }, "usdc-base");
  assert.match(html, /<td>5 Dec 2026<\/td><td><a href="https:\/\/status\.base\.org\/incidents\/314ld3l8pm1w" rel="noopener" target="_blank">Base Mainnet withdrawal delays<\/a><\/td>/);
  assert.match(html, /status\.base\.org/);
  assert.match(html, /9 Dec 2026/, "the day it was read for");
});

test("a clean read, no status page and a feed that failed each read differently", () => {
  const clean = incHtml({ Solana: { day: "2026-12-09", page: "https://status.solana.com", incidents: [] } }, "usdc-solana");
  assert.match(clean, /<dt>Incidents<\/dt><dd>none on <a href="https:\/\/status\.solana\.com"[^>]*>status\.solana\.com<\/a><\/dd>/);
  const none = incHtml({}, "usdt-ethereum");
  assert.match(none, /<summary>No status page found: not a clean record<\/summary><p>This chain has no official status page/);
  assert.doesNotMatch(none, /none on/);
  const failed = incHtml({ Base: { ...baseRead, failed: { day: "2026-12-10", reason: "timed out after 15 s" } } }, "usdc-base");
  assert.match(failed, /<summary>Could not be read<\/summary>/);
  assert.match(failed, /timed out after 15 s/);
  assert.match(failed, /Last read for 9 Dec 2026/, "the last good list is shown apart, with its day");
  assert.doesNotMatch(failed, /none on/);
  const never = incHtml({ Base: { page: "https://status.base.org", failed: { day: "2026-12-10", reason: "HTTP 503" } } }, "usdc-base");
  assert.match(never, /Could not be read/);
  assert.doesNotMatch(never, /<table class="out-list inc-list"|none on/);
  for (const h of [none, failed, never]) assert.doesNotMatch(h.replace(/preserveAspectRatio="none"/g, ""), /\bnone\b/i);
});

test("a feed that reaches back only part of the 90 days says so", () => {
  const html = incHtml({ Base: { ...baseRead, since: "2026-11-01" } }, "usdc-base");
  assert.match(html, /lists incidents back to 1 Nov 2026 only/);
});

test("a title from a status page is plain text and cannot add markup to the page", () => {
  const evil = '<img src=x onerror="alert(1)"><script>alert(2)</script> & "quoted"';
  const html = incHtml({ Base: { ...baseRead, incidents: [{ ...baseRead.incidents[0], title: evil }] } }, "usdc-base");
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;&lt;script&gt;alert\(2\)&lt;\/script&gt; &amp; &quot;quoted&quot;/);
});

test("a failure reason is plain text too: feed text in it cannot add markup", () => {
  const html = incHtml({ Base: { ...baseRead, failed: { day: "2026-12-10", reason: 'the status page answer has an entry without a type: <img src=x onerror="alert(1)">' } } }, "usdc-base");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});

test("a chain not read yet says so, in the same muted style as no page, never as a clean record or a failure", () => {
  const html = incHtml({}, "usdc-base");
  assert.match(html, /<dt>Incidents<\/dt><dd>Not read yet <small class="days">/);
  assert.doesNotMatch(html, /none on|Could not be read/);
});

// ── CCTP routes, under the rails ──
import { cctpSection, cctpSources, feeText } from "../site/render.js";
const ccLine = (n, secs = 30, fee = 0.0001) => ({ sent: n, times: Array(n).fill(secs), fees: Array(n).fill(fee) });
const ccRow = (day, source, fast, standard = ccLine(0)) => {
  const routes = Object.fromEntries(["Ethereum", "Arbitrum", "Base", "Solana"].filter((c) => c !== source).map((to) => [to, { fast: to === "Base" ? fast : ccLine(0), standard: to === "Base" ? standard : ccLine(0) }]));
  const timed = fast.times.length + standard.times.length;
  return { day, source, windows: 1, seconds: 86400, burns: { routes: fast.sent + standard.sent, other: 3 }, chosen: timed, notTimed: { notArrived: 0, notReadable: 0 }, routes };
};
const ccData = (cctpHistory, day = "2026-12-09") => buildPageData({ rails: [{ id: "usdc-base", chain: "Base", coin: "USDC" }], history: [{ day, rail: "usdc-base", median: 0.0004, high: 0.0007, transfers: 400 }], cctpHistory, now: NOW });
const ccHtml = (cctpHistory, day) => cctpSection(ccData(cctpHistory, day));
// a route's square in the grid and, with the route open, its figures under the grid
const routeRow = (d, from, to) => {
  const i = d.cctp.routes.findIndex((r) => r.from === from && r.to === to);
  const html = cctpSection(d, i), at = html.indexOf(`data-route="${i}"`);
  return html.slice(html.lastIndexOf("<button", at), html.indexOf("</button>", at) + 9) + html.slice(html.indexOf('id="route-detail"'));
};

test("a CCTP line with 9 timed transfers shows Too few to time; one with 10 shows its median time and band", () => {
  const nine = routeRow(ccData([ccRow("2026-12-09", "Ethereum", ccLine(9))]), "Ethereum", "Base");
  assert.match(nine, /<b class="sq-t few">Too few to time<\/b>/);
  assert.match(nine, /<b>Too few to time<\/b><\/p><p class="card-s">9 timed transfers; 10 needed/);
  const ten = routeRow(ccData([ccRow("2026-12-09", "Ethereum", ccLine(10))]), "Ethereum", "Base");
  assert.match(ten, /<b>30 s<\/b><button type="button" class="bd good" data-band="\w+"[^>]*>Good<\/button>/);
  assert.match(ten, /<dt>Fast<\/dt><dd>10 timed<\/dd>/);
});

test("each route shows fast and standard apart: median with band, 90th percentile from 20, median fee and count, under one total", () => {
  const html = routeRow(ccData([ccRow("2026-12-09", "Ethereum", ccLine(20, 25, 0.0001), ccLine(12, 1128, 0))]), "Ethereum", "Base");
  // the square: both median times with their bands
  assert.match(html, /<b class="sq-t">25 s<\/b><span class="bd good">Good<\/span>[^]*Standard 18 min 48 s <span class="bd weak">Weak<\/span>/);
  // the opened route
  assert.match(html, /<h3 class="card-h" id="rc-fast">Fast<\/h3><p class="card-big"><b>25 s<\/b><button type="button" class="bd good" data-band="\w+"[^>]*>Good<\/button><\/p>\s*<ul class="card-l"><li title="90th percentile">1 in 10 slower than 25 s<\/li><li>Fee 0\.010%<\/li><\/ul>/);
  assert.match(html, /<h3 class="card-h" id="rc-standard">Standard<\/h3><p class="card-big"><b>18 min 48 s<\/b><button type="button" class="bd weak" data-band="\w+"[^>]*>Weak<\/button><\/p>\s*<ul class="card-l"><li title="90th percentile">Slowest 1 in 10: Not measured\. Needs 20 timed transfers<\/li><li>No fee<\/li><\/ul>/);
  assert.match(html, /<dt>Fast<\/dt><dd>20 timed<\/dd><dt>Standard<\/dt><dd>12 timed<\/dd>/);
  assert.match(html, /<p class="card-s">32 read on 1 of the 7 days · Checked with Circle: Not measured\./);
});

test("a CCTP route not read in 7 days says Not measured with a reason, and an old route says how old", () => {
  const d = ccData([ccRow("2026-12-07", "Ethereum", ccLine(10))]);
  assert.match(routeRow(d, "Arbitrum", "Base"), /<b class="sq-t nm">Not measured<\/b>[^]*Not measured<\/b><small>No day read yet in the last 7 days/);
  assert.match(routeRow(d, "Ethereum", "Base"), /Data from 7 Dec 2026/);
  assert.match(cctpSources(buildPageData({ rails: [], history: [], cctpHistory: [ccRow("2026-12-07", "Ethereum", ccLine(10))], now: NOW })), /From Solana:<\/b> Not measured\. No day read yet/);
});

test("the CCTP notes say what each source read and how many chosen transfers were not timed", () => {
  const r = ccRow("2026-12-09", "Ethereum", ccLine(10)); r.notTimed = { notArrived: 2, notReadable: 1 }; r.chosen = 13; r.routes.Base.fast.sent = 13; r.burns.routes = 13;
  const html = cctpSources(buildPageData({ rails: [{ id: "usdc-base", chain: "Base", coin: "USDC" }], history: [], cctpHistory: [r], now: NOW }));
  assert.match(html, /From Ethereum<\/b> \(1 day read, the whole day\): 13 transfers on these routes and 3 to other chains, which are counted but not timed\. Of 13 chosen, 10 were timed; 2 had not arrived and 1 could not be read/);
});

test("fee text: a share of the amount, never 0% for a small fee", () => {
  assert.equal(feeText(0), "No fee");
  assert.equal(feeText(0.00013), "0.013%");
  assert.equal(feeText(0.000001), "under 0.001%");
});

// ── routes from Solana, delays and the fast capacity (issue #15) ──
test("the CCTP table has all 12 routes, the 3 from Solana included", () => {
  const d = ccData([ccRow("2026-12-09", "Solana", ccLine(10))]);
  const html = cctpSection(d);
  for (const a of ["Ethereum", "Arbitrum", "Base", "Solana"]) for (const b of ["Ethereum", "Arbitrum", "Base", "Solana"]) assert.equal(html.includes(`<span class="sr-only">${a} to ${b}: </span>`), a !== b);
  assert.match(routeRow(d, "Solana", "Base"), /<b class="sq-t">30 s<\/b>/);
  assert.doesNotMatch(html, /not read yet\./);
});

test("each route says how many transfers were delayed and why, in plain words; an unknown reason is shown as given", () => {
  const withD = (details, delays) => { const r = ccRow("2026-12-09", "Solana", ccLine(10)); r.chosen = r.burns.routes = r.routes.Base.fast.sent = details; r.notTimed.notArrived = details - 10; for (const to of Object.keys(r.routes)) Object.assign(r.routes[to], to === "Base" ? { details, delays } : { details: 0, delays: {} }); return routeRow(ccData([r]), "Solana", "Base"); };
  assert.match(withD(50, { insufficient_fee: 6 }), /<p class="card-s">Delayed: 6 of the 50 checked \(12%\): fee set too low for a fast transfer <a href="\.\/methodology\.html#cctp">How/);
  assert.match(withD(50, { insufficient_fee: 6 }), /<dt><i class="sp-f"><\/i>Fast<\/dt><dd>10 \(20%\)<\/dd>/, "the line is a share of the checked");
  assert.match(withD(50, { insufficient_fee: 6 }), /<small class="dl">12% delayed<\/small>/, "on the closed route too");
  assert.match(withD(50, { insufficient_fee: 3, "new <reason>": 1 }), /Delayed: 4 of the 50 checked \(8%\): fee set too low for a fast transfer \(3\), Circle's reason "new &lt;reason&gt;" \(1\) <a href="\.\/methodology\.html#cctp">How/);
  assert.match(withD(50, {}), /Delayed: 0 of the 50 checked <a href="\.\/methodology\.html#cctp">How/);
  assert.doesNotMatch(withD(50, {}), /class="dl"/);
  assert.match(routeRow(ccData([ccRow("2026-12-09", "Solana", ccLine(10))]), "Solana", "Base"), /Delayed: Not measured/);
});

test("the fast capacity shows with the date it was read; one that was not read says so and never shows 0", () => {
  const cap = (capacityHistory, now = Date.parse("2026-12-15T04:00:00Z")) => cctpSection(buildPageData({ rails: [], history: [], capacityHistory, now }));
  const row = (day, usdc) => ({ day, usdc, at: `${day}T03:20:00.000Z` });
  assert.match(cap([row("2026-12-15", 53_853_810.05)]), /53\.8 million USDC<\/b> · read 15 Dec 2026, 03:20 UTC/);
  assert.match(cap([row("2026-12-15", 853_810.9)]), /853,810 USDC/);
  assert.match(cap([row("2026-12-15", 0)]), /None left<\/b> · read 15 Dec 2026/);
  const old = cap([row("2026-12-14", 53_853_810.05)]);
  assert.match(old, /Not measured<\/b> · not read on 15 Dec 2026 · last read 53\.8 million USDC on 14 Dec 2026/);
  const never = cap([]);
  assert.match(never, /Fast capacity <b>Not measured<\/b> · not read on 15 Dec 2026/);
  assert.doesNotMatch(never, /last read|0 USDC|million/);
  const { cctp, ...rest } = buildPageData({ rails: [], history: [], now: Date.parse("2026-12-15T04:00:00Z") });
  assert.match(cctpSection({ ...rest, cctp: { ...cctp, capacity: undefined } }), /Fast capacity <b>Not measured<\/b> · not in this data file/); // an older data file
});

test("the data commit passes the fast capacity rows to the merge as well", async () => {
  const yml = await readFile(new URL(".github/workflows/daily.yml", ROOT), "utf8");
  assert.match(yml, /node build\/merge-rows\.mjs .* "\$RUNNER_TEMP\/supply-ours\.jsonl" "\$RUNNER_TEMP\/capacity-base\.jsonl" "\$RUNNER_TEMP\/capacity-ours\.jsonl"/);
  assert.match(yml, /git show HEAD:history\/capacity\.jsonl/);
});

// ---- payout form: monthly cost, lowest and highest (issue #8) ----
const PAY_RAILS = [...RAILS, { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, newWalletEst: true, burnPrice: true }, { id: "usdc-solana", chain: "Solana", coin: "USDC", measuresNewWallet: true }];
const pay = buildPageData({ rails: PAY_RAILS, now: NOW, history: [
  { day: "2026-12-09", rail: "usdt-tron", median: 1.8, high: 1.8, transfers: 900, newWallet: 3.6, newTransfers: 200, stakedShare: 0.92 },
  { day: "2026-12-09", rail: "usdc-solana", median: 0.0006, high: 0.006, transfers: 3000, newWallet: 0.045, newTransfers: 400 },
  { day: "2026-12-09", rail: "usdt-ethereum", median: 0.02, high: 0.09, transfers: 400 },
] });
const F = (newPct, count = 5000, amount = 200) => ({ amount, count, newPct });

test("monthly amounts and shares: cents from $1 up, never 0% for a cost that is not 0", () => {
  assert.equal(money(10971.4), "$10,971.40");
  assert.equal(money(2.4), "$2.40");
  assert.equal(money(0.0123), "$0.012");
  assert.equal(money(0), "$0");
  assert.equal(shareText(0.010971), "1.1%");
  assert.equal(shareText(0.000047), "0.0047%");
  assert.equal(shareText(0.000000004), "under 0.001%");
});

test("the panel gives the lowest and highest monthly cost with their rails, and how many rails are left out", () => {
  const html = payoutPanel(pay, F(20));
  // Solana: 4,000 x $0.0006 + 1,000 x $0.045 = $47.40; Tron: 4,000 x $1.80 + 1,000 x $3.60 = $10,800
  assert.match(html, /Lowest monthly cost<\/p><p class="sum-big">\$47\.40<span class="per">a month<\/span><\/p>\s*<p class="res-r"><span class="lg sm"[^]*?<\/span><span>on Solana USDC<\/span><\/p><small>0\.0047% of the money sent<\/small>/);
  assert.match(html, /Highest<\/span><span><b>\$10,800\.00<\/b> <span class="est"[^>]*>est\.<\/span> a month on Tron USDT, full price <small>1\.1% of the money sent<\/small>/);
  assert.match(html, /2 of 4 rails left out/);
  assert.match(html, /5,000 payouts of \$200\.00, 20% to new wallets: \$1,000,000\.00 sent a month\./);
  // at 0% new wallets only the rail with no cost per transfer is left out, and nothing is est.
  const zero = payoutPanel(pay, F(0));
  assert.match(zero, /1 of 4 rails left out/);
  assert.doesNotMatch(zero, /est\./);
  assert.match(zero, /Highest[^]*\$9,000\.00[^]*on Tron USDT, full price/);
  assert.match(zero, /Lowest[^]*\$3\.00[^]*on Solana USDC/);
});

test("an empty or zero number of payouts shows no amount in the panel or the table, and says what to enter", () => {
  for (const count of [NaN, 0]) {
    const html = payoutPanel(pay, F(20, count));
    assert.match(html, /No amount yet\.<\/b> Enter the number of payouts per month, a whole number of 1 or more\./);
    assert.doesNotMatch(html, /\$/);
    const row = railRow(railsTable(pay, { form: F(20, count) }), "usdc-solana");
    assert.match(row.match(/<td class="mo">[\s\S]*?<\/td>/)[0], /^<td class="mo"><span class="nm-cell"><b>No amount<\/b><small>Enter your payouts above\.<\/small>/);
  }
});

test("a rail with no measured new-wallet cost shows Not measured as its monthly cost, except at 0% new wallets", () => {
  const cell = (form) => railRow(railsTable(pay, { form }), "usdt-ethereum").match(/<td class="mo">[\s\S]*?<\/td>/)[0];
  assert.match(cell(F(20)), /<b>Not measured<\/b><small>The cost to a new wallet is not measured\./);
  assert.match(cell(F(0)), /<b>\$100\.00<\/b>/);
  assert.doesNotMatch(cell(F(0)), /Not measured/);
});

test("est. shows on a new-wallet cost whose method is not proven yet, and on the monthly cost using it, but not at 0%", () => {
  const html = railsTable(pay);
  const tron = railRow(html, "usdt-tron").split("<td");
  assert.match(tron[1], /<b>\$10,800\.00<\/b><span class="est"[^>]*>est\.<\/span>/, "monthly cost");
  assert.match(tron[5], /<b>\$3\.60<\/b> <span class="est"[^>]*>est\.<\/span>/, "new-wallet cost");
  assert.doesNotMatch(railRow(html, "usdc-solana"), /est\./, "a proven method has no est.");
  const zero = railRow(railsTable(pay, { form: F(0) }), "usdt-tron").split("<td");
  assert.doesNotMatch(zero[1], /est\./);
  assert.match(zero[5], /est\./, "the new-wallet cost itself stays est.");
});

test("the row detail splits the monthly cost between existing and new wallets", () => {
  const d = railsTable(pay, { open: "usdc-solana" }).match(/<tr class="detail" id="detail-usdc-solana">[\s\S]*?<\/tr>/)[0];
  assert.match(d, /<dt><i class="sp-h"><\/i>4,000 to wallets that hold USDC<\/dt><dd>\$2\.40<\/dd>/);
  assert.match(d, /<dt><i class="sp-n"><\/i>1,000 to new wallets<\/dt><dd>\$45\.00<\/dd>/);
  assert.doesNotMatch(d, /<dt>Your monthly cost/, "the total is in the row (#31)");
  const t = railsTable(pay, { open: "usdt-tron" }).match(/<tr class="detail" id="detail-usdt-tron">[\s\S]*?<\/tr>/)[0];
  assert.match(t, /<dt><i class="sp-n"><\/i>1,000 to new wallets<\/dt><dd>\$3,600\.00 <span class="est"/);
});

test("the payout form is in the page with the example values, a labelled slider read as a percentage, and no names to send", async () => {
  const html = await readFile(new URL("site/index.html", ROOT), "utf8");
  const form = html.match(/<form[\s\S]*?<\/form>/)[0];
  assert.match(form, /autocomplete="off"/);
  assert.doesNotMatch(form, /\sname=|\saction=/, "nothing to put in a URL");
  assert.match(form, /id="f-amount" type="number"[^>]*value="200"/);
  assert.match(form, /id="f-count" type="number"[^>]*value="5000"/);
  assert.match(form, /id="f-new" type="range" min="0" max="100"[^>]*value="20" aria-valuetext="20%"/);
  // the answer comes before the form in the panel
  assert.ok(html.indexOf("data-result") < html.indexOf("<form"));
  const js = await readFile(new URL("site/app.js", ROOT), "utf8");
  assert.doesNotMatch(js, /localStorage|sessionStorage|document\.cookie|indexedDB/);
  assert.match(js, /preventDefault/);
});

// ---- rail list, supply, best tags (issue #12) ----
import { bigUsd, holdText } from "../site/render.js";
const SUP_RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT", measuresNewWallet: true }, { id: "usdc-arbitrum", chain: "Arbitrum", coin: "USDC", measuresNewWallet: true }];
const supDay = (day, arb, hyper = 5.6e9) => ({ day, coins: { USDT: { total: 172e9, chains: { Ethereum: 65e9 } }, USDC: { total: 69e9, chains: { Arbitrum: arb, Hyperliquid: hyper } } } });
const supData = (supplyHistory) => buildPageData({ rails: SUP_RAILS, now: NOW, supplyHistory, history: [
  { day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400, newWallet: 0.06, newTransfers: 50 },
  { day: "2026-12-09", rail: "usdc-arbitrum", median: 0.001, high: 0.002, transfers: 400, newWallet: 0.002, newTransfers: 50 },
] });
const sup = supData([supDay("2026-11-09", 2.6e9), supDay("2026-12-09", 2.08e9)]);

test("supply and its 30-day change show in the row and in the detail, and sort both ways", () => {
  const html = railsTable(sup);
  assert.match(railRow(html, "usdc-arbitrum"), /<b>\$2\.08B<\/b><span class="chg">−20\.0%<\/span>/);
  assert.match(html, /id="detail-usdc-arbitrum"[\s\S]*?Supply on 9 Dec 2026<\/dt><dd><b>\$2\.08B<\/b>[\s\S]*?−20\.0% in 30 days/);
  assert.deepEqual(order(railsTable(sup, { sort: "supply", dir: -1 })), ["usdt-ethereum", "usdc-arbitrum"]);
  assert.deepEqual(order(railsTable(sup, { sort: "supply", dir: 1 })), ["usdc-arbitrum", "usdt-ethereum"]);
});

test("supply not read shows Not measured with the last figure and its day, never 0", () => {
  const row = railRow(railsTable(supData([supDay("2026-12-08", 2.08e9)])), "usdc-arbitrum");
  assert.match(row, /<b>Not measured<\/b><small>[^<]*could not be read[^<]*Last read: \$2\.08B on 8 Dec 2026\.<\/small>/);
  assert.doesNotMatch(row, /\$0(\.0+)?B?</);
});

test("large amounts: billions and millions, and a figure under $2 billion never shows as $2.00B", () => {
  assert.equal(bigUsd(90685124483), "$90.7B");
  assert.equal(bigUsd(2082716241), "$2.08B");
  assert.equal(bigUsd(1999999999), "$1.99B");
  assert.equal(bigUsd(420530036), "$421M");
});

test("a rail without a reader is named under the table with its reason, not as a row; the panel still counts it", () => {
  const html = railsTable(sup);
  assert.deepEqual(order(html), ["usdc-arbitrum", "usdt-ethereum"]);
  assert.match(html, /but not measured: <span class="lg sm"[^]*?<\/span>Hyperliquid USDC \(\$5\.60B\)/);
  assert.match(html, /<li><b>Hyperliquid USDC:<\/b> Hyperliquid is a trading venue/);
  assert.deepEqual(order(railsTable(sup, { coin: "USDT" })), ["usdt-ethereum"]);
  assert.match(payoutPanel(sup), /1 of 3 rails left out/);
  assert.deepEqual(panelStats(sup)[0], ["2 of 3", "rails measured"]);
  for (const s of Object.keys(SORTS)) for (const dir of [1, -1]) assert.ok(!order(railsTable(sup, { sort: s, dir })).includes("usdc-hyperliquid"), s);
});

test("the best rail shows its tag next to the figure; the phone line has it too", () => {
  const row = railRow(railsTable(sup), "usdc-arbitrum");
  assert.equal((row.match(/<span class="tag">Lowest<\/span>/g) || []).length, 2, "the cost column and the phone line");
  assert.match(railRow(railsTable(sup), "usdt-ethereum"), /<span class="tag">Fastest<\/span>/);
  assert.doesNotMatch(railsTable(sup), /Fewest/);
});

test("the page links to the rule and states the share of all USDT and USDC on the measured rails", async () => {
  const html = await readFile(new URL("site/index.html", ROOT), "utf8");
  assert.match(html, /<a href="methodology\.html#rails">Which rails are listed<\/a>/);
  const meth = await readFile(new URL("site/methodology.html", ROOT), "utf8");
  assert.match(meth, /every USDT or USDC rail with at least \$2 billion of supply/i);
  assert.match(meth, /30 days in a row below \$2 billion/);
  assert.match(railsTable(sup), /<p class="sb-h">The 2 measured rails hold 28%/);
  assert.equal(holdText(sup), "The 2 measured rails hold 28% of all USDT and USDC: $67.1B of $241.0B on 9 Dec 2026.");
  assert.match(holdText(supData([])), /Not measured/);
});

test("the data commit passes the supply rows to the merge as well", async () => {
  const yml = await readFile(new URL(".github/workflows/daily.yml", ROOT), "utf8");
  assert.match(yml, /node build\/merge-rows\.mjs .* "\$RUNNER_TEMP\/cctp-ours\.jsonl" "\$RUNNER_TEMP\/supply-base\.jsonl" "\$RUNNER_TEMP\/supply-ours\.jsonl"/);
  assert.match(yml, /git show HEAD:history\/supply\.jsonl/);
});
