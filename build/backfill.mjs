// Backfill core: fills the past days that are missing from the history, one part at a time.
// The command is run-backfill.mjs; the workflow is backfill.yml, started by hand.
//
//   backfillWindow(now) → { days: [day], cctpDays: [day] }, newest first
//     The FILL_DAYS days of fees and outages, and the LINE_DAYS days of CCTP, that end on the last
//     full day. That last day itself is left to the daily job, which reads it with 24 samples.
//   missingParts({ day, cctp: bool, readers, sources, history, chainHistory, cctpHistory }) →
//     [{ part, chain, rails? }]: what has no row yet on that day, for example "Tron fees"
//   runBackfill({ readers, rails, cctp, makePortal, makeNet, priceOf, historyPath, latestPath,
//       notReadPath?, deadline, dayMinutes?, acceptJump?, now?, log?, onDay? }) →
//     { daysRead, rowsSaved, finished, left: [day], notRead: [{ day, part, reason, tried }], stopped? }
//
// How a part works:
//   • Each day goes through the daily job's own runDaily, so it reads only the parts with no row,
//     checks every row and saves each chain as soon as it is read. A stopped part therefore
//     continues where it ended: a finished chain and day is never read again.
//   • Days are read newest first: the 30-day cost fills up first, and the days that are close to
//     leaving the 90 days come last. A day that failed before is tried again after all the others.
//   • onDay({ day }) runs after each day with new rows: the workflow sends them to main there. If it
//     returns a reason, the part stops there.
//   • acceptJump: rail ids whose very large jump the owner has checked and accepts, as in job.mjs.
//   • deadline (ms, on the now() clock) ends the part. What was not reached by then is left for the
//     next part; it is not a day that cannot be read. One day takes dayMinutes at most.
//   • A day that cannot be read, or whose row is refused, is listed with its reason in notReadPath
//     (history/not-read.json) until a later read fills it or it leaves the window.
//   • EMPTY_DAYS new days in a row where every read failed stop the part: the source is down, and
//     going on would only list every day as not read. Days that are tried again never stop it.

import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runDaily, previousDay, listedReaders, chainsPathOf, cctpPathOf, supplyPathOf, SPEED_PART, CCTP_PART } from "./job.mjs";
import { readHistory, readChainHistory, readCctpHistory, readSupplyHistory } from "./history.mjs";
import { HISTORY_DAYS } from "./publish.mjs";
import { LINE_DAYS } from "./cctp.mjs";
import { tidy } from "./alert.mjs";

export const FILL_DAYS = HISTORY_DAYS;
export const FILL_SAMPLES = 8;
export const DAY_MINUTES = 40;
export const EMPTY_DAYS = 3;
export const notReadPathOf = (historyPath) => join(dirname(historyPath), "not-read.json");

const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function backfillWindow(now) {
  const last = previousDay(now);
  const back = (n) => Array.from({ length: n - 1 }, (_, i) => shift(last, -(i + 1)));
  return { days: back(FILL_DAYS), cctpDays: back(LINE_DAYS) };
}

export function missingParts({ day, cctp, readers, sources, history, chainHistory, cctpHistory }) {
  const has = (rows, key, name) => rows.some((r) => r.day === day && r[key] === name);
  return [
    ...readers.flatMap((r) => {
      const rails = r.rails.map((x) => x.id).filter((id) => !has(history, "rail", id));
      return [
        ...(rails.length ? [{ part: `${r.chain} fees`, chain: r.chain, rails }] : []),
        ...(typeof r.readSpeed === "function" && !has(chainHistory, "chain", r.chain) ? [{ part: `${r.chain} ${SPEED_PART}`, chain: r.chain }] : []),
      ];
    }),
    ...(cctp ? sources.filter((s) => !has(cctpHistory, "source", s)).map((s) => ({ part: `${s} ${CCTP_PART}`, chain: s })) : []),
  ];
}

// why a part of the day has no row, from runDaily's report
function reasonOf(m, report) {
  const failed = report.failed.find((f) => (f.part ? `${f.chain} ${f.part}` : `${f.chain} fees`) === m.part);
  if (failed) return failed.reason;
  const refused = report.refused.filter((x) => x.rail === m.part || m.rails?.includes(x.rail));
  return refused.map((x) => (m.rails ? `${x.rail}: ${x.reason}` : x.reason)).join("; ") || "no reason was given";
}

export async function readNotRead(path) {
  let text;
  try { text = await readFile(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
  let list;
  try { list = JSON.parse(text); } catch { throw new Error(`${path} is not valid JSON`); }
  if (!Array.isArray(list)) throw new Error(`${path} is not a list`);
  return list;
}
async function writeNotRead(path, list) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify(list, null, 1) + "\n");
  await rename(`${path}.tmp`, path);
}

