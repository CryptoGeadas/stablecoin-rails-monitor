// The backfill (backfill.mjs), its queue check (backfill-queue.mjs) and its workflow, with fake
// readers and a fake GitHub. Nothing here uses the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { runBackfill, backfillWindow, summary, FILL_SAMPLES } from "./backfill.mjs";
import { startProblem, lostDaily, main as queue } from "./backfill-queue.mjs";
import { saveRows } from "./job.mjs";
import { checkRow } from "./checks.mjs";
import { CHAINS } from "./cctp.mjs";
import { makeEvmReader } from "./readers/evm.mjs";
import { makeTronReader } from "./readers/tron.mjs";
import { makeSolanaReader } from "./readers/solana.mjs";

const NOW = Date.parse("2026-12-15T12:00:00Z"); // last full day: 14 December, left to the daily job
const quiet = { log() {}, error() {}, warn() {} };
const RAILS = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT", outages: true }, { id: "usdt-tron", chain: "Tron", coin: "USDT", outages: true }];
const transfers = (usd) => Array.from({ length: 40 }, () => ({ usd, newWallet: false }));
const MIN = 60_000;

// one world: a clock that each read moves, the reads made, and what fails
async function world(t, { minutes = 1, fail = () => null, usd = () => 0.03 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "backfill-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const w = { reads: [], samples: new Set(), clock: NOW, fail, usd, saved: [] };
  const read = (part, day, make) => {
    w.reads.push(`${day} ${part}`);
    w.clock += minutes * MIN;
    const why = w.fail(part, day);
    if (why) throw new Error(why);
    return make();
  };
  const reader = (chain, rail) => ({
    chain, rails: [{ id: rail }],
    readDay: async ({ day, samples }) => { w.samples.add(samples); return read(`${chain} fees`, day, () => ({ fees: { [rail]: w.usd(day) === null ? [] : transfers(w.usd(day)) } })); },
    readSpeed: async ({ day }) => read(`${chain} speed`, day, () => ({ blocks: 7_200, blockSeconds: 12, outages: [] })),
  });
  const line = { sent: 0, times: [], fees: [] };
  const cctp = [{ source: "Ethereum", readCctpDay: async ({ day, net }) => { assert.ok(net); return read("Ethereum CCTP", day, () => ({ day, source: "Ethereum", windows: 1, seconds: 86_400, burns: { routes: 0, other: 5 }, chosen: 0, notTimed: { notArrived: 0, notReadable: 0 }, routes: Object.fromEntries(CHAINS.filter((c) => c !== "Ethereum").map((c) => [c, { fast: line, standard: line }])) })); } }];
  w.files = { historyPath: join(dir, "history", "rails.jsonl"), latestPath: join(dir, "site", "data", "latest.json") };
  w.part = (over = {}) => runBackfill({ readers: [reader("Ethereum", "usdt-ethereum"), reader("Tron", "usdt-tron")], rails: RAILS, cctp, makePortal: () => ({}), makeNet: () => ({}), ...w.files, deadline: w.clock + 100_000 * MIN, now: () => w.clock, log: quiet, onDay: ({ day }) => { w.saved.push(day); }, ...over });
  w.file = async (name) => readFile(join(dirname(w.files.historyPath), name), "utf8");
  w.rows = async (name) => (await w.file(name)).trim().split("\n").map((l) => JSON.parse(l));
  return w;
}

test("the window is the 90 days and the 7 CCTP days up to the last full day, which is left to the daily job", () => {
  const { days, cctpDays } = backfillWindow(NOW);
  assert.deepEqual([days.length, days[0], days.at(-1)], [89, "2026-12-13", "2026-09-16"]);
  assert.deepEqual([cctpDays.length, cctpDays.at(-1)], [6, "2026-12-08"]);
});

test("one part fills every missing day, newest first, with 8 fee samples, and 7 days of CCTP", async (t) => {
  const w = await world(t);
  const r = await w.part();
  assert.deepEqual([r.daysRead, r.finished, r.left, r.notRead], [89, true, [], []]);
  assert.equal((await w.rows("rails.jsonl")).length, 89 * 2);
  assert.equal((await w.rows("chains.jsonl")).length, 89 * 2);
  assert.equal((await w.rows("cctp.jsonl")).length, 6);
  assert.deepEqual([...w.samples], [FILL_SAMPLES]);
  assert.equal(w.saved[0], "2026-12-13");
  assert.equal(w.saved.length, 89, "each day is sent to main");
  assert.match(summary(r), /no other part is needed/);
});

test("a stopped part continues without reading a finished chain or day again", async (t) => {
  const w = await world(t);
  // the part dies right after the second day
  await assert.rejects(w.part({ onDay: ({ day }) => { if (day === "2026-12-12") throw new Error("the runner died"); } }), /runner died/);
  const first = [...w.reads];
  const r = await w.part();
  assert.ok(r.finished);
  assert.equal(new Set(w.reads).size, w.reads.length, "nothing is read twice");
  assert.equal(w.reads[first.length].slice(0, 10), "2026-12-11");
  const again = w.reads.length;
  await w.part();
  assert.equal(w.reads.length, again, "a part after the last one reads nothing");
});

test("within a day, only the chain that is missing is read again", async (t) => {
  const w = await world(t, { fail: (part, day) => (part === "Tron fees" && day === "2026-12-12" ? "SQD Portal 529 overloaded" : null) });
  await w.part();
  w.fail = () => null;
  const before = w.reads.length;
  const r = await w.part();
  assert.deepEqual(w.reads.slice(before), ["2026-12-12 Tron fees"]);
  assert.deepEqual(r.notRead, []);
  assert.deepEqual(JSON.parse(await w.file("not-read.json")), [], "a day that is read later leaves the list");
});

test("a day that cannot be read is listed with its reason, without addresses, and is tried last by the next part", async (t) => {
  const w = await world(t, { fail: (part, day) => (day === "2026-12-13" && part === "Tron speed" ? `bad answer 0x${"ab".repeat(20)}` : null), usd: (day) => (day === "2026-12-10" ? null : 0.03) });
  const r = await w.part({ deadline: NOW + 60 * MIN });
  assert.deepEqual(r.notRead.map((x) => [x.day, x.part]), [["2026-12-13", "Tron speed and outages"], ["2026-12-10", "Ethereum fees"], ["2026-12-10", "Tron fees"]]);
  assert.match(r.notRead[0].reason, /bad answer \[left out\]/);
  assert.match(r.notRead[1].reason, /empty samples/, "a refused row is listed too");
  assert.deepEqual(JSON.parse(await w.file("not-read.json")), r.notRead);
  assert.equal(r.finished, false);
  assert.match(summary(r), /2026-12-13 Tron speed and outages: bad answer/);
  const before = w.reads.length;
  const next = await w.part();
  assert.ok(next.finished, "every day was tried");
  assert.equal(w.reads[before].slice(0, 10), next.left[0] ?? r.left[0], "new days come first");
  assert.deepEqual(w.reads.slice(-3).map((x) => x.slice(0, 10)), ["2026-12-13", "2026-12-10", "2026-12-10"]);
});

test("a part stops at its time limit; what it did not reach is left for the next part, not listed as unreadable", async (t) => {
  const w = await world(t);
  w.fail = () => (w.clock >= NOW + 30 * MIN ? "SQD Portal 0 out_of_time: the job's deadline was reached before this read finished" : null);
  const r = await w.part({ deadline: NOW + 30 * MIN });
  assert.ok(w.clock <= NOW + 34 * MIN, "no new day starts after the limit");
  assert.equal(r.finished, false);
  assert.deepEqual(r.notRead, []);
  assert.match(summary(r), /days left, from 2026-12-\d\d back to 2026-09-16\. Start another part/);
});

test("a day that runs into its own limit is listed, and the part goes on", async (t) => {
  const w = await world(t, { fail: (part, day) => (day === "2026-12-13" && part === "Tron fees" ? "the job's deadline was reached" : null) });
  const r = await w.part();
  assert.ok(r.finished);
  assert.deepEqual(r.notRead.map((x) => `${x.day} ${x.part}`), ["2026-12-13 Tron fees"]);
});

test("a source that is down stops the part after 3 empty days instead of listing every day", async (t) => {
  const w = await world(t, { fail: () => "SQD Portal 503" });
  const r = await w.part();
  assert.match(r.stopped, /3 days in a row/);
  assert.equal(new Set(r.notRead.map((x) => x.day)).size, 3);
});

test("a fill keeps the rows on file: the daily job's rows are not read again or changed", async (t) => {
  const w = await world(t);
  const mine = { day: "2026-12-13", rail: "usdt-tron", median: 1.8, high: 1.9, transfers: 900 };
  await saveRows({ rows: [mine], rails: RAILS, ...w.files, now: NOW });
  await w.part();
  assert.equal((await w.rows("rails.jsonl")).find((r) => r.day === mine.day && r.rail === mine.rail).median, 1.8);
  assert.ok(!w.reads.includes("2026-12-13 Tron fees"));
});

test("a chain with one rail missing is read whole, but the rail already on file keeps its row", async (t) => {
  const w = await world(t);
  const rails = [RAILS[0], { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC", outages: true }];
  const mine = { day: "2026-12-13", rail: "usdt-ethereum", median: 0.05, high: 0.09, transfers: 900 };
  await saveRows({ rows: [mine], rails, ...w.files, now: NOW });
  const two = { chain: "Ethereum", rails: rails.map(({ id }) => ({ id })), readDay: async () => ({ fees: { "usdt-ethereum": transfers(0.03), "usdc-ethereum": transfers(0.02) } }) };
  await w.part({ readers: [two], rails, cctp: [] });
  const day = (await w.rows("rails.jsonl")).filter((r) => r.day === mine.day);
  assert.deepEqual(day.map((r) => [r.rail, r.median, r.transfers]), [["usdc-ethereum", 0.02, 40], ["usdt-ethereum", 0.05, 900]]);
});

test("days that failed before never stop a part, and refused rows do not count as a source that is down", async (t) => {
  const bad = new Set(["2026-12-13", "2026-12-12", "2026-12-11", "2026-12-10", "2026-12-09"]);
  const w = await world(t, { usd: (day) => (bad.has(day) ? null : 0.03), fail: (part, day) => (bad.has(day) && !part.endsWith("fees") ? "SQD Portal 503" : null) });
  const first = await w.part();
  assert.deepEqual([first.stopped, first.finished], [undefined, true]);
  w.fail = (part, day) => (day > "2026-12-09" && bad.has(day) ? "SQD Portal 503" : null);
  w.usd = () => 0.03;
  const r = await w.part();
  assert.equal(r.stopped, undefined);
  assert.ok(!r.notRead.some((x) => x.day === "2026-12-09"), "the oldest one was tried too");
});

test("a part stops when sending the day says so, and an accepted jump is written", async (t) => {
  const w = await world(t, { usd: (day) => (day < "2026-12-08" ? 3 : 0.03) });
  const r = await w.part({ onDay: ({ day }) => (day === "2026-12-12" ? "the code changed" : null) });
  assert.deepEqual([r.stopped, r.daysRead], ["the code changed", 2]);
  const no = await w.part();
  assert.match(summary(no), /very large jump.*[\s\S]*accept_jump/);
  const yes = await w.part({ acceptJump: ["usdt-ethereum", "usdt-tron"] });
  assert.deepEqual(yes.notRead, []);
});

test("the jump check of a past day uses the nearest days on both sides", () => {
  const history = ["11", "12", "13"].map((d) => ({ day: `2026-12-${d}`, rail: "usdt-tron", median: 1.8 }));
  const row = { day: "2026-12-10", rail: "usdt-tron", median: 0.01, high: 0.02, transfers: 40 };
  assert.equal(checkRow(row, history), null, "the daily job only looks back");
  assert.match(checkRow(row, history, { around: true }), /very large jump.*nearest to it/);
});

test("every fee reader reads the number of samples it is asked for", async () => {
  const d0 = Date.parse("2026-12-09T00:00:00Z") / 1000;
  for (const [make, opts] of [[makeEvmReader, { chain: "Ethereum", rails: [{ id: "a", coin: "USDT", token: "0x01" }] }], [makeTronReader, { chain: "Tron", rails: [{ id: "a", coin: "USDT", contract: "41" }] }], [makeSolanaReader, { rails: [{ id: "a", coin: "USDT", mint: "m" }] }]]) {
    for (const [samples, want] of [[undefined, 24], [8, 8]]) {
      const starts = [];
      const portal = { blockAt: async (_, s) => Math.floor((s - d0) / 2) + 10, stream: async (_d, _q, from) => { starts.push(from); return []; } };
      await make({ dataset: "x", gasCoin: "c", ...opts }).readDay({ day: "2026-12-09", portal, priceOf: async () => 1, samples }).catch(() => {}); // Tron fails on an empty day, after its reads
      assert.equal(starts.length, want, `${opts.chain ?? "Solana"} ${samples}`);
      if (samples) assert.ok(Math.abs(Math.max(...starts) - 43_200 * (7 / 8)) < 20, "spread over the whole day");
    }
  }
});

// ── never two at once, and no daily run lost ──
const run = (id, o) => ({ id, name: "daily-rails", status: "completed", conclusion: "success", event: "schedule", html_url: `https://github.com/o/r/actions/runs/${id}`, created_at: "2026-12-15T03:00:00Z", updated_at: "2026-12-15T04:00:00Z", ...o });
const waiting = { status: "pending", conclusion: null };

test("a part does not start while a daily run or another part is running or waiting", () => {
  assert.equal(startProblem([run(1), run(2, { status: "in_progress", conclusion: null, name: "backfill" })], "2"), null, "its own run does not count");
  assert.match(startProblem([run(1, waiting)], "2"), /daily-rails is waiting .*Start this part again/);
  assert.match(startProblem([run(3, { status: "in_progress", conclusion: null, name: "backfill" })], "2"), /backfill is running/);
});

test("a daily slot that was cancelled while waiting is started again, unless a later slot is in its place", () => {
  const since = "2026-12-15T08:00:00Z";
  const lost = run(5, { conclusion: "cancelled", created_at: "2026-12-15T09:00:00Z", updated_at: "2026-12-15T10:00:00Z" });
  assert.deepEqual(lostDaily([run(1)], since), { start: false, problem: null });
  assert.deepEqual(lostDaily([run(1), lost], since), { start: true, problem: null });
  assert.deepEqual(lostDaily([lost, run(6, { ...waiting, created_at: "2026-12-15T10:00:00Z" })], since), { start: false, problem: null });
  assert.match(lostDaily([lost, run(6, { ...waiting, event: "workflow_dispatch", created_at: "2026-12-15T10:00:00Z" })], since).problem, /another daily run is in its place/);
  assert.match(lostDaily([{ ...lost, event: "workflow_dispatch" }], since).problem, /started by hand was cancelled/);
  const both = lostDaily([lost, { ...lost, id: 7, event: "workflow_dispatch" }], since);
  assert.ok(both.start && /started by hand/.test(both.problem), "a lost slot is started again also when a run by hand was lost");
  assert.deepEqual(lostDaily([{ ...lost, updated_at: "2026-12-15T07:00:00Z" }], since), { start: false, problem: null }, "a run cancelled before the part is not ours");
});

test("the queue check asks GitHub for both workflows and starts the daily job on main", async () => {
  const calls = [];
  const gh = (daily) => async (method, path, body) => {
    calls.push([method, path, body]);
    if (path === "/actions/runs/9") return { created_at: "2026-12-15T08:00:00Z" };
    return { workflow_runs: path.includes("daily.yml") ? daily : [run(9, { ...waiting, name: "backfill" })] };
  };
  await queue({ mode: "before", gh: gh([run(1)]), ownId: "9", log: quiet });
  await assert.rejects(queue({ mode: "before", gh: gh([run(1, waiting)]), ownId: "9", log: quiet }), /waiting/);
  calls.length = 0;
  await queue({ mode: "after", gh: gh([run(5, { conclusion: "cancelled", created_at: "2026-12-15T09:00:00Z", updated_at: "2026-12-15T10:00:00Z" })]), ownId: "9", log: quiet });
  assert.deepEqual(calls.at(-1), ["POST", "/actions/workflows/daily.yml/dispatches", { ref: "main" }]);
});

test("the workflow: by hand only, in the daily job's group, under 5 hours, and it checks the queue before and after", async () => {
  const yml = await readFile(new URL("../.github/workflows/backfill.yml", import.meta.url), "utf8");
  const daily = await readFile(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
  const job = (name) => yml.split(new RegExp(`^  ${name}:$`, "m"))[1].split(/^  \w+:$/m)[0];
  assert.doesNotMatch(yml, /schedule:|cron/);
  assert.match(job("part"), /concurrency:\s+group: daily\s+cancel-in-progress: false/);
  assert.match(daily, /group: daily/);
  const part = Number(job("part").match(/^ {4}timeout-minutes: (\d+)/m)[1]), step = Number(job("part").match(/^ {8}timeout-minutes: (\d+)/m)[1]);
  const { MAX_MINUTES } = { MAX_MINUTES: Number((await readFile(new URL("./run-backfill.mjs", import.meta.url), "utf8")).match(/MAX_MINUTES = (\d+)/)[1]) };
  assert.ok(MAX_MINUTES < step && step < part && part < 300, `${MAX_MINUTES} ${step} ${part}`);
  for (const name of ["before", "after"]) {
    assert.match(job(name), new RegExp(`backfill-queue\\.mjs ${name}`));
    assert.doesNotMatch(job(name), /concurrency:/, "outside the group, so it never takes the waiting run's place");
  }
  assert.match(job("after"), /if: always\(\)/);
  assert.match(job("part"), /if: always\(\) && steps\.tests\.outcome == 'success'\s+run: bash build\/commit-backfill\.sh/);
});

test("sending a part's days to main passes the supply and fast capacity rows to the merge, as the daily job does", async () => {
  const sh = await readFile(new URL("./commit-backfill.sh", import.meta.url), "utf8");
  assert.match(sh, /for f in rails chains cctp supply capacity; do/);
  assert.match(sh, /node build\/merge-rows\.mjs .* "\$tmp\/cctp-ours\.jsonl" "\$tmp\/supply-base\.jsonl" "\$tmp\/supply-ours\.jsonl" "\$tmp\/capacity-base\.jsonl" "\$tmp\/capacity-ours\.jsonl"/);
});

test("the backfill reads CCTP from all 4 chains, so all 12 routes, and never writes a fast capacity", async (t) => {
  const { CCTP_READERS } = await import("./rails.mjs");
  assert.deepEqual(CCTP_READERS.map((r) => r.source).sort(), [...CHAINS].sort());
  assert.match(await readFile(new URL("./run-backfill.mjs", import.meta.url), "utf8"), /cctp: CCTP_READERS/);
  const w = await world(t);
  await w.part();
  await assert.rejects(w.file("capacity.jsonl"), { code: "ENOENT" }); // it is a figure of today only
});
