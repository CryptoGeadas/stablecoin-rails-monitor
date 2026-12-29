// Issue #31: a rail's panel is three cards side by side, the same on every rail: your monthly cost,
// the cost per transfer over 90 days, reliability. Rules and definitions are in the methodology,
// linked; outage and incident lists open on demand; the Tron row says "Full price" once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { railsTable } from "../site/render.js";
import { buildPageData } from "./publish.mjs";
import { FINALITY } from "./finality.mjs";

const NOW = Date.parse("2026-12-10T03:30:00Z");
const RAILS = [
  { id: "usdc-base", chain: "Base", coin: "USDC", measuresNewWallet: true },
  { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, burnPrice: true },
];
const dayBack = (i) => new Date(Date.parse("2026-12-09") - i * 864e5).toISOString().slice(0, 10);
const history = (days = 30, tron = {}) => Array.from({ length: days }, (_, i) => dayBack(i)).flatMap((day) => [
  { day, rail: "usdc-base", median: 0.0004, high: 0.001, transfers: 300, newWallet: 0.0007, newTransfers: 200 },
  { day, rail: "usdt-tron", median: 1.9, high: 1.9, transfers: 900, newWallet: 3.76, newTransfers: 210, stakedShare: 0.92, ...tron },
]);
const data = (opts = {}) => buildPageData({ rails: RAILS, history: history(opts.days ?? 30, opts.tron), now: NOW });
const EXAMPLE = { amount: 200, count: 5000, newPct: 20 };
const SAYS_LESS = "92% of Tron transfers paid less with staked or rented energy";
const rail = (d, id) => d.rails.find((r) => r.id === id);
const panel = (d, id, view = {}) => { const h = railsTable(d, { open: id, form: EXAMPLE, ...view }), from = h.indexOf(`<tr class="detail" id="detail-${id}">`), to = h.indexOf("<tr data-rail=", from); return h.slice(from, to < 0 ? undefined : to); };
const row = (html, id) => html.match(new RegExp(`<tr data-rail="${id}"[^]*?</tr>`))[0];
const card = (p, n) => p.split('<section class="rail-card"')[n];
const clean90 = () => ({ days90: { minutes: 0, count: 0, daysRead: 90, band: "good", label: "Good" }, days30: { minutes: 0, count: 0, daysRead: 30 }, strip: Array.from({ length: 90 }, (_, i) => ({ day: dayBack(i), state: "clear", minutes: 0 })), list: [] });
const css = () => readFile(new URL("../site/styles.css", import.meta.url), "utf8");

// ── the same three cards on every rail ──
test("every rail panel has the same three cards, in the same order", () => {
  const d = data();
  for (const id of ["usdc-base", "usdt-tron"]) {
    const p = panel(d, id);
    assert.equal((p.match(/<div class="cards">/g) || []).length, 1, id);
    const heads = [...p.matchAll(/<section class="rail-card" aria-labelledby="[^"]+"><h3 class="card-h" id="[^"]+">([^<]+)<\/h3>/g)].map((m) => m[1]);
    assert.deepEqual(heads, ["Your monthly cost", "Cost per transfer, last 90 days", "Reliability"], id);
  }
});