export async function runBackfill({ readers, rails, cctp = [], makePortal, makeNet, priceOf, historyPath, latestPath, notReadPath = notReadPathOf(historyPath), deadline, dayMinutes = DAY_MINUTES, acceptJump = [], now = Date.now, log = console, onDay }) {
  const { days, cctpDays } = backfillWindow(now());
  const withCctp = new Set(cctpDays);
  const onFile = async () => ({ history: await readHistory(historyPath), chainHistory: await readChainHistory(chainsPathOf(historyPath)), cctpHistory: await readCctpHistory(cctpPathOf(historyPath)) });
  const supplyHistory = await readSupplyHistory(supplyPathOf(historyPath));
  const active = listedReaders({ readers, rails, supplyHistory }), sources = cctp.map((r) => r.source);
  const missing = (day, files) => missingParts({ day, cctp: withCctp.has(day), readers: active, sources, ...files });

  let files = await onFile();
  const before = await readNotRead(notReadPath);
  // only what is still missing, and still in the window, stays on the list
  let notRead = before.filter((x) => days.includes(x.day) && missing(x.day, files).some((m) => m.part === x.part));
  const keep = async () => { if (notRead.length || before.length) await writeNotRead(notReadPath, notRead); };
  await keep();
  const listed = (day, part) => notRead.some((x) => x.day === day && x.part === part);
  const todo = days.filter((d) => missing(d, files).length);
  const isNew = (d) => missing(d, files).some((m) => !listed(d, m.part));
  const fresh = todo.filter(isNew), again = todo.filter((d) => !fresh.includes(d));
  log.log(`${todo.length} of ${days.length} days still miss something (${again.length} of them could not be read before and are tried last)`);

  let daysRead = 0, rowsSaved = 0, empty = 0, stopped;
  for (const day of [...fresh, ...again]) {
    if (now() >= deadline) break;
    const dayEnd = Math.min(deadline, now() + dayMinutes * 60_000);
    const net = cctp.length && withCctp.has(day) ? makeNet({ deadline: dayEnd }) : undefined;
    const r = await runDaily({ day, readers, rails, portal: makePortal({ deadline: dayEnd }), priceOf, historyPath, latestPath, now: now(), log, cctp: net ? cctp : [], net, deadline: dayEnd, acceptJump, samples: FILL_SAMPLES, jumpAround: true });
    const saved = r.rows.length + r.chainRows.length + r.cctpRows.length;
    rowsSaved += saved;
    files = await onFile();
    const still = missing(day, files).map((m) => ({ day, part: m.part, reason: tidy(reasonOf(m, r)), tried: new Date(now()).toISOString().slice(0, 10) }));
    // the part's own time ran out: those reads were cut off, they did not fail
    const cut = (x) => dayEnd === deadline && (now() >= deadline || /deadline was reached/.test(x.reason));
    notRead = [...notRead.filter((x) => x.day !== day || still.some((s) => s.part === x.part && cut(s))), ...still.filter((x) => !cut(x))]
      .sort((a, b) => (a.day === b.day ? (a.part < b.part ? -1 : 1) : a.day < b.day ? 1 : -1));
    await keep();
    if (!still.length) daysRead++;
    if (saved) stopped = (await onDay?.({ day })) || undefined;
    if (stopped || still.some(cut)) break;
    empty = saved || r.refused.length || again.includes(day) ? 0 : empty + 1;
    if (empty === EMPTY_DAYS) { stopped = `nothing could be read for ${EMPTY_DAYS} days in a row, so the source looks down`; break; }
  }
  const left = days.filter((d) => missing(d, files).some((m) => !listed(d, m.part)));
  return { daysRead, rowsSaved, finished: !left.length, left, notRead, ...(stopped ? { stopped } : {}) };
}

// The part's result in words, for the log and the run's summary page.
export function summary({ daysRead, rowsSaved, finished, left, notRead, stopped }) {
  const days = (n) => `${n} day${n === 1 ? "" : "s"}`;
  return [
    `This part completed ${days(daysRead)} and saved ${rowsSaved} rows.`,
    ...(stopped ? [`It stopped early: ${stopped}.`] : []),
    finished ? "Every day of the window has been tried: no other part is needed." : `${days(left.length)} left, from ${left[0]} back to ${left.at(-1)}. Start another part to continue.`,
    ...(notRead.some((x) => /very large jump/.test(x.reason)) ? ["If a very large jump is a real change in fees, start a part with accept_jump set to the rail."] : []),
    ...(notRead.length ? ["", `Could not be read (${notRead.length}); another part tries them again:`, ...notRead.map((x) => `- ${x.day} ${x.part}: ${x.reason}`)] : []),
  ].join("\n");
}
