// Issue #30: fewer weak spots. Tron's full price says that most senders pay less and gets no band,
// the top panel names its sources, an estimate is a solid bar, the rail panels hold no figure the row
// already shows, the CCTP route panels use one total, the transfer count holds every plain transfer
// read, and the time until final has one format for every chain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { railsTable, payoutPanel } from "../site/render.js";
import { buildPageData } from "./publish.mjs";

const NOW = Date.parse("2026-12-10T03:30:00Z");
const RAILS = [
  { id: "usdc-base", chain: "Base", coin: "USDC", measuresNewWallet: true },
  { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, newWalletEst: true, burnPrice: true },
];
const dayBack = (i) => new Date(Date.parse("2026-12-09") - i * 864e5).toISOString().slice(0, 10);
const history = (days = 30, tron = {}) => Array.from({ length: days }, (_, i) => dayBack(i)).flatMap((day) => [
  { day, rail: "usdc-base", median: 0.0004, high: 0.001, transfers: 300, newWallet: 0.0007, newTransfers: 200 },
  { day, rail: "usdt-tron", median: 1.9, high: 1.9, transfers: 900, newWallet: 3.76, newTransfers: 210, stakedShare: 0.92, ...tron },
]);
const supplyRow = (day) => ({ day, coins: { USDT: { total: 200e9, chains: { Tron: 80e9 } }, USDC: { total: 100e9, chains: { Base: 4e9 } } } });
const data = (opts = {}) => buildPageData({ rails: RAILS, history: history(30, opts.tron), supplyHistory: [supplyRow("2026-12-09")], now: NOW });
const row = (html, id) => html.match(new RegExp(`<tr data-rail="${id}"[^]*?</tr>`))[0];
const EXAMPLE = { amount: 200, count: 5000, newPct: 20 };
const SAYS_LESS = "92% of Tron transfers paid less with staked or rented energy";

// ── 1. Tron: the full price is not what most senders pay ──
test("Tron's full price gets no band and no tag; the other rails keep theirs", () => {
  const d = data();
  const tron = d.rails.find((r) => r.id === "usdt-tron"), base = d.rails.find((r) => r.id === "usdc-base");
  assert.equal(tron.cost.usd, 1.9);
  assert.equal(tron.cost.band, undefined, "no band in the data file either");
  assert.equal(tron.cost.label, undefined);
  assert.equal(tron.cost.fullPrice, true);
  assert.equal(base.cost.band, "good");
  assert.ok(!tron.best.includes("cost"));
});

test("the Tron row says Full price and that most senders paid less, with no band button for its cost", () => {
  const html = row(railsTable(data(), { form: EXAMPLE }), "usdt-tron");
  assert.doesNotMatch(html, /data-band="cost"/, "no cost band in the row");
  assert.match(html, /<td class="hs"><span class="ce"><b>\$1\.90<\/b><\/span><\/td>/, "Full price once, under the monthly cost (#31)");
  assert.match(html, new RegExp(`<small class="fp"><b>Full price</b> · <span title="${SAYS_LESS}" aria-hidden="true">92% paid less</span>`), "under the monthly cost");
  // other rails keep the band
  assert.match(row(railsTable(data(), { form: EXAMPLE }), "usdc-base"), /data-band="cost"/);
});

test("the Highest line on Tron says that most senders paid less", () => {
  const html = payoutPanel(data(), EXAMPLE);
  assert.match(html, /<p class="res-hi"><span class="res-k">Highest<\/span>[^]*?on Tron USDT, full price[^]*?<\/p>/);
  assert.match(html.match(/<p class="res-hi">[^]*?<\/p>/)[0], new RegExp(`<small class="fp">${SAYS_LESS}\\.</small>`));
  assert.doesNotMatch(html.match(/<div class="res-top">[^]*?<\/div>/)[0], /staked or rented/, "not under the lowest (Base)");
});

test("a share that was not measured says so, never a made-up share", () => {
  const html = payoutPanel(data({ tron: { stakedShare: undefined, transfers: 5 } }), EXAMPLE);
  assert.match(html, /Senders with staked or rented energy pay less; the share that did was not measured\./);
  assert.doesNotMatch(html, /\d+% of Tron transfers/);
});

// ── 2. the top panel names its sources ──
test("the top panel says that figures not from transfers and blocks name their source", async () => {
  const page = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  assert.match(page, /Every number comes from real transfers and blocks, or names its source\./);
  assert.doesNotMatch(page, /real transfers and blocks\.<\/div>/);
});

