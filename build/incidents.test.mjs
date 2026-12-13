// Incidents reader: saved real status-page answers (read 2026-12-13), never the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { STATUS_PAGES, parseIncidents, readStatusPage, mergeIncidents, needsRead, readIncidentsFile } from "./incidents.mjs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixture = (name) => readFile(join(FIX, name), "utf8");

test("Base: the incidents of the last 90 days, with date, title and a link to Base's own page", async () => {
  const r = parseIncidents(STATUS_PAGES.Base, await fixture("status-base-2026-12-13.json"), "2026-12-12");
  assert.deepEqual(r.incidents.map((i) => [i.day, i.title]), [
    ["2026-12-05", "Base Mainnet withdrawal delays"],
    ["2026-11-02", "Delayed transaction inclusion on Base Mainnet"],
    ["2026-10-29", "Delayed transaction inclusion on Base Mainnet"],
    ["2026-10-24", "Delayed transaction inclusion"],
    ["2026-10-09", "Base Mainnet proposals halted"],
  ]);
  assert.equal(r.incidents[0].link, "https://status.base.org/incidents/314ld3l8pm1w");
  for (const i of r.incidents) assert.match(i.link, /^https:\/\/status\.base\.org\/incidents\/[a-z0-9]+$/);
  assert.equal(r.since, undefined, "the feed reaches back past the 90 days");
});

// a Statuspage answer with made-up incidents, for the rules the real feeds do not show
const sp = (incidents) => JSON.stringify({ incidents: incidents.map((x, n) => ({ id: `id${n}`, impact: "minor", scheduled_for: null, components: [], ...x })) });

test("incidents only about test networks are left out; one that names the main network too stays", () => {
  const text = sp([
    { name: "Base Sepolia testnet block production delays", created_at: "2026-11-17T19:53:00Z", components: [{ name: "Block production" }] },
    { name: "Sepolia safe head delayed", created_at: "2026-11-16T10:00:00Z" },
    { name: "RPC latency", created_at: "2026-11-15T10:00:00Z", components: [{ name: "Devnet - Cluster" }] },
    { name: "Node peering stability on Base Testnet and Mainnet", created_at: "2026-11-14T10:00:00Z" },
    { name: "Delayed transaction inclusion", created_at: "2026-11-13T10:00:00Z", components: [{ name: "Block production" }] },
  ]);
  const r = parseIncidents(STATUS_PAGES.Base, text, "2026-12-12");
  assert.deepEqual(r.incidents.map((i) => i.title), ["Node peering stability on Base Testnet and Mainnet", "Delayed transaction inclusion"]);
});

test("planned maintenance is not an incident", () => {
  const text = sp([{ name: "Planned upgrade", impact: "maintenance", created_at: "2026-11-13T10:00:00Z" }, { name: "Window", scheduled_for: "2026-11-12T10:00:00Z", created_at: "2026-11-10T10:00:00Z" }]);
  assert.deepEqual(parseIncidents(STATUS_PAGES.Base, text, "2026-12-12").incidents, []);
});

test("the window is the 90 days up to the day read, both ends included", () => {
  const text = sp([
    { name: "after", created_at: "2026-12-13T00:00:00Z" },
    { name: "last", created_at: "2026-12-12T23:59:00Z" },
    { name: "first", created_at: "2026-09-14T00:00:00Z" },
    { name: "before", created_at: "2026-09-13T23:59:00Z" },
  ]);
  assert.deepEqual(parseIncidents(STATUS_PAGES.Base, text, "2026-12-12").incidents.map((i) => i.title), ["last", "first"]);
});

test("a feed whose oldest incident is inside the window says how far back it goes", () => {
  const text = sp([{ name: "a", created_at: "2026-11-02T10:00:00Z" }, { name: "b", created_at: "2026-10-01T10:00:00Z", components: [{ name: "Sepolia" }] }]);
  assert.equal(parseIncidents(STATUS_PAGES.Base, text, "2026-12-12").since, "2026-10-01");
});

test("Solana: the real feed lists nothing in the last 90 days, which is a clean read, not a failure", async () => {
  const r = parseIncidents(STATUS_PAGES.Solana, await fixture("status-solana-2026-12-13.json"), "2026-12-12");
  assert.deepEqual(r, { page: "https://status.solana.com", incidents: [] });
});

