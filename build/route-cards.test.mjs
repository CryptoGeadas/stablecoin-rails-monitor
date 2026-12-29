// Issue #32: an open CCTP route shows three cards (Fast, Standard, Transfers in the last N days),
// like the rail panels (#31), and the intro over the grid is one lead line plus the fast capacity chip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { cctpSection } from "../site/render.js";
import { buildPageData } from "./publish.mjs";

const NOW = Date.parse("2026-12-10T03:30:00Z");
const ccLine = (n, secs, fee) => ({ sent: n, times: Array(n).fill(secs), fees: Array(n).fill(fee) });
const ccRow = (fast, standard, base = {}) => {
  const routes = Object.fromEntries(["Arbitrum", "Base", "Solana"].map((to) => [to, to === "Base" ? { fast, standard, details: 50, delays: { insufficient_fee: 2 }, ...base } : { fast: ccLine(0, 0, 0), standard: ccLine(0, 0, 0), details: 0, delays: {} }]));
  return { day: "2026-12-09", source: "Ethereum", windows: 1, seconds: 86400, burns: { routes: fast.sent + standard.sent, other: 3 }, chosen: 50, notTimed: { notArrived: 50 - fast.times.length - standard.times.length, notReadable: 0 }, routes };
};
const dataOf = (row) => buildPageData({ rails: [], history: [], cctpHistory: [row], now: NOW });
const panelOf = (row) => {
  const d = dataOf(row);
  const i = d.cctp.routes.findIndex((r) => r.from === "Ethereum" && r.to === "Base");
  const html = cctpSection(d, i);
  return html.slice(html.indexOf('id="route-detail"'));
};
const card = (p, title) => {
  const m = p.match(new RegExp(`<section class="rail-card"[^>]*><h3 class="card-h"[^>]*>${title}</h3>[^]*?</section>`));
  assert.ok(m, `no card "${title}"`);
  return m[0];
};
const plain = (s) => s.replace(/ style="[^"]*"/g, "");
// 120 sent, 50 checked with Circle: 30 fast and 20 standard timed, 2 delayed
const FULL = ccRow({ ...ccLine(30, 25, 0.0001), sent: 90 }, { ...ccLine(20, 1128, 0), sent: 30 });

