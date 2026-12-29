// The methodology page and the band lines (#17): the lines a reader sees, on the main page and on
// the methodology page, come from the same values the build uses to give each band.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildPageData, bandLines, costBand, outageBand, COST_LINES, OUTAGE_LINES } from "./publish.mjs";
import { finalBand, FINAL_LINES } from "./finality.mjs";
import { bandChip, bandTip, bandTable, railsTable, cctpSection, BAND_MEASURES } from "../site/render.js";

const ROOT = new URL("../", import.meta.url);
const page = (name) => readFile(new URL(`site/${name}`, ROOT), "utf8");
const RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }];
const NOW = Date.parse("2026-12-10T04:00:00Z");
const data = () => buildPageData({ rails: RAILS, history: [{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }], now: NOW });

test("the band lines are written from the line values, in the words the page uses", () => {
  assert.deepEqual(bandLines(), {
    cost: { good: "under $0.01", middle: "$0.01 to $1", weak: "over $1" },
    final: { good: "under 2 min", middle: "2 to 15 min", weak: "over 15 min" },
    outages: { good: "0 minutes", middle: "more than 0 and under 60 minutes", weak: "60 minutes or more" },
  });
  // other values give other words: nothing in the text is typed by hand
  assert.deepEqual(bandLines({ cost: { good: 0.05, weak: 2.5 }, final: { good: 30, weak: 600 }, outages: { weak: 45 } }), {
    cost: { good: "under $0.05", middle: "$0.05 to $2.50", weak: "over $2.50" },
    final: { good: "under 30 s", middle: "30 s to 10 min", weak: "over 10 min" },
    outages: { good: "0 minutes", middle: "more than 0 and under 45 minutes", weak: "45 minutes or more" },
  });
});

test("the data file's band lines are the ones the bands are given by, at each exact edge", () => {
  assert.deepEqual(data().bands, bandLines());
  // cost: under the good line is good, the good line itself and the weak line are middle, over is weak
  assert.equal(costBand(COST_LINES.good - 1e-9), "good");
  assert.equal(costBand(COST_LINES.good), "middle");
  assert.equal(costBand(COST_LINES.weak), "middle");
  assert.equal(costBand(COST_LINES.weak + 1e-9), "weak");
  assert.equal(finalBand({ seconds: FINAL_LINES.good - 1e-9 }), "good");
  assert.equal(finalBand({ seconds: FINAL_LINES.good }), "middle");
  assert.equal(finalBand({ seconds: FINAL_LINES.weak }), "middle");
  assert.equal(finalBand({ seconds: FINAL_LINES.weak + 1e-9 }), "weak");
  assert.equal(outageBand(0), "good");
  assert.equal(outageBand(OUTAGE_LINES.weak - 1e-9), "middle");
  assert.equal(outageBand(OUTAGE_LINES.weak), "weak");
});