test("the cards sit side by side and stack at phone width", async () => {
  const s = await css();
  assert.match(s, /\.cards \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
  assert.match(s, /@media \(max-width: 720px\) \{[^]*?\.cards \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

// ── card 1: your monthly cost ──
test("the monthly cost card splits the cost with one bar and gives the share of the money sent", () => {
  const c = card(panel(data(), "usdc-base"), 1);
  // 4,000 payouts at $0.0004 and 1,000 at $0.0007: $1.60 and $0.70, so the bar is 69.6% and 30.4%
  assert.match(c, /<span class="split" aria-hidden="true"><span class="sp-h" style="width:69\.6%"><\/span><span class="sp-n" style="width:30\.4%"><\/span><\/span>/);
  assert.match(c, /<dt><i class="sp-h"><\/i>4,000 to wallets that hold USDC<\/dt><dd>\$1\.60<\/dd>/);
  assert.match(c, /<dt><i class="sp-n"><\/i>1,000 to new wallets<\/dt><dd>\$0\.700<\/dd>/);
  assert.match(c, /<p class="card-s">[^<]+ of the money sent<\/p>/);
  assert.doesNotMatch(c, /Your monthly cost<\/dt>/, "the total is in the row");
});

test("the monthly cost card keeps No amount and Not measured", () => {
  assert.match(card(panel(data(), "usdc-base", { form: { amount: 0, count: 0, newPct: 0 } }), 1), /No amount/);
  const d = data();
  rail(d, "usdc-base").cost = { notMeasured: "Too few plain transfers." };
  assert.match(card(panel(d, "usdc-base"), 1), /Not measured/);
});

test("on Tron the monthly cost card says what the full price is in one short line; the share is in the row", () => {
  const c = card(panel(data(), "usdt-tron"), 1);
  assert.match(c, /<p class="card-s fp-note"><b>Full price:<\/b> no staked or rented energy\. The cost with it is not measured\. <a href="\.\/methodology\.html#tron">How\?<\/a><\/p>/);
  const p = panel(data(), "usdt-tron");
  assert.doesNotMatch(p, /class="notes"/, "no list of definitions");
  // the row cannot give the share when the cost is not measured, so the card does
  const d = data(); rail(d, "usdt-tron").cost = { notMeasured: "Too few plain transfers." };
  assert.match(card(panel(d, "usdt-tron"), 1), new RegExp(`${SAYS_LESS} \\(median of 30 days\\)\\.`));
  // a share not measured stays unknown
  assert.match(card(panel(data({ tron: { stakedShare: undefined, transfers: 5 } }), "usdt-tron"), 1), /the share that did was not measured/);
});

// ── card 2: the chart ──
test("the chart card has one title line and the low and high, with the days measured when some are missing", () => {
  const c = card(panel(data(), "usdc-base"), 2);
  assert.equal((c.match(/last 90 days/g) || []).length, 1, "one title line");
  assert.match(c, /<p class="cc-read" data-cc-read data-rest="Low \$0\.0004 · high \$0\.0004 · 30 of 90 days measured">/);
  assert.match(c, /<summary>Daily figures<\/summary>/);
});

// ── card 3: reliability ──
test("reliability gives the time until final with a How? link to that chain's rule in the methodology", async () => {
  const p = panel(data(), "usdc-base");
  const c = card(p, 3);
  assert.match(c, /<dt>Final<\/dt><dd><b>about 17 min<\/b> <a href="\.\/methodology\.html#final-base">How\?<\/a><\/dd>/);
  assert.ok(!p.includes(FINALITY.Base.rule), "the rule sentence is in the methodology, not the panel");
  assert.doesNotMatch(p, /Source ↗/);
  const meth = await readFile(new URL("../site/methodology.html", import.meta.url), "utf8");
  for (const [chain, f] of Object.entries(FINALITY)) {
    const id = `final-${chain.toLowerCase().replace(/\s+/g, "-")}`;
    assert.match(meth, new RegExp(`<tr id="${id}"><th scope="row">${chain}</th>`), chain);
    assert.ok(meth.includes(f.rule), `${chain}'s rule is in the methodology`);
  }
});

test("on Base and Arbitrum, how soon a transfer shows up in a block is a short line, not a sentence", () => {
  const d = data();
  Object.assign(rail(d, "usdc-base"), { showsUp: true, blockTime: { seconds: 0.2, days: 30 } });
  const c = card(panel(d, "usdc-base"), 3);
  assert.match(c, /<dt>In a block<\/dt><dd>about 0\.2 s<\/dd>/);
  assert.doesNotMatch(panel(d, "usdc-base"), /A transfer shows up in a block in about/);
  rail(d, "usdc-base").blockTime = { notMeasured: "No day read yet." };
  assert.match(card(panel(d, "usdc-base"), 3), /<dt>In a block<\/dt><dd><span class="nm-cell"><b>Not measured<\/b>/);
});

test("outages: none is one short line; with outages the strip and list open on demand", () => {
  const d = data();
  const base = rail(d, "usdc-base");
  base.outages = clean90();
  assert.match(card(panel(d, "usdc-base"), 3), /<dt>Outages<\/dt><dd>none in 90 days<\/dd>/);
  base.outages.days90.daysRead = 60; delete base.outages.days90.band;
  assert.match(card(panel(d, "usdc-base"), 3), /<dt>Outages<\/dt><dd>none on the 60 of 90 days read<\/dd>/);
  base.outages.days90 = { minutes: 6, count: 1, daysRead: 90, band: "middle", label: "Middle" };
  base.outages.strip[3] = { day: dayBack(3), state: "outage", minutes: 6 };
  base.outages.list = [{ day: dayBack(3), start: "04:10 UTC", minutes: 6 }];
  const c = card(panel(d, "usdc-base"), 3);
  assert.match(c, /<dt>Outages<\/dt><dd><details class="more" data-more="usdc-base:outages"><summary>6\.0 min, 1 outage<\/summary>[^]*class="strip"[^]*class="out-list"[^]*<\/details><\/dd>/);
  assert.match(card(panel(d, "usdc-base", { moreOpen: ["usdc-base:outages"] }), 3), /<details class="more" data-more="usdc-base:outages" open>/, "stays open when drawn again");
  base.outages = { notMeasured: "This chain has no outage reader." };
  assert.match(card(panel(d, "usdc-base"), 3), /<dt>Outages<\/dt><dd><span class="nm-cell"><b>Not measured<\/b><small>This chain has no outage reader\.<\/small>/);
});

test("incidents: none is one short line with the page; a list opens on demand; no page is never a clean record", () => {
  const d = data();
  const base = rail(d, "usdc-base"), tron = rail(d, "usdt-tron");
  base.incidents = { page: "https://status.base.org", day: "2026-12-09", list: [] };
  assert.match(card(panel(d, "usdc-base"), 3), /<dt>Incidents<\/dt><dd>none on <a href="https:\/\/status\.base\.org"[^>]*>status\.base\.org<\/a><\/dd>/);
  base.incidents.list = [{ day: "2026-12-05", title: "Withdrawal <delays>", link: "https://status.base.org/incidents/1" }, { day: "2026-11-02", title: "Delayed inclusion", link: "https://status.base.org/incidents/2" }];
  const c = card(panel(d, "usdc-base"), 3);
  assert.match(c, /<dt>Incidents<\/dt><dd><details class="more" data-more="usdc-base:incidents"><summary>2 on status\.base\.org<\/summary>[^]*class="out-list inc-list"[^]*Withdrawal &lt;delays&gt;[^]*<\/details><\/dd>/);
  tron.incidents = { noPage: true, checked: ["https://tron.network", "https://developers.tron.network"] };
  const t = card(panel(d, "usdt-tron"), 3);
  assert.match(t, /<dt>Incidents<\/dt><dd><details class="more" data-more="usdt-tron:incidents"><summary>No status page found: not a clean record<\/summary><p>This chain has no official status page, so its incidents are not listed\. Checked: <a[^>]*>tron\.network<\/a>, <a[^>]*>developers\.tron\.network<\/a>\.<\/p><\/details><\/dd>/);
  tron.incidents = { notMeasured: "Not in this data file." };
  assert.match(card(panel(d, "usdt-tron"), 3), /<dt>Incidents<\/dt><dd><span class="nm-cell"><b>Not measured<\/b>/);
  tron.incidents = { page: "https://status.example.org", notYet: true };
  assert.match(card(panel(d, "usdt-tron"), 3), /<dt>Incidents<\/dt><dd>Not read yet[^]*status\.example\.org/);
  tron.incidents = { page: "https://status.example.org", notRead: "HTTP 503", failedDay: "2026-12-09" };
  assert.match(card(panel(d, "usdt-tron"), 3), /<summary>Could not be read<\/summary>[^]*HTTP 503/);
  // the last good list keeps its day and how far back its feed reaches
  tron.incidents.last = { day: "2026-12-08", since: "2026-11-01", list: [{ day: "2026-12-05", title: "Delayed blocks", link: "https://status.example.org/i/1" }] };
  assert.match(card(panel(d, "usdt-tron"), 3), /Last read for 8 Dec 2026:[^]*Delayed blocks[^]*lists incidents back to 1 Nov 2026 only/);
});

// ── the Tron row ──
test("the Tron row says Full price once, and the share that paid less in a short line with the full sentence kept", () => {
  const r = row(railsTable(data(), { form: EXAMPLE }), "usdt-tron");
  assert.equal((r.match(/Full price/g) || []).length, 1);
  assert.match(r, new RegExp(`<small class="fp"><b>Full price</b> · <span title="${SAYS_LESS}" aria-hidden="true">92% paid less</span><span class="sr-only">: ${SAYS_LESS}</span></small>`));
  assert.match(r, /<td><span class="ce"><b>\$1\.90<\/b><\/span><small class="fp">/, "in the cost per transfer cell, which stays on a phone (#34)");
});

test("a panel is never drawn with the old long sections", () => {
  const p = panel(data(), "usdt-tron");
  assert.doesNotMatch(p, /class="final-note"/);
  assert.doesNotMatch(p, /Incidents on the chain's own status page/);
  assert.doesNotMatch(p, /Daily median cost per transfer/);
});