// ── 3. an estimate is a solid bar ──
test("an estimate's cost bar is solid, never striped", async () => {
  const css = await readFile(new URL("../site/styles.css", import.meta.url), "utf8");
  const rule = css.match(/\.cb\.est > span \{[^}]*\}/)?.[0];
  assert.ok(rule, "the estimate bar has its own colour");
  assert.doesNotMatch(rule, /gradient/);
});

// ── 4. lighter rail panels ──
const panel = (d, id) => { const h = railsTable(d, { open: id, form: EXAMPLE }), from = h.indexOf(`<tr class="detail" id="detail-${id}">`), to = h.indexOf("<tr data-rail=", from); return h.slice(from, to < 0 ? undefined : to); };
// what the panel shows on a wide screen: everything outside the phone-only block
const wide = (html) => html.replace(/<dl class="pho">[^]*?<\/dl>/, "");

const clean90 = () => ({ days90: { minutes: 0, count: 0, daysRead: 90, band: "good", label: "Good" }, days30: { minutes: 0, count: 0, daysRead: 30 }, strip: Array.from({ length: 90 }, (_, i) => ({ day: dayBack(i), state: "clear", minutes: 0 })), list: [] });
test("a wide panel holds no figure the row already shows; the phone-only block has the hidden columns", () => {
  const d = data();
  d.rails.find((r) => r.id === "usdc-base").outages = clean90();
  const p = panel(d, "usdc-base");
  for (const gone of ["Cost per transfer", "High fee", "Cost to a new wallet", "Supply", "Transfers measured", "Time until final, from chain rules", "Time between blocks", "Median on", "Minutes without new blocks, 30 days", "Minutes without new blocks, 90 days"]) {
    assert.ok(!wide(p).includes(`<dt>${gone}`), `${gone} is not in the wide panel`);
  }
  assert.match(wide(p), /to wallets that hold USDC<\/dt>/, "the monthly cost split stays");
  // a phone hides those columns, so their figures are in the panel at phone width only
  const pho = p.match(/<dl class="pho">[^]*?<\/dl>/)[0];
  for (const kept of ["High fee, 1 in 10 pays more", "Cost to a new wallet", "Supply", "Transfers measured"]) assert.ok(pho.includes(`<dt>${kept}`), `${kept} at phone width`);
  assert.match(wide(p), /<dt>Outages<\/dt><dd>none in 90 days<\/dd>/, "outages are in the reliability card at every width (#31)");
  assert.doesNotMatch(pho, /<dt>(Cost per transfer|Time until final)/, "a phone row shows these already");
});

