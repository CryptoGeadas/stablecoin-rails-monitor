// Tests for the "Daily update problems" issue (alert.mjs), against a fake GitHub. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALERT_TITLE, LABEL, runProblems, decideAlert, alertBody, syncAlert } from "./alert.mjs";

const clean = { day: "2026-12-10", nothingToDo: false, read: ["Ethereum", "Tron"], failed: [], refused: [] };
const ok = { tests: "success", daily: "success", commit: "success" };

test("a clean run has no problems; a failed chain, a refused row or a step that did not finish each is one", () => {
  assert.deepEqual(runProblems({ status: clean, steps: ok }), []);
  assert.deepEqual(runProblems({ status: { ...clean, nothingToDo: true, read: [] }, steps: ok }), []);
  const p = runProblems({ status: { ...clean, failed: [{ chain: "Tron", reason: "SQD Portal 529 overloaded" }], refused: [{ rail: "usdc-base", reason: "very large jump" }] }, steps: { ...ok, daily: "failure" } });
  assert.deepEqual(p, ["Tron: not read for 2026-12-10: SQD Portal 529 overloaded", "usdc-base: not written for 2026-12-10: very large jump"]);
  assert.match(runProblems({ status: null, steps: { ...ok, daily: "failure" } })[0], /stopped before it wrote its report/);
  assert.match(runProblems({ status: { day: "2026-12-10", error: "history row 3: bad day" }, steps: { ...ok, daily: "failure" } })[0], /stopped \(2026-12-10\): history row 3: bad day/);
  assert.match(runProblems({ status: null, steps: { tests: "failure", daily: "skipped", commit: "skipped" } })[0], /tests did not pass/);
});

test("the issue never closes while the rows are not on main or the run was cut off", () => {
  for (const commit of ["failure", "cancelled", "skipped"]) assert.match(runProblems({ status: clean, steps: { ...ok, commit } }).join(), /data commit did not finish/, commit);
  assert.match(runProblems({ status: null, steps: { ...ok, daily: "cancelled" } }).join(), /did not finish \(cancelled\)/);
});

test("a recent day a rail still has no row for keeps the issue open, even when this run was clean", () => {
  const p = runProblems({ status: { ...clean, day: "2026-12-11", gaps: [{ day: "2026-12-09", rails: ["usdt-tron"] }] }, steps: ok });
  assert.deepEqual(p, ["2026-12-09: still no data for usdt-tron. Start the workflow by hand with this day to read it."]);
  // the run's own day is already named by its failed chain, not twice
  assert.equal(runProblems({ status: { ...clean, failed: [{ chain: "Tron", reason: "x" }], gaps: [{ day: "2026-12-10", rails: ["usdt-tron"] }] }, steps: { ...ok, daily: "failure" } }).length, 1);
});

test("problems open the issue, or comment on the open one; a clean run closes it; otherwise nothing", () => {
  assert.equal(decideAlert(["x"], null), "create");
  assert.equal(decideAlert(["x"], { number: 9 }), "comment");
  assert.equal(decideAlert([], { number: 9 }), "close");
  assert.equal(decideAlert([], null), "none");
});

test("the issue text lists the problems and the run, with no address or hash in it", () => {
  const body = alertBody({ problems: ["Solana: not read for 2026-12-10: bad tx 5VERv8NMvzbJMEkV8xnrLkEaWRtSz2CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW", "Base: block 0x" + "ab".repeat(32)], runUrl: "https://github.com/o/r/actions/runs/1" });
  assert.match(body, /2 problem/);
  assert.match(body, /actions\/runs\/1/);
  assert.doesNotMatch(body, /5VERv8NMvzbJ/);
  assert.doesNotMatch(body, /abababababab/);
  assert.match(body, /kept their last good data/);
});

// a fake GitHub issues API that records the calls
function fakeGitHub(openIssues = []) {
  const calls = [];
  const gh = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === "GET") return openIssues;
    if (method === "POST" && path === "/issues") return { number: 77 };
    return {};
  };
  return { gh, calls };
}

test("a run with problems opens one issue with the pipeline label", async () => {
  const { gh, calls } = fakeGitHub([]);
  assert.equal(await syncAlert({ gh, problems: ["Tron: not read"], runUrl: "" }), "create");
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.path, "/issues");
  assert.equal(post.body.title, ALERT_TITLE);
  assert.deepEqual(post.body.labels, [LABEL]);
  assert.match(calls[0].path, /state=open&labels=pipeline/);
});

