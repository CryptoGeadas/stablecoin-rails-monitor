// Issue #26: a more visual page. Logos, one-line rows, a monthly cost bar on a ×10 scale, a 30-day
// trend line, the supply bar over the table, the lowest cost large in the side card and the CCTP
// routes as a grid. Unknown stays unknown in each of them.
// Issue #28: a logo for every chain and for the USDT and USDC coins, as local files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  CHAIN_LOGOS, COIN_LOGOS, chainLogo, coinLogo, chainStack, costScale, barShare, trendCell, supplyBar, railsTable, payoutPanel, cctpSection,
} from "../site/render.js";
import { buildPageData } from "./publish.mjs";

const NOW = Date.parse("2026-12-10T03:30:00Z");
const RAILS = [
  { id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" },
  { id: "usdc-base", chain: "Base", coin: "USDC" },
  { id: "usdt-tron", chain: "Tron", coin: "USDT" },
];
const dayBack = (i) => new Date(Date.parse("2026-12-09") - i * 864e5).toISOString().slice(0, 10);
const history = (days, skip = () => false) => Array.from({ length: days }, (_, i) => dayBack(i)).filter((d) => !skip(d)).flatMap((day) => [
  { day, rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 },
  { day, rail: "usdc-base", median: 0.0004, high: 0.0007, transfers: 300 },
  { day, rail: "usdt-tron", median: 1.9, high: 2.1, transfers: 900 },
]);
const supplyRow = (day) => ({ day, coins: { USDT: { total: 200e9, chains: { Ethereum: 60e9, Tron: 80e9 } }, USDC: { total: 100e9, chains: { Base: 4e9, Hyperliquid: 5.6e9 } } } });
const NO_NEW = { amount: 200, count: 5000, newPct: 0 }; // the fixture has no new-wallet cost
const data = (days = 30, opts = {}) => buildPageData({ rails: RAILS, history: history(days, opts.skip), supplyHistory: opts.supply === false ? [] : [supplyRow("2026-12-09")], now: NOW, ...opts.extra });

// ── logos ──
// A logo file is a real WebP image, 48 by 48 pixels and small (the page loads every one of them).
async function webp48(path) {
  const b = await readFile(fileURLToPath(new URL(path, import.meta.url)));
  assert.equal(b.toString("latin1", 0, 4), "RIFF", path);
  assert.equal(b.toString("latin1", 8, 12), "WEBP", path);
  assert.ok(b.length < 8192, `${path} is ${b.length} bytes`);
  const kind = b.toString("latin1", 12, 16);
  let w, h;
  if (kind === "VP8L") { const v = b.readUInt32LE(21); w = (v & 0x3fff) + 1; h = ((v >> 14) & 0x3fff) + 1; }
  else if (kind === "VP8X") { w = b.readUIntLE(24, 3) + 1; h = b.readUIntLE(27, 3) + 1; }
  else if (kind === "VP8 ") { w = b.readUInt16LE(26) & 0x3fff; h = b.readUInt16LE(28) & 0x3fff; }
  assert.deepEqual([w, h], [48, 48], path);
}

test("every logo the page uses is a small 48 px image on disk; any other chain gets a lettered tile", async () => {
  for (const f of Object.values(CHAIN_LOGOS)) await webp48(`../site/assets/logos/chains/${f}.webp`);
  for (const f of Object.values(COIN_LOGOS)) await webp48(`../site/assets/logos/coins/${f}.webp`);
  for (const c of ["Ethereum", "Base", "Arbitrum", "Solana", "BNB Chain", "Tron", "Hyperliquid", "Arc"]) assert.ok(CHAIN_LOGOS[c], `${c} has a logo`);
  assert.match(chainLogo("Base"), /<img src="assets\/logos\/chains\/base\.webp" alt=""/);
  assert.match(chainLogo("BNB Chain"), /<img src="assets\/logos\/chains\/bnb\.webp" alt=""/);
  assert.equal(chainLogo("Polygon"), `<span class="lg lt" aria-hidden="true">P</span>`);
  assert.match(chainLogo("<x>"), /lt" aria-hidden="true">&lt;</, "a name is escaped");
});

test("each rail row starts with its chain's logo or tile; the side card stacks the measured chains, most supply first", () => {
  const d = data();
  const html = railsTable(d);
  for (const r of RAILS) assert.match(html, new RegExp(`data-rail="${r.id}"[^]*?<span class="rn"><span class="lg[^"]*" aria-hidden="true">`));
  const stack = chainStack(d);
  assert.match(stack, /aria-label="Chains measured: Tron, Ethereum, Base"/);
  assert.match(stack, /3 chains · <img class="ci" src="assets\/logos\/coins\/usdt\.webp" alt="" width="14" height="14">USDT and <img class="ci" src="assets\/logos\/coins\/usdc\.webp"[^>]*>USDC<\/span>$/);
  assert.doesNotMatch(stack, /Hyperliquid/, "a rail without a reader is not a measured chain");
  assert.equal(chainStack({ rails: [] }), "");
});

test("each row's coin label has the coin's logo; a coin without a logo file has none", () => {
  const html = railsTable(data());
  assert.match(html, /data-rail="usdt-tron"[^]*?<span class="coin"><img class="ci" src="assets\/logos\/coins\/usdt\.webp" alt="" width="14" height="14">USDT<\/span>/);
  assert.match(html, /data-rail="usdc-base"[^]*?<span class="coin"><img class="ci" src="assets\/logos\/coins\/usdc\.webp" alt=""[^>]*>USDC<\/span>/);
  assert.equal(coinLogo("DAI"), "", "no file, no image: the page never asks for a missing file");
});

// ── one-line rows ──
test("a closed row has no share of the money sent and no day count; the opened row has both", () => {
  const d = data(20);
  const html = railsTable(d, { open: "usdt-ethereum", form: NO_NEW });
  const row = html.slice(html.indexOf('data-rail="usdt-ethereum"'), html.indexOf("</tr>", html.indexOf('data-rail="usdt-ethereum"')));
  assert.doesNotMatch(row, /of the money sent|of 30 days|median of/);
  const detail = html.slice(html.indexOf('id="detail-usdt-ethereum"'));
  assert.match(detail.slice(0, detail.indexOf("</tr>")), /<p class="card-s">[^<]+ of the money sent<\/p>/);
  assert.match(detail.slice(0, detail.indexOf("</tr>")), /median of 20 days/);
});

// ── the monthly cost bar ──
test("the cost bars share one ×10 scale from the power of 10 under the lowest to the one over the highest", () => {
  assert.deepEqual(costScale([2.3, 107, 11375.7]), { lo: 0, hi: 5 });
  assert.deepEqual(costScale([5, 5]), { lo: 0, hi: 1 });
  assert.deepEqual(costScale([1000]), { lo: 3, hi: 4 }, "a power of 10 still gets a span");
  assert.equal(costScale([null, NaN, 0]), null);
  const s = { lo: 0, hi: 5 };
  assert.equal(barShare(1, s), 0);
  assert.equal(barShare(100, s), 0.4);
  assert.equal(barShare(1e5, s), 1);
  // each bar is as long as its place on that scale, and a line marks every inner power of 10
  const html = railsTable(data(), { form: NO_NEW });
  const bar = (id) => html.slice(html.indexOf(`data-rail="${id}"`)).match(/<span class="cb( est)?" aria-hidden="true"><span style="width:([\d.]+)%"><\/span>((?:<i style="left:[\d.]+%"><\/i>)*)<\/span>/);
  const [eth, base] = [bar("usdt-ethereum"), bar("usdc-base")];
  assert.ok(eth && base);
  assert.ok(Number(eth[2]) > Number(base[2]), "the dearer rail has the longer bar");
  // monthly costs $2, $150 and $9,500: from $1 to $10,000, so 3 inner lines
  assert.equal(eth[3].match(/<i /g).length, 3);
  assert.equal(base[3], eth[3], "the same scale on every row");
});

test("a monthly cost that is Not measured has no bar; an estimate has the dashed bar", () => {
  const rails = [{ id: "usdt-tron", chain: "Tron", coin: "USDT", measuresNewWallet: true, newWalletEst: true, burnPrice: true }, { id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }];
  const d = buildPageData({ rails, now: NOW, history: [
    { day: "2026-12-09", rail: "usdt-tron", median: 1.8, high: 1.8, transfers: 900, newWallet: 3.6, newTransfers: 200, stakedShare: 0.92 },
    { day: "2026-12-09", rail: "usdt-ethereum", median: 0.02, high: 0.09, transfers: 400 },
  ] });
  const row = (html, id) => html.match(new RegExp(`<tr data-rail="${id}"[\\s\\S]*?</tr>`))[0];
  const html = railsTable(d, { form: { amount: 200, count: 5000, newPct: 20 } });
  assert.match(row(html, "usdt-tron"), /<span class="cb est" aria-hidden="true">/, "the estimate is dashed");
  // Ethereum has no new-wallet cost, so at 20% new wallets its monthly cost is Not measured: no bar
  assert.match(row(html, "usdt-ethereum").split("<td")[1], /Not measured/);
  assert.doesNotMatch(row(html, "usdt-ethereum"), /class="cb/);
  // at 0% new wallets both have a cost, and neither is an estimate
  const zero = railsTable(d, { form: NO_NEW });
  assert.match(row(zero, "usdt-ethereum"), /<span class="cb" aria-hidden="true">/);
  assert.match(row(zero, "usdt-tron"), /<span class="cb" aria-hidden="true">/);
  // no rail measured at all: no bar anywhere
  assert.doesNotMatch(railsTable(buildPageData({ rails: RAILS, history: [], now: NOW })), /class="cb/);
});

// ── the 30-day trend ──
test("the trend line breaks on a day without a figure and says so; one day alone is a dot", () => {
  const r = { daily: [{ day: "2026-12-01", usd: 0.03 }, { day: "2026-12-02", usd: 0.05 }, { day: "2026-12-03", gap: "notRead" }, { day: "2026-12-04", usd: 0.04 }, { day: "2026-12-05", gap: "tooFew" }, { day: "2026-12-06", usd: 0.02 }, { day: "2026-12-07", usd: 0.03 }] };
  const svg = trendCell(r, 30);
  const line = svg.match(/class="tl-l" d="([^"]*)"/)[1];
  assert.equal(line.match(/M/g).length, 2, "two runs of days");
  assert.match(svg, /class="tl-d" d="M[\d. ]+h0"/, "the day between two gaps is a dot");
  assert.match(svg, /role="img" aria-label="Daily cost per transfer, last 7 days: \$0\.030 on 1 Dec 2026, \$0\.030 on 7 Dec 2026\. Lowest \$0\.020, highest \$0\.050\. 2 days without a figure\."/);
  // one day with a figure: said once, not as a first and a last day
  assert.match(trendCell({ daily: [{ day: "2026-12-01", gap: "notRead" }, { day: "2026-12-02", usd: 0.03 }] }), /aria-label="Daily cost per transfer, last 2 days: only 2 Dec 2026 has a figure, \$0\.030\. 1 day without a figure\."/);
  // only the last 30 days
  const long = { daily: Array.from({ length: 90 }, (_, i) => ({ day: dayBack(89 - i), usd: 0.01 + i / 1000 })) };
  assert.match(trendCell(long, 30), /last 30 days/);
});

test("a rail with no daily figure shows Not measured, never a flat line at 0", () => {
  assert.match(trendCell({ daily: [{ day: "2026-12-01", gap: "notRead" }, { day: "2026-12-02", gap: "tooFew" }] }), /Not measured<\/b><small>No day with a cost in the last 2 days\./);
  assert.match(trendCell({}), /Not measured<\/b><small>Not in this data file\./);
  assert.doesNotMatch(trendCell({ daily: [] }), /<svg/);
  // in the table, from real page data with gaps
  const html = railsTable(data(30, { skip: (d) => d === dayBack(3) }));
  assert.match(html, /1 day without a figure/);
});

// ── the supply bar ──
const parts = (html) => [...html.matchAll(/<span class="sb-p ([^"]+)" style="flex-grow:([\d.]+)" title="([^"]+)">/g)].map((m) => ({ cls: m[1], grow: Number(m[2]), title: m[3] }));

test("the supply bar's parts add up to all USDT and USDC; a rail without a reader is grey and the rest is labelled", () => {
  const d = data(); // Hyperliquid USDC is on the rail list by its supply, without a reader
  assert.ok(d.rails.find((r) => r.id === "usdc-hyperliquid")?.noReader);
  const html = supplyBar(d);
  const p = parts(html);
  assert.ok(Math.abs(p.reduce((x, q) => x + q.grow, 0) - 1000) < 0.1, "the parts sum to the total");
  assert.match(html, /<p class="sb-h">The 3 measured rails hold 48% of all USDT and USDC: \$144\.0B of \$300\.0B/);
  assert.ok(p.find((q) => q.title.startsWith("Hyperliquid USDC")).cls.startsWith("nr"));
  assert.ok(p.find((q) => q.title.startsWith("Tron USDT")).cls.startsWith("usdt"));
  assert.ok(p.find((q) => q.title.startsWith("Base USDC")).cls.startsWith("usdc"));
  const rest = p.at(-1);
  assert.match(rest.title, /^Other chains: \$150\.4B, 50%$/);
  assert.match(html, /aria-label="All USDT and USDC, \$300\.0B, by rail: Tron USDT \$80\.0B, Ethereum USDT \$60\.0B, Hyperliquid USDC \$5\.60B \(not measured\), Base USDC \$4\.00B, other chains \$150\.4B\."/);
  assert.match(html, /<span><i class="nr"><\/i>Not measured<\/span>/);
  // a part big enough for words has them; a small one has them only in its title
  assert.match(p.find((q) => q.title.startsWith("Tron USDT")).cls, /\blb\b/);
  assert.doesNotMatch(p.find((q) => q.title.startsWith("Base USDC")).cls, /\blb\b/);
  // the bar sits over the table
  assert.match(railsTable(d), /^<div class="sb">/);
});

test("the coin filter dims the other coin in the supply bar", () => {
  const p = parts(supplyBar(data(), { coin: "USDC" }));
  assert.ok(p.filter((q) => q.cls.startsWith("usdt")).every((q) => /\bdim\b/.test(q.cls)));
  assert.ok(p.filter((q) => q.cls.startsWith("usdc")).every((q) => !/\bdim\b/.test(q.cls)));
  assert.ok(parts(supplyBar(data(), { coin: "all" })).every((q) => !/\bdim\b/.test(q.cls)));
});

test("supply not read: no bar, only the line that says so; a rail whose supply was not read has no part", () => {
  const html = supplyBar(data(30, { supply: false }));
  assert.doesNotMatch(html, /sb-bar/);
  assert.match(html, /Not measured/);
  // a rail with no supply figure: no part, and the rest says rails were not read
  const d = data();
  d.rails.find((r) => r.id === "usdc-base").supply = { notMeasured: "Not read." };
  const p = parts(supplyBar(d));
  assert.ok(!p.some((q) => q.title.startsWith("Base USDC")));
  assert.match(p.at(-1).title, /^Other chains and rails not read:/);
});

// ── the big number ──
test("the side card shows the lowest monthly cost large with its rail; with no cost it says Not measured, never $0", () => {
  const html = payoutPanel(data(), { amount: 200, count: 5000, newPct: 0 });
  assert.match(html, /<p class="sum-k">Lowest monthly cost<\/p><p class="sum-big">\$2\.00<span class="per">a month<\/span><\/p>/);
  assert.match(html, /<p class="res-r"><span class="lg sm" aria-hidden="true"><img src="assets\/logos\/chains\/base\.webp"[^>]*><\/span><span>on Base USDC<\/span><\/p>/);
  assert.match(html, /<p class="res-hi"><span class="res-k">Highest<\/span><span><b>\$9,500\.00<\/b> a month on Tron USDT/);
  const none = payoutPanel(buildPageData({ rails: RAILS, history: [], now: NOW }), { amount: 200, count: 5000, newPct: 0 });
  assert.match(none, /<p class="sum-big is-text">Not measured<\/p>/);
  assert.doesNotMatch(none, /\$0(?![.,\d])/);
});

// ── the CCTP grid ──
const ccLine = (n, secs = 30, fee = 0.0001) => ({ sent: n, times: Array(n).fill(secs), fees: Array(n).fill(fee) });
const ccRow = (source) => {
  const routes = Object.fromEntries(["Ethereum", "Arbitrum", "Base", "Solana"].filter((c) => c !== source).map((to) => [to, { fast: ccLine(12, to === "Base" ? 25 : 30), standard: ccLine(12, 1128, 0) }]));
  return { day: "2026-12-09", source, windows: 1, seconds: 86400, burns: { routes: 72, other: 0 }, chosen: 72, notTimed: { notArrived: 0, notReadable: 0 }, routes };
};
const cc = (sources = ["Ethereum", "Arbitrum", "Base", "Solana"]) => buildPageData({ rails: [], history: [], cctpHistory: sources.map(ccRow), now: NOW });

test("the CCTP grid has 12 route squares and 4 same-chain squares, each route in its place", () => {
  const d = cc();
  const html = cctpSection(d);
  assert.equal((html.match(/<button type="button" class="sq /g) || []).length, 12);
  assert.equal((html.match(/<td class="same">/g) || []).length, 4);
  assert.match(html, /<td class="corner">/);
  for (const r of d.cctp.routes) assert.ok(html.includes(`<span class="sr-only">${r.from} to ${r.to}: </span>`));
  // rows go from the chain sent from: the Ethereum row starts with its same-chain square
  const ethRow = html.slice(html.indexOf("<tbody>"), html.indexOf("</tr>", html.indexOf("<tbody>")));
  assert.match(ethRow, /<th scope="row">[^]*Ethereum[^]*<td class="same">[^]*Ethereum to Arbitrum/);
  // closed, the figures under the grid are empty and hidden
  assert.match(html, /<div class="rd" id="route-detail" hidden><\/div>/);
  assert.doesNotMatch(html, /aria-expanded="true"/);
});

test("a square opens its route's figures under the grid; only that square is pressed", () => {
  const d = cc();
  const i = d.cctp.routes.findIndex((r) => r.from === "Ethereum" && r.to === "Base");
  const html = cctpSection(d, i);
  assert.equal((html.match(/aria-expanded="true"/g) || []).length, 1);
  assert.match(html, new RegExp(`class="sq good on" data-route="${i}" aria-expanded="true" aria-controls="route-detail"`));
  const rd = html.slice(html.indexOf('id="route-detail"'));
  assert.match(rd, /role="region" aria-label="Ethereum to Base"/);
  assert.match(rd, /<dt>Fast<\/dt><dd><span class="ce"><b>25 s<\/b><button type="button" class="bd good" data-band="cctp"[^>]*>Good<\/button><\/span><small>12 timed transfers · 90th percentile needs 20 timed transfers · median fee 0\.010%<\/small>/);
  assert.match(rd, /<dt>Standard<\/dt><dd><span class="ce"><b>18 min 48 s<\/b><button type="button" class="bd weak"/);
  assert.match(rd, /<p class="rd-n">24 transfers read in the last 7 days \(1 day read\)\. Checked with Circle: Not measured\./);
  assert.match(rd, /<dt>Delayed<\/dt><dd>Not measured/);
});

test("every band in a square says its word; the bands in a square are not buttons", () => {
  const html = cctpSection(cc());
  const squares = html.match(/<button type="button" class="sq [^]*?<\/button>/g);
  assert.equal(squares.length, 12);
  for (const s of squares) {
    const bands = [...s.matchAll(/<span class="bd (\w+)">(\w+)<\/span>/g)];
    assert.equal(bands.length, 2, "fast and standard");
    for (const [, cls, word] of bands) assert.equal(word.toLowerCase(), cls);
    assert.doesNotMatch(s.slice(1), /<button/);
  }
  assert.match(html, /Fast: fee 0\.010%; standard: no fee\./);
});

test("a route not read is Not measured in its square and in its figures; too few transfers says so", () => {
  const d = cc(["Ethereum"]);
  const i = d.cctp.routes.findIndex((r) => r.from === "Base" && r.to === "Solana");
  const html = cctpSection(d, i);
  assert.match(html, new RegExp(`data-route="${i}"[^>]*><span class="sr-only">Base to Solana: </span><b class="sq-t nm">Not measured</b></button>`));
  assert.match(html.slice(html.indexOf('id="route-detail"')), /Not measured<\/b><small>No day read yet/);
  // under 10 timed transfers
  const few = ccRow("Ethereum"); few.routes.Base.fast = ccLine(9); few.burns.routes = few.chosen = 69;
  const fd = buildPageData({ rails: [], history: [], cctpHistory: [few], now: NOW });
  const fi = fd.cctp.routes.findIndex((r) => r.from === "Ethereum" && r.to === "Base");
  const fh = cctpSection(fd, fi);
  assert.match(fh, /<b class="sq-t few">Too few to time<\/b>/);
  assert.match(fh.slice(fh.indexOf('id="route-detail"')), /Too few transfers to time: 9 timed transfers; 10 needed/);
});
