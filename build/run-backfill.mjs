// Backfill command: one part of the backfill (backfill.mjs), run by .github/workflows/backfill.yml.
//   node build/run-backfill.mjs
// Environment (all optional):
//   PART_MINUTES         how long this part reads (default 240, at most MAX_MINUTES)
//   SAVE_COMMAND         a script run with bash after each day with new rows (commit-backfill.sh in
//                        the workflow). If it fails, the rows stay on disk and go with the next day.
//   ACCEPT_JUMP          rail ids, separated by commas, whose very large jump the owner has checked
//   GITHUB_STEP_SUMMARY  the run's summary page, which GitHub sets
// If the build's code on main changed during the part, the part stops after sending its rows: the
// next part then runs the new code. Exits 1 when the part stopped early. A single day that cannot be read is
// a warning: it is listed in history/not-read.json and in the summary.
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { appendFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createPortal } from "./portal.mjs";
import { makePriceOf } from "./prices.mjs";
import { READERS, RAILS, CCTP_READERS } from "./rails.mjs";
import { createCctpNet } from "./readers/cctp.mjs";
import { runBackfill, summary } from "./backfill.mjs";

export const MAX_MINUTES = 270; // the job itself is stopped at 290, under the 5 hours a part may take
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { PART_MINUTES = "240", ACCEPT_JUMP = "", SAVE_COMMAND, GITHUB_STEP_SUMMARY } = process.env;

try {
  const minutes = Number(PART_MINUTES);
  if (!(minutes > 0 && minutes <= MAX_MINUTES)) throw new Error(`PART_MINUTES must be a number above 0 and at most ${MAX_MINUTES}, not "${PART_MINUTES}"`);
  const acceptJump = ACCEPT_JUMP.split(",").map((x) => x.trim()).filter(Boolean);
  const unknown = acceptJump.filter((id) => !RAILS.some((r) => r.id === id));
  if (unknown.length) throw new Error(`ACCEPT_JUMP: no rail named ${unknown.join(", ")}`);
  const git = (...args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  const start = SAVE_COMMAND && git("rev-parse", "HEAD").stdout.trim();
  const onDay = SAVE_COMMAND && (({ day }) => {
    const r = spawnSync("bash", [SAVE_COMMAND], { cwd: ROOT, stdio: "inherit", timeout: 5 * 60_000 });
    if (r.status !== 0) console.error(`::warning::${day}: not sent to main yet (${r.error?.message ?? `exit ${r.status}`}); it goes with the next day`);
    return git("diff", "--quiet", start, "HEAD", "--", "build").status === 0 ? null : "the build's code changed on main during this part";
  });
  const result = await runBackfill({
    readers: READERS, rails: RAILS, cctp: CCTP_READERS, priceOf: makePriceOf(),
    makePortal: createPortal, makeNet: createCctpNet,
    historyPath: join(ROOT, "history", "rails.jsonl"), latestPath: join(ROOT, "site", "data", "latest.json"),
    deadline: Date.now() + minutes * 60_000, acceptJump, onDay,
  });
  const text = summary(result);
  console.log(text);
  if (GITHUB_STEP_SUMMARY) await appendFile(GITHUB_STEP_SUMMARY, `## Backfill\n\n${text}\n`);
  if (result.notRead.length) console.error(`::warning::${result.notRead.length} parts of days could not be read; see the summary`);
  if (result.stopped) { console.error(`::error::${result.stopped}`); process.exitCode = 1; }
} catch (e) {
  console.error(`::error::${e.message}`);
  process.exitCode = 1;
}