test("an open route shows three cards in this order: Fast, Standard, Transfers in the last 7 days", () => {
  const p = panelOf(FULL);
  const titles = [...p.matchAll(/<h3 class="card-h"[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1]);
  assert.deepEqual(titles, ["Fast", "Standard", "Transfers, last 7 days"]);
  assert.match(p, /<p class="rd-h">[^]*?<b>Ethereum<\/b> to [^]*?<b>Base<\/b><\/p>\s*<div class="cards">/);
  // each card names itself for screen readers, with ids that are unique on the page
  const ids = [...p.matchAll(/<section class="rail-card" aria-labelledby="([^"]+)"><h3 class="card-h" id="\1">/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, 3);
});

test("Fast and Standard each show the median time with its band, 1 in 10 slower than the 90th percentile, and the fee", () => {
  const p = panelOf(FULL);
  const fast = card(p, "Fast"), std = card(p, "Standard");
  assert.match(fast, /<p class="card-big"><b>25 s<\/b><button type="button" class="bd good" data-band="cctp"[^>]*>Good<\/button><\/p>/);
  assert.match(fast, /<li title="90th percentile">1 in 10 slower than 25 s<\/li>/);
  assert.match(fast, /<li>Fee 0\.010%<\/li>/);
  assert.match(std, /<p class="card-big"><b>18 min 48 s<\/b><button type="button" class="bd weak" data-band="cctp"[^>]*>Weak<\/button><\/p>/);
  assert.match(std, /<li title="90th percentile">1 in 10 slower than 18 min 48 s<\/li>/);
  assert.match(std, /<li>No fee<\/li>/);
  assert.doesNotMatch(fast + std, /checked|timed transfer/, "the counts are in the Transfers card, once");
});

test("the Transfers card: one split bar of fast and standard, the counts, the delays and a How? link", () => {
  const t = card(panelOf(FULL), "Transfers, last 7 days");
  assert.match(t, /<span class="split" aria-hidden="true"><span class="sp-f" style="width:60\.0%"><\/span><span class="sp-s" style="width:40\.0%"><\/span><\/span>/);
  assert.match(t, /<dt><i class="sp-f"><\/i>Fast<\/dt><dd>30 \(60%\)<\/dd><dt><i class="sp-s"><\/i>Standard<\/dt><dd>20 \(40%\)<\/dd>/);
  assert.match(t, /<p class="card-s">120 read on 1 of the 7 days · 50 checked with Circle<\/p>/);
  assert.match(t, /<p class="card-s">Delayed: 2 of the 50 checked \(4%\): fee set too low for a fast transfer <a href="\.\/methodology\.html#cctp">How\?<\/a><\/p>/);
  assert.match(t, /<a href="\.\/methodology\.html#cctp">How\?<\/a>/);
});

test("checked transfers that were not timed show as the rest of the bar and say so", () => {
  // 50 checked, 30 fast and 15 standard timed: 5 not timed
  const t = card(panelOf(ccRow({ ...ccLine(30, 25, 0.0001), sent: 90 }, { ...ccLine(15, 1128, 0), sent: 30 })), "Transfers, last 7 days");
  assert.match(t, /<span class="sp-f" style="width:60\.0%"><\/span><span class="sp-s" style="width:30\.0%"><\/span>/);
  assert.match(t, /120 read on 1 of the 7 days · 50 checked with Circle, 5 not timed<\/p>/);
});

test("too few to time, a 90th percentile not reached and a missing Circle check say Not measured with a reason, never 0 or none", () => {
  const few = panelOf(ccRow({ ...ccLine(9, 25, 0.0001), sent: 30 }, { ...ccLine(12, 1128, 0), sent: 20 }));
  const fast = card(few, "Fast");
  assert.match(fast, /<p class="card-big nm"><b>Too few to time<\/b><\/p><p class="card-s">9 of the 50 checked \(18%\); 10 needed<\/p>/);
  assert.match(card(few, "Standard"), /<li title="90th percentile">Slowest 1 in 10: Not measured\. Needs 20 timed transfers<\/li>/);
  // Circle's details not read on the route: no bar, the lines count timed transfers, the delays are not measured
  const row = ccRow({ ...ccLine(12, 25, 0.0001), sent: 30 }, { ...ccLine(12, 1128, 0), sent: 24 });
  for (const x of Object.values(row.routes)) { delete x.details; delete x.delays; }
  const t = card(panelOf(row), "Transfers, last 7 days");
  assert.doesNotMatch(t, /class="split"/);
  assert.match(t, /<dt>Fast<\/dt><dd>12 timed<\/dd><dt>Standard<\/dt><dd>12 timed<\/dd>/);
  assert.match(t, /<p class="card-s">54 read on 1 of the 7 days · Checked with Circle: Not measured\. [^<]+<\/p>/);
  assert.match(t, /<p class="card-s">Delayed: Not measured\. [^<]+<a href="\.\/methodology\.html#cctp">How\?<\/a><\/p>/);
  for (const html of [few, panelOf(row)]) assert.doesNotMatch(plain(html), /\b0%|\bnone\b|\(0\)/i);
});

test("a route with nothing to show says Not measured in place of the cards", () => {
  const d = dataOf(FULL);
  const i = d.cctp.routes.findIndex((r) => r.notMeasured);
  assert.ok(i >= 0);
  const p = cctpSection(d, i).split('id="route-detail"')[1];
  assert.match(p, /Not measured/);
  assert.doesNotMatch(p, /class="cards"/);
});

test("over the grid: the fast capacity as one chip, the 'may not fit' note on hover and for screen readers, no fee line", () => {
  const cap = (capacityHistory) => cctpSection(buildPageData({ rails: [], history: [], capacityHistory, now: Date.parse("2026-12-15T04:00:00Z") }));
  const row = (day, usdc) => ({ day, usdc, at: `${day}T03:20:00.000Z` });
  const html = cap([row("2026-12-15", 53_853_810.05)]);
  const top = html.slice(0, html.indexOf('<div class="grid-wrap">'));
  assert.match(top, /^<p class="cctp-cap"><span class="cap-chip" title="[^"]*A fast transfer larger than this may not fit\.">Fast capacity <b>53\.8 million USDC<\/b> · read 15 Dec 2026, 03:20 UTC<span class="sr-only">\. [^<]*may not fit\.<\/span><\/span><\/p>\s*$/);
  assert.doesNotMatch(top, /cctp-key|fee|Each square/i);
  assert.match(cap([row("2026-12-15", 0)]), /Fast capacity <b>None left<\/b> · read 15 Dec 2026, 03:20 UTC/);
  assert.match(cap([row("2026-12-14", 53_853_810.05)]), /Fast capacity <b>Not measured<\/b> · not read on 15 Dec 2026 · last read 53\.8 million USDC on 14 Dec 2026/);
  const never = cap([]);
  assert.match(never, /Fast capacity <b>Not measured<\/b> · not read on 15 Dec 2026/);
  assert.doesNotMatch(never, /last read|0 USDC|million/);
});

test("the section's lead line is one line that says how to read a square", async () => {
  const page = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  assert.match(page, /<h2 id="cctp-h">Moving USDC between chains<\/h2>\s*<p class="lede">Real USDC moves by Circle's CCTP, last 7 days\. Each square: the fast time on top, the standard one below\. Open one for more\.<\/p>/);
});

test("the route cards stack at phone width like the rail cards, and the route panel has no box around them", async () => {
  const css = await readFile(new URL("../site/styles.css", import.meta.url), "utf8");
  assert.match(css, /@media[^{]*max-width[^{]*\{[^]*?\.cards \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(css, /\.rd \{ margin-top: 14px; \}/);
  assert.doesNotMatch(css, /\.rd dl \{/, "the old figures list is gone");
});

// Issue #33: card titles read as headings, one style for every card
test("card titles are 15 px, medium weight, in the main text colour, with one rule for every card", async () => {
  const css = await readFile(new URL("../site/styles.css", import.meta.url), "utf8");
  const rules = css.match(/^\.card-h \{[^}]*\}/gm);
  assert.equal(rules.length, 1);
  assert.match(rules[0], /color: var\(--fg\);/);
  assert.match(rules[0], /font-size: 15px;/);
  assert.match(rules[0], /font-weight: 500;/);
  assert.doesNotMatch(css.replace(rules[0], ""), /\.card-h\b/, "no other rule changes a card title");
});
