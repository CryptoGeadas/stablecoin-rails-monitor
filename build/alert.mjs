// Alert step for the daily job: keeps ONE GitHub issue, "Daily update problems" (label
// "pipeline"), in sync with the run. Problems open the issue, or comment on the open one; the
// first clean run comments and closes it. Uses the GITHUB_TOKEN every Action already has; no
// other key. Totals only: anything that looks like an address or a hash is taken out of the text.
//
//   runProblems({ status, steps: { tests, daily, commit } }) → ["…"]: one line per problem
//     status = the daily step's report (daily.mjs STATUS_PATH), or null if it never wrote one;
//     steps = the outcome of the tests, daily and commit steps ("success", "failure", "skipped",
//     "cancelled"). Anything but a clean read that reached main is a problem, and so is a recent
//     day a rail still has no row for (status.gaps), so the issue only closes when all is well.
//   decideAlert(problems, openIssue) → "create" | "comment" | "close" | "none"
//   alertBody({ problems, runUrl }) → the issue or comment text
//   syncAlert({ gh, problems, runUrl }) → the action taken
//
// Run (in CI): GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo STATUS_PATH=… TESTS_OUTCOME=…
//   DAILY_OUTCOME=… COMMIT_OUTCOME=… node build/alert.mjs

import { readFile } from "node:fs/promises";

export const ALERT_TITLE = "Daily update problems";
export const LABEL = "pipeline";

// 0x… of 32 hex characters or more (EVM addresses and hashes); base58 of 32 or more (Solana, Tron)
const SECRET_LIKE = /0x[0-9a-fA-F]{32,}|\b[1-9A-HJ-NP-Za-km-z]{32,}\b/g;
export const tidy = (s) => String(s).replace(SECRET_LIKE, "[left out]");

export function runProblems({ status, steps }) {
  const out = [];
  if (steps.tests !== "success") out.push(`The tests did not pass (${steps.tests}), so no day was read.`);
  else if (steps.daily !== "success" && steps.daily !== "failure") out.push(`The daily step did not finish (${steps.daily}): the run was stopped or hit its time limit. Chains read before that are kept.`);
  else if (!status) out.push(`The daily step stopped before it wrote its report (${steps.daily}). Chains read before that are kept.`);
  if (status) {
    if (status.error) out.push(`The daily step stopped (${status.day}): ${status.error}`);
    for (const f of status.failed ?? []) out.push(`${f.chain}${f.part ? ` ${f.part}` : ""}: not read for ${status.day}: ${f.reason}`);
    for (const r of status.refused ?? []) out.push(`${r.rail}: not written for ${status.day}: ${r.reason}`);
    for (const g of status.gaps ?? []) if (g.day !== status.day) out.push(`${g.day}: still no data for ${g.rails.join(", ")}. Start the workflow by hand with this day to read it.`);
    if (steps.daily === "failure" && !(status.error || status.failed?.length || status.refused?.length)) out.push(`The daily step failed after it wrote its report (${status.day}).`);
  }
  if (steps.tests === "success" && steps.commit !== "success") out.push(`The data commit did not finish (${steps.commit}): the rows read by this run may not be on main.`);
  return out.map(tidy);
}

export function decideAlert(problems, openIssue) {
  if (problems.length) return openIssue ? "comment" : "create";
  return openIssue ? "close" : "none";
}

export function alertBody({ problems, runUrl }) {
  return [
    `${problems.length} problem${problems.length === 1 ? "" : "s"} in the daily update:`,
    ...problems.map((p) => `- ${tidy(p)}`),
    "",
    "Rails that were not updated kept their last good data; the page shows them with \"Data from [date]\". The 11:17 UTC slot, or a run started by hand, reads only what is still missing.",
    "",
    runUrl ? `Run log: ${runUrl}` : "",
  ].join("\n").trim();
}

export async function syncAlert({ gh, problems, runUrl }) {
  const open = (await gh("GET", `/issues?state=open&labels=${LABEL}&per_page=50`)).find((i) => i.title === ALERT_TITLE && !i.pull_request) ?? null;
  const action = decideAlert(problems, open);
  if (action === "create") await gh("POST", "/issues", { title: ALERT_TITLE, body: alertBody({ problems, runUrl }), labels: [LABEL] });
  else if (action === "comment") await gh("POST", `/issues/${open.number}/comments`, { body: alertBody({ problems, runUrl }) });
  else if (action === "close") {
    await gh("POST", `/issues/${open.number}/comments`, { body: `Resolved: this run was clean.${runUrl ? `\n\nRun log: ${runUrl}` : ""}` });
    await gh("PATCH", `/issues/${open.number}`, { state: "closed", state_reason: "completed" });
  }
  return action;
}

// GitHub's issues API for this repo. Throws on any answer that is not ok. A write is never tried
// again: a repeated POST could open the same issue twice.
export function githubIssues({ repo, token, fetchImpl = fetch }) {
  return async function gh(method, path, body) {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "stablecoin-rails-monitor-alert" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`GitHub API ${method} ${path}: HTTP ${res.status}: ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
}

if (process.argv[1]?.endsWith("alert.mjs")) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_SERVER_URL: server, GITHUB_RUN_ID: runId, STATUS_PATH, TESTS_OUTCOME, DAILY_OUTCOME, COMMIT_OUTCOME } = process.env;
  try {
    if (!token || !repo) throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY are needed");
    let status = null;
    try { status = JSON.parse(await readFile(STATUS_PATH, "utf8")); } catch (e) { console.error(`No daily report (${e.message})`); }
    const problems = runProblems({ status, steps: { tests: TESTS_OUTCOME, daily: DAILY_OUTCOME, commit: COMMIT_OUTCOME } });
    const runUrl = runId ? `${server}/${repo}/actions/runs/${runId}` : "";
    const action = await syncAlert({ gh: githubIssues({ repo, token }), problems, runUrl });
    console.log(`Alert: ${action}; ${problems.length} problem(s).${problems.map((p) => `\n- ${p}`).join("")}`);
  } catch (e) {
    console.error(`::error::Alert step failed: ${e.message}`);
    process.exitCode = 1;
  }
}