test("a band in the tables is a button that names its measure; only a weak one shows its word (#34)", () => {
  assert.equal(bandChip("good", "Good"), '<span class="bd good">Good</span>');
  assert.equal(bandChip("weak", "Weak", "cost"), '<button type="button" class="bd weak" data-band="cost" aria-expanded="false" aria-controls="band-tip" aria-label="Weak: show the band lines for cost per transfer">Weak</button>');
  const weak = buildPageData({ rails: [...RAILS, { id: "usdc-arbitrum", chain: "Arbitrum", coin: "USDC" }], history: [{ day: "2026-12-09", rail: "usdt-ethereum", median: 1.5, high: 2, transfers: 400 }, { day: "2026-12-09", rail: "usdc-arbitrum", median: 0.001, high: 0.002, transfers: 400 }], now: NOW });
  const html = railsTable(weak);
  assert.match(html, /class="bd weak" data-band="cost"/, "a weak cost");
  assert.match(html, /class="bd weak" data-band="final"/, "Arbitrum's time until final is weak");
  assert.doesNotMatch(html, /<span class="bd /, "every band in the table can be opened");
  assert.doesNotMatch(html, />(Good|Middle)<\/button>/, "good and middle carry no word");
});

test("a CCTP time band opens the time-until-final lines", () => {
  const d = data();
  d.cctp.routes = [{ from: "Ethereum", to: "Base", days: 7, fast: { timed: 12, tooFew: false, median: { text: "10 s", band: "good", label: "Good" }, p90: { notMeasured: true }, fee: { share: 0.0001 } }, standard: { timed: 3, tooFew: true }, fastShare: { share: 0.8, sent: 15 }, delayed: { delayed: 0, checked: 15, reasons: [] } }];
  assert.match(cctpSection(d, 0), /data-band="cctp"/, "in the open route's figures");
  assert.match(bandTip(d.bands, "cctp", "good"), /under 2 min/);
});

test("the band lines shown come from the data file, with the band of the cell marked", () => {
  const bands = { cost: { good: "under $0.05", middle: "$0.05 to $2.50", weak: "over $2.50" } };
  const tip = bandTip(bands, "cost", "middle");
  assert.match(tip, new RegExp(BAND_MEASURES.cost.name));
  for (const t of Object.values(bands.cost)) assert.ok(tip.includes(t), t);
  assert.equal((tip.match(/aria-current="true"/g) || []).length, 1);
  assert.match(tip, /<li class="middle" aria-current="true">/);
  assert.match(tip, /href="methodology\.html#bands"/);
  assert.match(bandTip({}, "outages", "good"), /not in this data file/i);

  const table = bandTable(bands);
  assert.match(table, /^<table/);
  assert.ok(table.includes("$0.05 to $2.50"));
  assert.match(table, /Time until final[\s\S]*Not in this data file/, "a measure missing from the file says so");
  assert.equal((table.match(/<th scope="row"/g) || []).length, Object.keys(BAND_MEASURES).length);
});

test("neither page types the band lines by hand: both fill them from the data file", async () => {
  const typed = [...Object.values(bandLines().cost), "under 2 min", "2 to 15 min", "over 15 min", "60 minutes or more", "Good: under", "Good under", "Good: 0"];
  for (const name of ["index.html", "methodology.html"]) {
    const html = await page(name);
    for (const t of typed) assert.ok(!html.includes(t), `${name} has "${t}"`);
  }
  assert.match(await page("methodology.html"), /data-bands/);
  assert.match(await page("index.html"), /id="band-tip"/);
});

test("the methodology is its own page, linked from the top of the main page", async () => {
  const index = await page("index.html");
  const links = index.match(/<span class="tool-links">[\s\S]*?<\/span><\/p>/)[0]; // in the meta line under the top (#34)
  assert.match(links, /href="methodology\.html"[^>]*>Methodology</);
  assert.doesNotMatch(index, /class="tool-legend"/, "the method text moved to its own page");
  const m = await page("methodology.html");
  assert.match(m, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(m, /<script type="module" src="methodology\.js"><\/script>/);
  assert.match(m, /<script type="module" src="chrome\.js"><\/script>/);
  assert.match(m, /href="\.\/"[^>]*>← Back to the monitor</);
});

test("the methodology names the source of every column of both tables", async () => {
  const m = await page("methodology.html");
  const sources = m.match(/<section[^>]*id="sources"[\s\S]*?<\/section>/)[0];
  // the short table headers (#34) name the methodology's longer row names
  const LONG = { "Per transfer": "Cost per transfer", "To a new wallet": "Cost to a new wallet", "Final in": "Time until final", "Outages, 90 days": "Outages" };
  const heads = [...railsTable(data()).matchAll(/<th scope="col"[^>]*>(?:<button[^>]*>)?([^<]+)/g)].map((x) => LONG[x[1].trim()] ?? x[1].trim());
  assert.equal(heads.length, 7);
  for (const h of [...heads, "Your monthly cost", "High fee", "Transfers measured", "Median time", "90th percentile", "Median fee", "Transfers read", "Checked with Circle", "Delayed", "Fast capacity"]) assert.ok(sources.includes(`<th scope="row">${h}</th>`), `no source row for "${h}"`);
  for (const s of ["SQD Portal", "DefiLlama", "Circle", "status page", "documentation"]) assert.ok(sources.includes(s), s);
});

test("the methodology covers the rules, samples, words and limits the PRD asks for", async () => {
  const m = (await page("methodology.html")).replace(/\s+/g, " ");
  const must = {
    "rail rule": /at least \$2 billion of supply.*30 days in a row below \$2 billion/,
    samples: /24 samples of 5 minutes.*24 samples of 30 seconds/,
    "plain transfers": /plain transfer.*not part of a swap or another contract call/,
    "new wallets": /holds none of the coin.*15,000 more gas/,
    "Tron burn price": /burn price.*no staked or rented energy/,
    outages: /more than 60 seconds without a new block/,
    "Base outage method": /Base.*empty blocks \(under 200,000 gas\)/,
    "CCTP sampling": /Up to 200 transactions a day from each chain/,
    bands: /id="bands"/,
  };
  for (const [what, re] of Object.entries(must)) assert.match(m, re, what);
  const not = m.match(/<section[^>]*id="not-measured"[\s\S]*?<\/section>/)?.[0];
  assert.ok(not, "a section lists what is not measured");
  assert.match(not, /staked or rented energy on Tron/);
  for (const re of [/failed transfers/i, /freezes/i, /PYUSD/, /bridges/i, /on- and off-ramps/i]) assert.match(not, re);
});