test("a second run with problems comments on the open issue instead of opening another", async () => {
  const { gh, calls } = fakeGitHub([{ number: 5, title: "Other", pull_request: undefined }, { number: 9, title: ALERT_TITLE }]);
  assert.equal(await syncAlert({ gh, problems: ["Tron: not read"], runUrl: "" }), "comment");
  assert.deepEqual(calls.slice(1).map((c) => `${c.method} ${c.path}`), ["POST /issues/9/comments"]);
});

test("a clean run comments and closes the open issue", async () => {
  const { gh, calls } = fakeGitHub([{ number: 9, title: ALERT_TITLE }]);
  assert.equal(await syncAlert({ gh, problems: [], runUrl: "" }), "close");
  assert.deepEqual(calls.slice(1).map((c) => `${c.method} ${c.path}`), ["POST /issues/9/comments", "PATCH /issues/9"]);
  assert.equal(calls[2].body.state, "closed");
});

test("a clean run with no open issue touches nothing", async () => {
  const { gh, calls } = fakeGitHub([]);
  assert.equal(await syncAlert({ gh, problems: [], runUrl: "" }), "none");
  assert.equal(calls.length, 1);
});

test("a pull request with the same title is not the alert issue", async () => {
  const { gh, calls } = fakeGitHub([{ number: 4, title: ALERT_TITLE, pull_request: {} }]);
  assert.equal(await syncAlert({ gh, problems: ["x"], runUrl: "" }), "create");
  assert.ok(!calls.some((c) => c.path.startsWith("/issues/4")));
});

// the report the daily job writes is what the alert reads
import { runDaily } from "./job.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a real daily run with a failed chain and a refused rail gives one problem line for each", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "alert-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const many = (usd) => Array.from({ length: 40 }, () => ({ usd, newWallet: false }));
  const readers = [
    { chain: "Tron", rails: [{ id: "usdt-tron" }], readDay: async () => { throw new Error("SQD Portal 529 overloaded"); } },
    { chain: "Ethereum", rails: [{ id: "usdt-ethereum" }, { id: "usdc-ethereum" }], readDay: async () => ({ fees: { "usdt-ethereum": many(0.03), "usdc-ethereum": [] } }) },
  ];
  const rails = [{ id: "usdt-ethereum", chain: "Ethereum", coin: "USDT" }, { id: "usdc-ethereum", chain: "Ethereum", coin: "USDC" }, { id: "usdt-tron", chain: "Tron", coin: "USDT" }];
  const quiet = { log() {}, error() {}, warn() {} };
  const r = await runDaily({ day: "2026-12-09", readers, rails, historyPath: join(dir, "h.jsonl"), latestPath: join(dir, "l.json"), now: Date.parse("2026-12-10T03:17:00Z"), log: quiet });
  const status = JSON.parse(JSON.stringify({ day: r.day, nothingToDo: r.nothingToDo, read: r.read, failed: r.failed, refused: r.refused, gaps: r.gaps }));
  const p = runProblems({ status, steps: { ...ok, daily: "failure" } });
  assert.equal(p.length, 2);
  assert.match(p[0], /^Tron: not read for 2026-12-09: SQD Portal 529/);
  assert.match(p[1], /^usdc-ethereum: not written for 2026-12-09: empty samples/);
});

test("a failed speed and outage read names its part", () => {
  const p = runProblems({ status: { ...clean, failed: [{ chain: "BNB Chain", part: "speed and outages", reason: "SQD Portal 0 out_of_time" }] }, steps: { ...ok, daily: "failure" } });
  assert.deepEqual(p, ["BNB Chain speed and outages: not read for 2026-12-10: SQD Portal 0 out_of_time"]);
});

test("a status page that could not be read is one problem, named as that chain's incidents", () => {
  const p = runProblems({ status: { ...clean, failed: [{ chain: "Base", part: "incidents", reason: "https://status.base.org/api/v2/incidents.json: timed out after 15 s" }] }, steps: { ...ok, daily: "failure" } });
  assert.deepEqual(p, ["Base incidents: not read for 2026-12-10: https://status.base.org/api/v2/incidents.json: timed out after 15 s"]);
});
