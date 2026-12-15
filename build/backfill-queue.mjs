// Keeps the backfill from losing a daily run. Both use the concurrency group "daily", so they never
// run at the same time: a daily slot that comes while a part is running waits for it. But GitHub
// keeps only ONE waiting run per group, and a newer one cancels it without a word. So:
//
//   node build/backfill-queue.mjs before   (first job of backfill.yml, outside the group)
//     Refuses to start a part while a daily run or another part is running or waiting, because the
//     new part would take the place of the one that waits.
//   node build/backfill-queue.mjs after    (last job, also after a failed part)
//     Looks for daily runs that were cancelled while the part was there. A cancelled slot with a
//     later slot behind it is fine: that one reads the same day. Otherwise the daily job is started
//     again, or, when it cannot be, the run fails with what to do.
//
// A day that was missed all the same is named in the "Daily update problems" issue by the next
// daily run (job.mjs, gaps).
//   startProblem(runs, ownId) → null or the reason a part may not start now
//   lostDaily(dailyRuns, since) → { start: bool, problem: text | null }
import { githubIssues } from "./alert.mjs";

export const DAILY = "daily.yml";
export const BACKFILL = "backfill.yml";
const active = (r) => r.status !== "completed";

export function startProblem(runs, ownId) {
  const other = runs.find((r) => active(r) && String(r.id) !== String(ownId));
  return other ? `${other.name} is ${other.status === "in_progress" ? "running" : "waiting"} (${other.html_url}). Start this part again when it has finished.` : null;
}

export function lostDaily(runs, since) {
  const cancelled = runs.filter((r) => r.conclusion === "cancelled" && r.updated_at >= since);
  const byHand = cancelled.find((r) => r.event === "workflow_dispatch");
  const slot = lostSlot(runs, cancelled.filter((r) => r.event !== "workflow_dispatch"));
  if (!byHand) return slot;
  return { start: slot.start, problem: [slot.problem, `A daily run started by hand was cancelled while a backfill part was there (${byHand.html_url}). Start it again, unless you cancelled it yourself.`].filter(Boolean).join(" ") };
}

// the scheduled slots among them
function lostSlot(runs, cancelled) {
  const last = cancelled.reduce((m, r) => (!m || r.created_at > m.created_at ? r : m), null);
  if (!last || runs.some((r) => r.event === "schedule" && r.created_at > last.created_at && r.conclusion !== "cancelled")) return { start: false, problem: null };
  // a run by hand may be for another day, and a new run would cancel it if it waits
  if (runs.some(active)) return { start: false, problem: `A daily slot was cancelled (${last.html_url}) and another daily run is in its place. If the last full day is still missing after it, start daily-rails by hand.` };
  return { start: true, problem: null };
}

export async function main({ mode, gh, ownId, log = console }) {
  const runsOf = async (file) => (await gh("GET", `/actions/workflows/${file}/runs?per_page=50`)).workflow_runs;
  if (mode === "before") {
    const why = startProblem([...(await runsOf(DAILY)), ...(await runsOf(BACKFILL))], ownId);
    if (why) throw new Error(why);
    log.log("No daily run or other part is running or waiting.");
  } else if (mode === "after") {
    const own = await gh("GET", `/actions/runs/${ownId}`);
    const { start, problem } = lostDaily(await runsOf(DAILY), own.created_at);
    if (start) await gh("POST", `/actions/workflows/${DAILY}/dispatches`, { ref: "main" });
    log.log(start ? "A daily slot was cancelled while this part was there: the daily job is started again." : "No daily slot has to be started again.");
    if (problem) throw new Error(problem);
  } else throw new Error(`usage: node build/backfill-queue.mjs before|after, not "${mode}"`);
}

if (process.argv[1]?.endsWith("backfill-queue.mjs")) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: ownId } = process.env;
  try {
    if (!token || !repo || !ownId) throw new Error("GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID are needed");
    await main({ mode: process.argv[2], gh: githubIssues({ repo, token }), ownId });
  } catch (e) {
    console.error(`::error::${e.message}`);
    process.exitCode = 1;
  }
}
