// Issue #34: answer first. The top of the page ranks every rail by your monthly cost, next to
// the payout fields; the table under it is lighter (7 columns, only weak values marked); coin
// logos stand for USDT and USDC; the supply bar is its own section after the CCTP routes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { rankList, railsTable, metaLine, supplyBar } from "../site/render.js";
import { buildPageData } from "./publish.mjs";

const NOW = Date.parse("2026-12-10T03:30:00Z");
const RAILS = [
  { id: "usdc-base", chain: "Base", coin: "USDC", measuresNewWallet: true },
  { id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, burnPrice: true },
  { id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" },
  { id: "usdt-bnb", chain: "BNB Chain", coin: "USDT", measuresNewWallet: true },
];
const dayBack = (i) => new Date(Date.parse("2026-12-09") - i * 864e5).toISOString().slice(0, 10);
const history = Array.from({ length: 30 }, (_, i) => dayBack(i)).flatMap((day) => [
  { day, rail: "usdc-base", median: 0.0004, high: 0.001, transfers: 300, newWallet: 0.0007, newTransfers: 200 },
  { day, rail: "usdt-tron", median: 1.9, high: 1.9, transfers: 900, newWallet: 3.76, newTransfers: 210, stakedShare: 0.92 },
  { day, rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 },
  { day, rail: "usdt-bnb", median: 0.0008, high: 0.0017, transfers: 1000, newWallet: 0.0023, newTransfers: 100 },
]);
const supDay = (day) => ({ day, coins: { USDT: { total: 172e9, chains: { Ethereum: 65e9, Tron: 80e9, "BNB Chain": 9e9 } }, USDC: { total: 69e9, chains: { Base: 4e9, Hyperliquid: 5.6e9 } } } });
const data = () => buildPageData({ rails: RAILS, history, now: NOW, supplyHistory: [supDay("2026-11-09"), supDay("2026-12-09")] });
const FORM = { amount: 200, count: 5000, newPct: 20 };
const ranked = (html) => [...html.matchAll(/<li class="rk[^"]*" data-rail="([^"]+)"/g)].map((m) => m[1]);
const rk = (html, id) => html.match(new RegExp(`<li class="rk[^"]*" data-rail="${id}"[^]*?</li>`))[0];
const row = (html, id) => html.match(new RegExp(`<tr data-rail="${id}"[^]*?</tr>`))[0];
const page = () => readFile(new URL("../site/index.html", import.meta.url), "utf8");
const strip = (h) => h.replace(/<span class="sr-only">[^<]*<\/span>/g, "").replace(/<[^>]+>/g, " ");

// ── the ranking ──
test("the ranking lists every measured rail by your monthly cost, lowest first, with the lowest marked", () => {
  const html = rankList(data(), { form: FORM });
  // 4,000 x fee + 1,000 x new-wallet cost: Base $2.30, BNB $5.50, Tron $11,360; Ethereum has no new-wallet cost
  assert.deepEqual(ranked(html), ["usdc-base", "usdt-bnb", "usdt-tron", "usdt-ethereum"]);
  assert.match(rk(html, "usdc-base"), /<span class="n">1<\/span>/);
  assert.match(rk(html, "usdc-base"), /<span class="tag">Lowest<\/span>/);
  assert.equal((html.match(/class="tag">Lowest</g) || []).length, 1);
  assert.match(rk(html, "usdc-base"), /<b>\$2\.30<\/b>/);
  assert.match(rk(html, "usdc-base"), /under 0\.001% of the money sent/);
  assert.match(rk(html, "usdc-base"), /<span class="cb"/, "the monthly cost bar");
  assert.match(rk(html, "usdt-tron"), /<b>\$11,360\.00<\/b>/);
});

test("in the ranking a rail without a monthly cost is last, says Not measured with its reason and has no rank", () => {
  const e = rk(rankList(data(), { form: FORM }), "usdt-ethereum");
  assert.match(e, /<b>Not measured<\/b><small>The cost to a new wallet is not measured\./);
  assert.doesNotMatch(e, /<span class="n">\d/);
  assert.doesNotMatch(e, /\$0(\.0+)?</);
  assert.equal(ranked(rankList(data(), { form: { ...FORM, newPct: 0 } }))[2], "usdt-ethereum", "at 0% new wallets it has a monthly cost");
});

test("each ranked rail shows its time until final; a weak one is marked in words as well as colour", () => {
  const html = rankList(data(), { form: FORM });
  assert.match(rk(html, "usdc-base"), /<span class="rk-f weak"><span class="sr-only">Final in <\/span>about 17 min<span class="sr-only">, weak<\/span><\/span>/);
  assert.match(rk(html, "usdt-bnb"), /<span class="rk-f"><span class="sr-only">Final in <\/span>about 1\.1 s<\/span>/);
});

test("the Tron rank says Full price and the share that paid less, with the whole sentence on hover", () => {
  const t = rk(rankList(data(), { form: FORM }), "usdt-tron");
  assert.match(t, /<b>Full price<\/b> · <span title="92% of Tron transfers paid less with staked or rented energy" aria-hidden="true">92% paid less<\/span>/);
});

test("a form with a problem shows no amount in the ranking, only what to enter", () => {
  const html = rankList(data(), { form: { ...FORM, count: 0 } });
  assert.match(html, /No amount yet\.<\/b> Enter the number of payouts per month/);
  assert.doesNotMatch(html, /\$/);
});

test("the coin filter applies to the ranking too, and the bars keep one scale", () => {
  const all = rankList(data(), { form: FORM }), usdt = rankList(data(), { form: FORM, coin: "USDT" });
  assert.deepEqual(ranked(usdt), ["usdt-bnb", "usdt-tron", "usdt-ethereum"]);
  const bar = (h) => rk(h, "usdt-bnb").match(/<span class="cb[^"]*"[^>]*><span style="width:([\d.]+)%/)[1];
  assert.equal(bar(all), bar(usdt));
});

test("rails without a reader are named under the ranking with a Why button, not ranked", () => {
  const html = rankList(data(), { form: FORM });
  assert.ok(!ranked(html).includes("usdc-hyperliquid"));
  assert.match(html, /<div class="unm"><p>[^]*Hyperliquid[^]*<button type="button" class="why" data-why/);
  assert.match(rankList(data(), { form: FORM, why: true }), /<ul id="unm-why">/);
  assert.doesNotMatch(railsTable(data(), { form: FORM }), /class="unm"/, "said once, under the ranking");
});

test("a rail whose data is from an older day says so in the ranking", () => {
  const d = data();
  d.rails.find((r) => r.id === "usdt-bnb").lastDay = "2026-12-07";
  assert.match(rk(rankList(d, { form: FORM }), "usdt-bnb"), /<small class="old">Data from 7 Dec 2026<\/small>/);
  assert.doesNotMatch(rk(rankList(d, { form: FORM }), "usdc-base"), /Data from/);
});

// ── coin logos instead of the words ──
test("a rail is named with its coin logo; the coin's name stays for screen readers and on hover", () => {
  const d = data();
  for (const html of [rankList(d, { form: FORM }), [...railsTable(d, { form: FORM }).matchAll(/<tr data-rail[^]*?<\/tr>/g)].join("")]) {
    assert.match(html, /<span class="coin" title="USDC"><img class="ci" src="assets\/logos\/coins\/usdc\.webp" alt="" width="14" height="14"><span class="sr-only">USDC<\/span><\/span>/);
    assert.doesNotMatch(strip(html), /\bUSD[TC]\b/, "no visible USDT or USDC word next to a rail");
  }
});

// ── the lighter table ──
test("the table has seven columns: rail, per transfer, trend, to a new wallet, final in, outages, supply", () => {
  const html = railsTable(data(), { form: FORM });
  const heads = [...html.match(/<thead>[^]*?<\/thead>/)[0].matchAll(/<th scope="col"[^>]*>(?:<button[^>]*>)?([^<]+)/g)].map((m) => m[1]);
  assert.deepEqual(heads, ["Rail", "Per transfer", "30-day trend", "To a new wallet", "Final in", "Outages, 90 days", "Supply"]);
  assert.equal((row(html, "usdc-base").match(/<td/g) || []).length, 6);
  assert.match(html, /<td colspan="7">/);
});

test("only weak values carry a band word in the table, and that word opens the band lines", () => {
  const html = railsTable(data(), { form: FORM });
  for (const id of ["usdc-base", "usdt-bnb", "usdt-ethereum", "usdt-tron"]) {
    const r = row(html, id);
    assert.doesNotMatch(r, />(Good|Middle)<\/button>/, id);
  }
  assert.match(row(html, "usdc-base"), /about 17 min<\/b><button type="button" class="bd weak" data-band="final"[^>]*>Weak<\/button>/);
  assert.match(row(html, "usdt-ethereum"), /<b>\$0\.030<\/b>(?!<button)/, "a middle cost has no word");
});

test("outages with none in 90 days read 'none in 90 days', with no band word", () => {
  const d = data();
  d.rails.find((r) => r.id === "usdc-base").outages = { days90: { minutes: 0, count: 0, daysRead: 90, band: "good", label: "Good" }, days30: { minutes: 0, count: 0, daysRead: 30 }, strip: [], list: [] };
  const r = row(railsTable(d, { form: FORM }), "usdc-base");
  assert.match(r, /none in 90 days/);
  assert.doesNotMatch(r, /0 min/);
});

test("the cost per transfer card holds the high fee and the transfers measured", () => {
  const html = railsTable(data(), { form: FORM, open: "usdt-bnb" });
  const card = html.match(/<section class="rail-card" aria-labelledby="c-usdt-bnb-trend">[^]*?<\/section>/)[0];
  assert.match(card, /<dt>1 in 10 pay more than<\/dt><dd>\$0\.0017/);
  assert.match(card, /<dt>Transfers measured on 9 Dec 2026<\/dt><dd>1,100<\/dd>/);
});

test("the monthly cost card gives the total for the open rail", () => {
  const html = railsTable(data(), { form: FORM, open: "usdc-base" });
  assert.match(html, /aria-labelledby="c-usdc-base-cost">[^]*?<p class="card-big"><b>\$2\.30<\/b><span class="per">a month<\/span><\/p>/);
});

test("the supply bar is not in the table", () => {
  assert.doesNotMatch(railsTable(data(), { form: FORM }), /class="sb"/);
  assert.match(supplyBar(data()), /<div class="sb">/);
});

// ── the meta line ──
test("one meta line says what the data covers", () => {
  const line = metaLine(data());
  assert.equal(line, "4 of 5 rails measured · fees are 30-day medians in US dollars · 3,110 transfers measured that day · read once a day at 03:17 UTC · a rail is one coin on one chain");
});

// ── the page ──
test("the top holds the labelled payout fields and the ranking; the stats block and logo row are gone", async () => {
  const html = await page();
  const hero = html.match(/<div class="tool-hero af">[^]*?<\/main>/)[0];
  const copy = hero.slice(0, hero.indexOf('id="panel"'));
  assert.match(copy, /<form class="pf"/, "the fields are in the left column");
  for (const [id, label] of [["f-amount", "Average payout"], ["f-count", "Payouts per month"], ["f-new", "Going to new wallets"]]) {
    assert.match(copy, new RegExp(`<label[^>]*>(?:<span[^>]*>)+${label}[^]*?id="${id}"`), id);
  }
  assert.match(copy, /id="f-new"[^>]*aria-describedby="f-new-hint"/);
  assert.match(copy, /id="f-new-hint"[^>]*>A new wallet holds none of the coin yet, so paying it costs more\./);
  assert.match(copy, /What you enter stays in this page: it is not sent or saved\./);
  assert.match(html, /<section class="sum-panel rank" id="panel" aria-labelledby="pay-h">[^]*Your monthly cost, lowest first/);
  assert.doesNotMatch(html, /data-stats|data-chains|sum-grid|I send/);
  assert.match(html, /<p class="meta" data-meta>/);
});

test("the sections run: compare the rails, moving USDC between chains, then where USDT and USDC sit", async () => {
  const html = await page();
  const at = (s) => { const i = html.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at('id="cmp-h">Compare the rails') < at('id="cctp-h"'));
  assert.ok(at('id="cctp-h"') < at('id="sup-h">Where USDT and USDC sit'));
  assert.ok(at('id="sup-h"') < at('id="supply"'));
  assert.match(html, /<p class="cmp-key">/);
});

test("the coin filter is next to the ranking and next to the table", async () => {
  const html = await page();
  assert.equal((html.match(/data-coin="USDT"/g) || []).length, 2);
});