test("an answer that is not the feed is an error, never an empty list", () => {
  for (const bad of ["<html>Service unavailable</html>", "{}", '{"incidents":"x"}', "", '{"incidents":[{"id":"a","name":"x"}]}', '{"incidents":[{"id":"a","created_at":"2026-12-01T00:00:00Z"}]}'])
    assert.throws(() => parseIncidents(STATUS_PAGES.Base, bad, "2026-12-12"), /status page/, JSON.stringify(bad));
});

test("Arbitrum: the real Atom feed gives the Arbitrum One incidents, without maintenance", async () => {
  const r = parseIncidents(STATUS_PAGES.Arbitrum, await fixture("status-arbitrum-2026-12-13.atom"), "2026-12-12");
  assert.deepEqual(r.incidents.map((i) => [i.day, i.title]), [
    ["2026-11-30", "ARB1 - Arbiscan outage"],
    ["2026-11-18", "ARB1 - Arbiscan outage"],
    ["2026-11-18", "ARB1 - Arbiscan outage"],
    ["2026-11-18", "Degraded feed and sequencer endpoint performance"],
  ]);
  for (const i of r.incidents) assert.match(i.link, /^https:\/\/status\.arbitrum\.io\/incident\/[a-z0-9]+$/);
  assert.equal(r.since, undefined);
});