test("the phone-only block shows only at phone width", async () => {
  const css = await readFile(new URL("../site/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.detail \.pho \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 720px\) \{[^]*?\.detail \.pho \{ display: grid;/);
});

test("with no outage and no incident, each is one short line (#31 cards)", () => {
  const d = data();
  const base = d.rails.find((r) => r.id === "usdc-base");
  base.outages = clean90();
  base.incidents = { page: "https://status.base.org", day: "2026-12-09", list: [] };
  const p = panel(d, "usdc-base");
  assert.match(p, /<dt>Outages<\/dt><dd>none in 90 days<\/dd>/);
  assert.doesNotMatch(p, /class="strip"/, "no strip of 90 clear days");
  assert.match(p, /<dt>Incidents<\/dt><dd>none on <a href="https:\/\/status\.base\.org"[^>]*>status\.base\.org<\/a><\/dd>/);
  // some days not read: says how many were read, never "none" for all 90
  base.outages.days90.daysRead = 60; delete base.outages.days90.band;
  assert.match(panel(d, "usdc-base"), /<dd>none on the 60 of 90 days read<\/dd>/);
  // an outage keeps the strip and the list, on demand
  base.outages.days90 = { minutes: 6, count: 1, daysRead: 90, band: "middle", label: "Middle" };
  base.outages.strip[3] = { day: dayBack(3), state: "outage", minutes: 6 };
  base.outages.list = [{ day: dayBack(3), start: "04:10 UTC", minutes: 6 }];
  assert.match(panel(d, "usdc-base"), /<details class="more"[^>]*>[^]*class="strip"[^]*class="out-list"/);
});

test("no status page still says it is not a clean record", () => {
  const d = data();
  d.rails.find((r) => r.id === "usdt-tron").incidents = { noPage: true, checked: ["https://tron.network", "https://developers.tron.network"] };
  const p = panel(d, "usdt-tron");
  assert.match(p, /<summary>No status page found: not a clean record<\/summary><p>This chain has no official status page, so its incidents are not listed\. Checked: /);
});

test("on Tron the full-price note is in the monthly cost card, without the share the row gives", () => {
  const p = panel(data(), "usdt-tron");
  assert.match(p, /<section class="rail-card"[^>]*><h3[^>]*>Your monthly cost<\/h3>[^]*?<p class="card-s fp-note"><b>Full price:<\/b> /);
  assert.doesNotMatch(p.replace(/ style="[^"]*"/g, ""), /92%/, "the share is in the row, not again in the panel");
});

// ── 5. one total in a CCTP route's panel ──
import { cctpSection } from "../site/render.js";
const ccLine = (n, secs, fee) => ({ sent: n, times: Array(n).fill(secs), fees: Array(n).fill(fee) });
const ccRow = (fast, standard, extra = {}) => {
  const routes = Object.fromEntries(["Arbitrum", "Base", "Solana"].map((to) => [to, to === "Base" ? { fast, standard, details: 50, delays: { insufficient_fee: 2 } } : { fast: ccLine(0, 0, 0), standard: ccLine(0, 0, 0), details: 0, delays: {} }]));
  return { day: "2026-12-09", source: "Ethereum", windows: 1, seconds: 86400, burns: { routes: fast.sent + standard.sent, other: 3 }, chosen: 50, notTimed: { notArrived: 50 - fast.times.length - standard.times.length, notReadable: 0 }, routes, ...extra };
};
const routePanel = (row) => {
  const d = buildPageData({ rails: [], history: [], cctpHistory: [row], now: NOW });
  const i = d.cctp.routes.findIndex((r) => r.from === "Ethereum" && r.to === "Base");
  const html = cctpSection(d, i);
  return html.slice(html.indexOf('id="route-detail"'));
};

test("a route's panel has one total: the transfers read and the ones checked with Circle; every share is of the checked", () => {
  // 120 sent on the chain, 50 checked with Circle: 30 fast and 20 standard timed, 2 delayed
  const fast = { ...ccLine(30, 25, 0.0001), sent: 90 }, standard = { ...ccLine(20, 1128, 0), sent: 30 };
  const p = routePanel(ccRow(fast, standard));
  assert.match(p, /<p class="rd-n">120 transfers read in the last 7 days \(1 day read\), 50 checked with Circle\.<\/p>/);
  assert.match(p, /<dt>Fast<\/dt><dd><span class="ce"><b>25 s<\/b>[^]*?<\/span><small>30 of the 50 checked \(60%\) · 90th percentile 25 s · median fee 0\.010%<\/small>/);
  assert.match(p, /<dt>Standard<\/dt><dd>[^]*?<small>20 of the 50 checked \(40%\) · 90th percentile 18 min 48 s · no fee<\/small>/);
  assert.match(p, /<dt>Delayed<\/dt><dd>2 of the 50 checked \(4%\): fee set too low for a fast transfer<\/dd>/);
  assert.doesNotMatch(p, /Sent as fast|timed transfers in the last/, "no second total");
});

test("too few to time and a missing Circle check still say what they are, never a share of nothing", () => {
  const few = routePanel(ccRow({ ...ccLine(9, 25, 0.0001), sent: 30 }, { ...ccLine(20, 1128, 0), sent: 20 }));
  assert.match(few, /<dt>Fast<\/dt><dd><small>Too few transfers to time: 9 of the 50 checked \(18%\); 10 needed<\/small>/);
  // Circle's details not read on the route: the lines count timed transfers, the delays are not measured
  const row = ccRow({ ...ccLine(12, 25, 0.0001), sent: 30 }, { ...ccLine(12, 1128, 0), sent: 24 });
  for (const x of Object.values(row.routes)) { delete x.details; delete x.delays; } // a row read before they were kept
  const p = routePanel(row);
  assert.match(p, /<p class="rd-n">54 transfers read in the last 7 days \(1 day read\)\. Checked with Circle: Not measured\. /);
  assert.match(p, /<small>12 timed transfers · 90th percentile needs 20 timed transfers · median fee 0\.010%<\/small>/);
  assert.match(p, /<dt>Delayed<\/dt><dd>Not measured\. /);
});

// ── 6. every plain transfer read is counted ──
test("transfers measured counts transfers to new wallets too", () => {
  const d = data();
  assert.equal(d.rails.find((r) => r.id === "usdc-base").transfers, 500, "300 to wallets that hold the coin + 200 to new wallets");
  assert.equal(d.rails.find((r) => r.id === "usdt-tron").transfers, 1110);
  // a reader that does not split them gives one count
  const one = buildPageData({ rails: [{ id: "usdt-bnb", chain: "BNB Chain", coin: "USDT" }], history: [{ day: "2026-12-09", rail: "usdt-bnb", median: 0.01, high: 0.02, transfers: 400 }], now: NOW });
  assert.equal(one.rails[0].transfers, 400);
});

test("the methodology says the count holds transfers to new wallets", async () => {
  const page = await readFile(new URL("../site/methodology.html", import.meta.url), "utf8");
  assert.match(page, /<th scope="row">Transfers measured<\/th><td>The number of plain transfers in the samples of the last day, to wallets that hold the coin and to new wallets\.<\/td>/);
});

// ── 7. time until final: one format, rechecked rules ──
import { FINALITY, finalText, finalBand, FINAL_CHECKED } from "./finality.mjs";

test("every chain's time until final reads as about N s or about N min", () => {
  assert.equal(finalText({ seconds: 0.15 }), "about 0.15 s");
  assert.equal(finalText({ seconds: 1.125 }), "about 1.1 s");
  assert.equal(finalText({ seconds: 57 }), "about 57 s");
  assert.equal(finalText({ seconds: 900 }), "about 15 min");
  for (const [chain, f] of Object.entries(FINALITY)) {
    assert.equal(f.over, undefined, `${chain}: a figure, not "over"`);
    assert.match(finalText(f), /^about \d+(\.\d+)? (s|min)$/, chain);
  }
});

test("the rules as checked on the chains' docs: Ethereum about 15 min, Solana with Alpenglow, the rollups the same way", () => {
  assert.equal(FINAL_CHECKED, "2026-12-29");
  assert.equal(FINALITY.Ethereum.seconds, 900);
  assert.equal(FINALITY.Solana.seconds, 0.15);
  assert.match(FINALITY.Solana.rule, /^Since Alpenglow went live on 21 October 2026, /);
  assert.match(FINALITY.Solana.source, /^https:\/\/solana\.com\//);
  assert.equal(finalBand(FINALITY.Solana), "good");
  // Base and Arbitrum: the batch wait plus Ethereum's 15 minutes, in the same words
  const shape = /^A transaction is final once its batch is posted to Ethereum, usually after about (\d+) minutes?, and that Ethereum block is final, about 15 minutes later: about (\d+) minutes in all\./;
  for (const chain of ["Base", "Arbitrum"]) {
    const [, wait, all] = FINALITY[chain].rule.match(shape) ?? assert.fail(`${chain}: ${FINALITY[chain].rule}`);
    assert.equal(Number(all), Number(wait) + 15, chain);
    assert.equal(FINALITY[chain].seconds, Number(all) * 60, chain);
    assert.equal(finalText(FINALITY[chain]), `about ${all} min`);
  }
});

test("the methodology lists each chain's rule as the page gives it, with the day it was checked", async () => {
  const page = await readFile(new URL("../site/methodology.html", import.meta.url), "utf8");
  assert.match(page, /Checked against each chain's own documentation on 29 Dec 2026\./);
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  for (const [chain, f] of Object.entries(FINALITY)) {
    const row = `<tr id="final-${chain.toLowerCase().replace(/\s+/g, "-")}"><th scope="row">${chain}</th><td>${finalText(f)}</td><td>${esc(f.rule)} <a href="${f.source}" rel="noopener" target="_blank">Source</a></td></tr>`;
    assert.ok(page.includes(row), `${chain} row:\n${row}`);
  }
  assert.doesNotMatch(page, /Base works the same way: about 20 minutes/);
});

// ---- 3. the Tron new-wallet rule, checked against receiver balances ----
test("the methodology gives the Tron balance check and its count, and the Tron reader is no longer est. (#30)", async () => {
  const html = await readFile(new URL("../site/methodology.html", import.meta.url), "utf8");
  assert.match(html, /This rule was checked against real wallet balances on 29 Dec 2026: of 57 transfers checked \(30 flagged new, 27 not\), all 57 were classed correctly\./);
  assert.doesNotMatch(html, /has not been checked against wallet balances/);
  const src = await readFile(new URL("./readers/tron.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /newWalletEst: true/);
});
