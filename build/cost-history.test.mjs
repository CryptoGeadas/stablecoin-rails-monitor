// 30-day cost figures, the daily cost chart and the 90-day outage band (issue #16), from the
// history to the page. Every row here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPageData } from "./publish.mjs";
import { railsTable, payoutPanel } from "../site/render.js";
import { monthlyCost } from "../site/payout.js";
import { costChart, dayAt, dayText, scaleTop } from "../site/chart.js";

const LAST = "2026-12-09", NOW = Date.parse("2026-12-10T04:00:00Z");
const ago = (n) => new Date(Date.parse(`${LAST}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const RAILS = [{ id: "usdc-base", chain: "Base", coin: "USDC", measuresNewWallet: true, outages: true }];
const row = (n, median, { high = median * 2, newWallet = median * 3 } = {}) => ({ day: ago(n), rail: "usdc-base", median, high, transfers: median === null ? 3 : 400, newWallet, newTransfers: newWallet === null ? 2 : 40 });
const page = (history, chainHistory = []) => buildPageData({ rails: RAILS, history, chainHistory, now: NOW });
const clean = (n) => ({ day: ago(n), chain: "Base", blocks: 43_200, blockSeconds: 2, outages: [] });
const days = (n, f) => Array.from({ length: n }, (_, i) => f(i));

test("cost, high fee and new-wallet cost are the 30-day median of the daily values, and drive the cost band and the monthly cost", () => {
  // the last day is cheap and the 60 older days are very expensive: neither may set the figure
  const r = page(days(90, (i) => (i === 0 ? row(0, 0.0001) : row(i, i < 30 ? 0.02 : 5)))).rails[0];
  assert.deepEqual(r.cost, { usd: 0.02, band: "middle", label: "Middle", days: 30 });
  assert.deepEqual(r.high, { usd: 0.04, days: 30 });
  assert.deepEqual(r.newWallet, { usd: 0.06, days: 30 });
  assert.equal(r.latest.usd, 0.0001);
  assert.ok(Math.abs(monthlyCost(r, { amount: 100, count: 1000, newPct: 20 }).usd - (800 * 0.02 + 200 * 0.06)) < 1e-9);
});

test("the page says how many days each 30-day figure used in the opened row; the closed row is one line (#26)", () => {
  const html = (n) => railsTable(page(days(n, (i) => row(i, 0.02, i < 4 ? {} : { newWallet: null }))), { open: "usdc-base" });
  const closed = html(6).match(/<tr data-rail[\s\S]*?<\/tr>/)[0];
  assert.doesNotMatch(closed, /of 30 days|median of/);
  // the opened row says the days: the high fee in its cost per transfer card (#34), the new-wallet cost in the phone block (#30)
  const card = (h) => h.match(/aria-labelledby="c-usdc-base-trend">[\s\S]*?<\/dl>/)[0];
  const opened = html(6).match(/<dl class="pho">[\s\S]*?<\/dl>/)[0];
  assert.equal(card(html(6)).match(/median of 6 days/g).length, 1, "high fee");
  assert.equal(opened.match(/median of 4 days/g).length, 1, "new-wallet cost");
  const full = html(45);
  assert.doesNotMatch(full.match(/<tr data-rail[\s\S]*?<\/tr>/)[0], /of 30 days|median of/);
  assert.match(card(full), /median of 30 days/);
  assert.match(full.match(/<dl class="pho">[\s\S]*?<\/dl>/)[0], /median of 4 days/, "the new-wallet cost still says its 4 days");
});

test("the daily cost has one entry for each of the 90 days; a day not read and a day with too few transfers are gaps, never 0", () => {
  const d = page([row(0, 0.02), row(2, null, { high: null, newWallet: null }), row(89, 0.01), row(90, 0.5)]).rails[0].daily;
  assert.equal(d.length, 90);
  assert.deepEqual([d[0], d[87], d[88], d[89]], [{ day: ago(89), usd: 0.01 }, { day: ago(2), gap: "tooFew" }, { day: ago(1), gap: "notRead" }, { day: LAST, usd: 0.02 }]);
  assert.equal(d.filter((x) => x.gap).length, 88);
});

test("the chart breaks its line at a day without data, and draws a day between two gaps as a dot", () => {
  // the last 10 days without day 3, and day 20 alone
  const r = page([...days(10, (i) => row(i, 0.02)).filter((_, i) => i !== 3), row(20, 0.01)]).rails[0];
  const html = costChart(r);
  const line = html.match(/class="cc-line" d="([^"]*)"/)[1], dots = html.match(/class="cc-dot" d="([^"]*)"/)[1];
  assert.equal(line.match(/M/g).length, 2, "two runs of days");
  assert.equal(line.match(/[ML]/g).length, 9, "one point for each measured day, none for the gaps");
  assert.equal(dots.match(/M/g).length, 1);
  assert.doesNotMatch(line + dots, /NaN| 100\.000/, "no gap falls to 0");
  assert.match(html, /A gap in the line is a day without a figure/);
});

test("the chart reads without colour and with a screen reader: a summary in words and every day in a table", () => {
  const r = page([row(0, 0.02), row(1, 0.05), row(3, 0.01)]).rails[0];
  const html = costChart(r);
  const label = html.match(/role="img" aria-label="([^"]*)"/)[1];
  assert.match(label, /Lowest \$0\.010 on 6 Dec 2026, highest \$0\.050 on 8 Dec 2026\. 3 of 90 days measured\./);
  assert.match(html, /data-rest="Low \$0\.010 · high \$0\.050 · 3 of 90 days measured"/, "the line over the chart (#31)");
  assert.equal(html.match(/<th scope="row">/g).length, 90);
  assert.match(html, /<th scope="row">7 Dec 2026<\/th><td>Not measured <small>day not read<\/small><\/td>/);
  assert.match(costChart(r, { figuresOpen: true }), /<details[^>]* open>/);
});

test("a full chart has no gap note; a rail with no cost, or an old data file, says Not measured", () => {
  const full = page(days(90, (i) => row(i, 0.02))).rails[0];
  assert.doesNotMatch(costChart(full), /gap in the line/);
  assert.match(costChart({ ...full, daily: full.daily.map(({ day }) => ({ day, gap: "notRead" })) }), /<b>Not measured<\/b>/);
  assert.match(costChart({ ...full, daily: undefined }), /<b>Not measured<\/b>/);
});

test("the chart is in the open row only, with the day under the pointer in words", () => {
  const d = page(days(5, (i) => row(i, 0.02)));
  assert.doesNotMatch(railsTable(d), /class="cc"/);
  assert.equal(railsTable(d, { open: "usdc-base" }).match(/class="cc"/g).length, 1);
  assert.deepEqual([dayAt(0, 90), dayAt(0.5, 90), dayAt(1, 90), dayAt(1.2, 90), dayAt(-1, 90)], [0, 45, 89, 89, 0]);
  assert.equal(dayText({ day: LAST, usd: 0.016 }), "9 Dec 2026: $0.016");
  assert.equal(dayText({ day: LAST, gap: "tooFew" }), "9 Dec 2026: Not measured (too few transfers)");
});

test("the scale ends on a round number at or above the highest cost", () => {
  for (const [max, top] of [[0.0003, 0.0003], [0.02, 0.02], [0.021, 0.03], [1.86, 2], [9.5, 10], [1, 1]]) assert.ok(Math.abs(scaleTop(max) - top) < 1e-9, `${max}: ${scaleTop(max)}`);
});

test("outage minutes show for 30 and 90 days; the band needs 90 complete days and is right at 0, just above 0 and 60 minutes", () => {
  // seconds of outage on day 40 (outside the 30 days), and the band they give
  const rows = (inDay, seconds = Math.max(61, inDay)) => days(90, (i) => (i === 40 && inDay ? { ...clean(i), outages: [{ start: new Date(Date.parse(`${ago(39)}T00:00:00Z`) - inDay * 1000).toISOString(), seconds, inDay }] } : clean(i)));
  const at = (inDay) => page([row(0, 0.02)], rows(inDay));
  for (const [sec, band, text] of [[0, "good", "0 min"], [0.001, "middle", "0.1 min"], [3599.999, "middle", "59.9 min"], [3600, "weak", "60.0 min"]]) {
    const d = at(sec), o = d.rails[0].outages;
    assert.equal(o.days90.band, band, `${sec} s`);
    assert.equal(o.days90.daysRead, 90);
    assert.deepEqual([o.days30.minutes, o.days30.daysRead, o.days30.band], [0, 30, undefined]);
    const html = railsTable(d, { open: "usdc-base" });
    // the row: none in 90 days at 0, the minutes otherwise; only a weak band shows its word (#34)
    const cell = sec === 0 ? '<span class="none">none in 90 days</span>' : `<b>${text}</b>${band === "weak" ? `<button type="button" class="bd weak"` : "</span>"}`;
    assert.ok(html.includes(cell), `${sec} s shows as ${text}`);
    assert.ok(html.includes(sec ? `<summary>${text}, 1 outage</summary>` : "<dt>Outages</dt><dd>none in 90 days</dd>"), "the reliability card (#31)");
    assert.doesNotMatch(html, /30 days<\/dt>/, "no 30-day outage line (#30)");
  }
  const short = page([row(0, 0.02)], rows(3600).filter((_, i) => i !== 70));
  assert.equal(short.rails[0].outages.days90.band, undefined);
  assert.match(railsTable(short), /<b>60\.0 min<\/b><\/span><small class="days">1 outage, on the 89 of 90 days read/);
  assert.ok(payoutPanel(short));
});