// an Instatus Atom feed with made-up entries
const atom = (entries) => `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Arbitrum Status - Incident history</title>${entries.map(({ type = "Incident", id = "abc", published = "2026-12-01T10:00:00.000+00:00", title, href = `https://status.arbitrum.io/incident/${id}`, components = "" }) =>
  `<entry><id>tag:status.arbitrum.io,2005:${type}/${id}</id><published>${published}</published><link rel="alternate" type="text/html" href="${href}"/><title>${title}</title><content type="html"><![CDATA[<p><strong>Type:</strong> ${type}</p>${components ? `<p><strong>Affected Components:</strong> ${components}</p>` : ""}]]></content></entry>`).join("")}</feed>`;

test("Arbitrum: incidents only about the Sepolia test network or the Nova chain are left out", () => {
  const r = parseIncidents(STATUS_PAGES.Arbitrum, atom([
    { id: "a1", title: "Sequencer delays", components: "SEPOLIA - Sequencer" },
    { id: "a2", title: "Batch poster delays", components: "NOVA - Batch Poster" },
    { id: "a3", title: "Feed delays", components: "ARB1 - Feed, NOVA - Feed" },
    { id: "a4", title: "Delays in posting an assertion." },
  ]), "2026-12-12");
  assert.deepEqual(r.incidents.map((i) => i.title), ["Feed delays", "Delays in posting an assertion."]);
});

test("a title is plain text: entities are decoded once and markup stays as text", () => {
  const r = parseIncidents(STATUS_PAGES.Arbitrum, atom([{ title: "Arbiscan &amp; feed &lt;b&gt;down&lt;/b&gt; &amp;lt;x&amp;gt;" }]), "2026-12-12");
  assert.equal(r.incidents[0].title, "Arbiscan & feed <b>down</b> &lt;x&gt;");
});

test("a link that is not on the chain's own page is replaced by the page itself", () => {
  const r = parseIncidents(STATUS_PAGES.Arbitrum, atom([
    { id: "x1", title: "a", href: "javascript:alert(1)" },
    { id: "x2", title: "b", href: "https://status.arbitrum.io.evil.example/incident/x2" },
    { id: "x3", title: "c", href: "https://status.arbitrum.io/incident/x3&quot; onclick=&quot;x" },
  ]), "2026-12-12");
  assert.deepEqual(r.incidents.map((i) => i.link), ["https://status.arbitrum.io", "https://status.arbitrum.io", "https://status.arbitrum.io"]);
});

test("an Atom answer that is not the feed is an error", () => {
  for (const bad of ["<html>Not found</html>", "", '{"incidents":[]}', atom([{ title: "a", published: "soon" }])])
    assert.throws(() => parseIncidents(STATUS_PAGES.Arbitrum, bad, "2026-12-12"), /status page/, JSON.stringify(bad).slice(0, 40));
  assert.deepEqual(parseIncidents(STATUS_PAGES.Arbitrum, atom([]), "2026-12-12").incidents, [], "a feed with no entry is a clean read");
});

test("each of the 6 chains has a recorded answer: a feed, or no official page found with the places checked", () => {
  assert.deepEqual(Object.keys(STATUS_PAGES).sort(), ["Arbitrum", "BNB Chain", "Base", "Ethereum", "Solana", "Tron"]);
  for (const [chain, cfg] of Object.entries(STATUS_PAGES)) {
    if (cfg.none) assert.ok(cfg.checked.length && cfg.checked.every((u) => /^https:\/\//.test(u)), chain);
    else assert.ok(/^https:\/\//.test(cfg.page) && cfg.feed.startsWith(cfg.page) && ["statuspage", "instatus"].includes(cfg.kind), chain);
  }
  assert.deepEqual(Object.keys(STATUS_PAGES).filter((c) => STATUS_PAGES[c].none).sort(), ["BNB Chain", "Ethereum", "Tron"]);
});

const answer = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, text: async () => body });

test("reading a feed: a good answer gives the incidents, with the day it was read for", async () => {
  const body = await fixture("status-base-2026-12-13.json");
  const r = await readStatusPage(STATUS_PAGES.Base, "2026-12-12", { fetchImpl: answer(200, body) });
  assert.equal(r.incidents.length, 5);
  assert.equal(r.page, "https://status.base.org");
});

test("reading a feed: an HTTP error or a timeout is an error with the reason, after one more try", async () => {
  let calls = 0;
  const failing = async () => { calls++; return { ok: false, status: 503, text: async () => "busy" }; };
  await assert.rejects(readStatusPage(STATUS_PAGES.Base, "2026-12-12", { fetchImpl: failing, wait: 0 }), /HTTP 503/);
  assert.equal(calls, 2);
  const slow = (url, { signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason)));
  // AbortSignal.timeout's timer does not keep Node running, and this fake fetch holds no socket:
  // without a timer of its own the test run can end before the timeout fires (seen on Linux CI)
  const keep = setInterval(() => {}, 1000);
  try {
    await assert.rejects(readStatusPage(STATUS_PAGES.Base, "2026-12-12", { fetchImpl: slow, timeoutMs: 20, wait: 0 }), /timed out after 0\.02 s/);
  } finally { clearInterval(keep); }
  let n = 0;
  const flaky = async (...a) => (n++ ? answer(200, '{"incidents":[]}')(...a) : { ok: false, status: 502, text: async () => "" });
  assert.deepEqual((await readStatusPage(STATUS_PAGES.Base, "2026-12-12", { fetchImpl: flaky, wait: 0 })).incidents, []);
});

test("reading a chain with no status page is refused: there is nothing to read", async () => {
  await assert.rejects(readStatusPage(STATUS_PAGES.Ethereum, "2026-12-12", { fetchImpl: answer(200, "{}") }), /no status page/);
});

test("Atom entries with attributes are read; entries the parser cannot read are an error, never an empty list", () => {
  const withAttr = atom([{ title: "Feed delays" }]).replace("<entry>", '<entry xml:lang="en">');
  assert.deepEqual(parseIncidents(STATUS_PAGES.Arbitrum, withAttr, "2026-12-12").incidents.map((i) => i.title), ["Feed delays"]);
  const prefixed = atom([{ title: "Feed delays" }]).replace("<entry>", "<atom:entry>").replace("</entry>", "</atom:entry>");
  assert.throws(() => parseIncidents(STATUS_PAGES.Arbitrum, prefixed, "2026-12-12"), /could not be read/);
});

test("the Atom link is found whatever the order of its attributes", () => {
  const flipped = atom([{ id: "f1", title: "a" }]).replace(/<link rel="alternate" type="text\/html" href="([^"]+)"\/>/, '<link href="$1" type="text/html" rel="alternate"/>');
  assert.equal(parseIncidents(STATUS_PAGES.Arbitrum, flipped, "2026-12-12").incidents[0].link, "https://status.arbitrum.io/incident/f1");
});

test("Arbitrum: a Nova incident that says mainnet is still left out", () => {
  const r = parseIncidents(STATUS_PAGES.Arbitrum, atom([{ title: "Nova mainnet sequencer delays", components: "NOVA - Sequencer" }]), "2026-12-12");
  assert.deepEqual(r.incidents, []);
});

test("the start of an incident is its start time, not when the page entry was made; entries after the day do not set how far back the feed goes", () => {
  const text = sp([{ name: "today", created_at: "2026-12-13T08:00:00Z" }, { name: "x", created_at: "2026-09-01T00:00:00Z", started_at: "2026-12-01T00:00:00Z" }]);
  const r = parseIncidents(STATUS_PAGES.Base, text, "2026-12-12");
  assert.deepEqual(r.incidents.map((i) => [i.day, i.title]), [["2026-12-01", "x"]]);
  assert.equal(r.since, "2026-12-01");
  assert.equal(parseIncidents(STATUS_PAGES.Base, sp([{ name: "today", created_at: "2026-12-13T08:00:00Z" }]), "2026-12-12").since, undefined);
});

test("an answer that is not the feed is not tried again", async () => {
  let calls = 0;
  const html = async () => { calls++; return { ok: true, status: 200, text: async () => "<html>down</html>" }; };
  await assert.rejects(readStatusPage(STATUS_PAGES.Base, "2026-12-12", { fetchImpl: html, wait: 0 }), /not JSON/);
  assert.equal(calls, 1);
});

test("merging two runs' incidents: the later read wins, a good read wins a same-day tie, a chain only on one side stays", () => {
  const p = "https://status.base.org";
  const good = { Base: { day: "2026-12-09", page: p, incidents: [] } };
  const failedSameDay = { Base: { day: "2026-12-08", page: p, incidents: [], failed: { day: "2026-12-09", reason: "HTTP 503" } } };
  assert.deepEqual(mergeIncidents(good, failedSameDay), good);
  assert.deepEqual(mergeIncidents(failedSameDay, good), good);
  const failedLater = { Base: { ...failedSameDay.Base, failed: { day: "2026-12-10", reason: "HTTP 503" } } };
  assert.deepEqual(mergeIncidents(good, failedLater), failedLater);
  assert.deepEqual(mergeIncidents(good, {}), good);
  assert.deepEqual(mergeIncidents({}, good), good);
});

test("a run by hand for an old day does not read a feed that has a later read or failure", () => {
  const p = "https://status.base.org";
  assert.equal(needsRead({ Base: { day: "2026-12-05", page: p, incidents: [], failed: { day: "2026-12-10", reason: "x" } } }, "Base", "2026-12-07"), false);
  assert.equal(needsRead({ Base: { day: "2026-12-05", page: p, incidents: [], failed: { day: "2026-12-10", reason: "x" } } }, "Base", "2026-12-10"), true, "the second slot retries the failed day");
  assert.equal(needsRead({ Base: { day: "2026-12-10", page: p, incidents: [] } }, "Base", "2026-12-10"), false);
  assert.equal(needsRead({}, "Base", "2026-12-10"), true);
});

test("the incidents file: a chain whose status page changed is dropped with a warning (and read again); a broken file throws", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "inc-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "incidents.json"), warned = [];
  await writeFile(path, JSON.stringify({ Base: { day: "2026-12-09", page: "https://old.example", incidents: [] }, Ethereum: { day: "2026-12-09", page: "https://x.example", incidents: [] }, Solana: { day: "2026-12-09", page: "https://status.solana.com", incidents: [] } }));
  assert.deepEqual(Object.keys(await readIncidentsFile(path, { warn: (m) => warned.push(m) })), ["Solana"]);
  assert.equal(warned.length, 2);
  await writeFile(path, "{ broken");
  await assert.rejects(readIncidentsFile(path, { warn() {} }), /incidents\.json/);
  await writeFile(path, JSON.stringify({ Base: { day: "soon", page: "https://status.base.org", incidents: [] } }));
  await assert.rejects(readIncidentsFile(path, { warn() {} }), /bad day/);
});
