// The page's rendering rules (site/render.js), checked without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { railsTable, dataDate, bandChip, usd, panelStats } from "../site/render.js";
import { buildPageData } from "./publish.mjs";

const RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC" }];
const NOW = Date.parse("2026-12-10T04:00:00Z");
const data = (history) => buildPageData({ rails: RAILS, history, now: NOW });

test("a band has a text label as well as a colour", () => {
  assert.equal(bandChip("good", "Good"), '<span class="bd good">Good</span>');
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  assert.match(html, /\$0\.030<\/b><span class="bd middle">Middle<\/span>/);
});

test("a missing value shows Not measured with a reason, never zero or blank", () => {
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  const usdc = html.split("<tr>").find((r) => r.includes(">USDC<"));
  assert.equal((usdc.match(/<b>Not measured<\/b><small>[^<]{10,}<\/small>/g) || []).length, 3, "cost, high fee and transfers");
  assert.doesNotMatch(usdc, /\$0(\.0+)?</);
  assert.doesNotMatch(usdc, /<td[^>]*>\s*<\/td>/, "no empty cell");
  const stats = panelStats(data([]));
  for (const [v] of stats) assert.notEqual(v, "0");
});

test("the rails are a real table with column headers and one row header per rail", () => {
  const html = railsTable(data([{ day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 }]));
  assert.match(html, /^<table/);
  assert.equal((html.match(/<th scope="col"/g) || []).length, 4);
  assert.equal((html.match(/<th scope="row"/g) || []).length, 2);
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
  const usdt = html.split("<tr>").find((r) => r.includes(">USDT<"));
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
  for (const p of code) assert.doesNotMatch(await readFile(p, "utf8"), /api[_-]?key|authorization|bearer|secrets\./i, p);
});

test("the daily job is scheduled at 03:17 UTC and can be started by hand", async () => {
  const yml = await readFile(new URL(".github/workflows/daily.yml", ROOT), "utf8");
  assert.match(yml, /cron: "17 3 \* \* \*"/);
  assert.match(yml, /workflow_dispatch:/);
  const deploy = await readFile(new URL(".github/workflows/deploy-pages.yml", ROOT), "utf8");
  assert.match(deploy, /workflows: \["daily-rails"\]/, "the deploy runs after the daily job");
  assert.match(yml, /^name: daily-rails$/m);
});
