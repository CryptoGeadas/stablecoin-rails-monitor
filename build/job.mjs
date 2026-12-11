// The daily job's core: read one UTC day on every chain and turn it into history rows.
//   previousDay(now) → "YYYY-MM-DD", the last full UTC day before now
//   runDay({ day, readers, portal, priceOf, log }) → { rows, failed: [{ chain, reason }] }
// A reader with measuresNewWallet also gives each row newWallet and newTransfers; a reader with
// burnPrice (Tron) gives stakedShare.
// Each chain stands alone: a failed chain gives no rows (its last good days stay in the
// history) and the others still run.

import { writeFile, mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { feeStats, newWalletStats, stakedShare } from "./fees.mjs";
import { readHistory, writeHistory, mergeDay } from "./history.mjs";
import { buildPageData } from "./publish.mjs";
import { checkRow } from "./checks.mjs";

export const previousDay = (now) => new Date(Date.parse(new Date(now).toISOString().slice(0, 10) + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);

export async function runDay({ day, readers, portal, priceOf, log = console }) {
  const rows = [], failed = [];
  await Promise.all(readers.map(async (reader) => {
    const t0 = Date.now();
    try {
      const { fees } = await reader.readDay({ day, portal, priceOf });
      const chainRows = reader.rails.map(({ id }) => {
        if (!Array.isArray(fees?.[id])) throw new Error(`no transfers returned for ${id}`);
        return { day, rail: id, ...feeStats(fees[id]), ...(reader.measuresNewWallet ? newWalletStats(fees[id]) : {}), ...(reader.burnPrice ? { stakedShare: stakedShare(fees[id]) } : {}) };
      });
      rows.push(...chainRows);
      log.log(`${reader.chain}: ${chainRows.map((r) => `${r.rail} median ${r.median} high ${r.high} (${r.transfers} transfers)${r.newTransfers === undefined ? "" : ` new wallet ${r.newWallet} (${r.newTransfers} transfers)`}${r.stakedShare === undefined ? "" : ` staked or rented ${r.stakedShare}`}`).join("; ")} · ${Math.round((Date.now() - t0) / 1000)} s`);
    } catch (e) {
      failed.push({ chain: reader.chain, reason: e.message });
      log.error(`${reader.chain}: FAILED for ${day}: ${e.message}`);
    }
  }));
  const order = readers.flatMap((r) => r.rails.map((x) => x.id));
  rows.sort((a, b) => order.indexOf(a.rail) - order.indexOf(b.rail));
  return { rows, failed };
}

// The whole daily run on files.
//   runDaily({ day, readers, rails, portal, priceOf, historyPath, latestPath, now, log, acceptJump })
//     → { day, nothingToDo, read: [chain], rows, failed: [{ chain, reason }], refused: [{ rail, reason }],
//         gaps: [{ day, rails }], data }
//   • Reads only the chains with a rail missing for the day. When none is missing (the first slot
//     already finished), it reads and writes nothing: nothingToDo. So the 11:17 slot, or a run
//     started by hand, fills in what the 03:17 slot missed, whether it failed, was skipped or
//     never ran.
//   • Each chain is checked (checks.mjs) and saved as soon as it is read, so a job cut off later
//     keeps it. A refused row, or one whose save fails, is not written and is reported; the
//     chain's other rails, and the other chains, are still written.
//   • A chain that fails or is cut off gives no row: an incomplete day never enters the history,
//     so it never reaches the figures or bands. The rail keeps its last good days.
//   • gaps: the days in the GAP_DAYS before yesterday that a rail has no row for, after its first
//     row (see historyGaps). Yesterday is left out: its slots may not have run yet. They are
//     reported, so a day that both slots missed stays in the alert issue until it is read by hand.
//   • acceptJump: rail ids whose very large jump the owner has checked and accepts (a real change
//     in fees); every other check still applies.
//   • A day that has not ended yet is refused. A broken history stops the run before any read.
export const GAP_DAYS = 7;
export async function runDaily({ day, readers, rails, portal, priceOf, historyPath, latestPath, now = Date.now(), log = console, acceptJump = [] }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw new Error(`not a day: "${day}"`);
  if (day > previousDay(now)) throw new Error(`${day} has not ended yet (last full UTC day: ${previousDay(now)})`);
  let history = await readHistory(historyPath);
  if (!history.length) log.warn?.("::warning::the history is empty: starting a new one");
  let data = buildPageData({ rails, history, now }); // a broken history stops the run before any read
  const have = new Set(history.filter((r) => r.day === day).map((r) => r.rail));
  const todo = readers.filter((r) => r.rails.some(({ id }) => !have.has(id)));
  const rows = [], failed = [], refused = [];
  if (!todo.length) log.log(`${day} is complete: every rail has its row. Nothing to read.`);
  let saving = Promise.resolve();
  await Promise.all(todo.map(async (reader) => {
    const r = await runDay({ day, readers: [reader], portal, priceOf, log });
    failed.push(...r.failed);
    const good = r.rows.filter((row) => {
      const why = checkRow(row, history, { jump: !acceptJump.includes(row.rail) });
      if (why) { refused.push({ rail: row.rail, reason: why }); log.error(`${row.rail}: NOT WRITTEN for ${day}: ${why}`); }
      return !why;
    });
    if (!good.length) return;
    // one save at a time, each on the history as the last save left it; a failed save refuses
    // only this chain's rows
    saving = saving.then(async () => {
      try {
        ({ history, data } = await saveRows({ rows: good, rails, historyPath, latestPath, now, history }));
        rows.push(...good);
      } catch (e) {
        for (const g of good) refused.push({ rail: g.rail, reason: `not saved: ${e.message}` });
        log.error(`${reader.chain}: NOT WRITTEN for ${day}: ${e.message}`);
      }
    });
    await saving;
  }));
  const order = readers.flatMap((r) => r.rails.map((x) => x.id));
  rows.sort((a, b) => order.indexOf(a.rail) - order.indexOf(b.rail));
  return { day, nothingToDo: !todo.length, read: todo.map((r) => r.chain), rows, failed, refused, gaps: historyGaps(history, rails, shiftDay(previousDay(now), -1)), data };
}

// The days from GAP_DAYS before `last` up to `last` on which a rail has no row, counted only from
// the rail's first row (a rail that joined later has no gap before it). → [{ day, rails: [id] }]
const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export function historyGaps(history, rails, last) {
  const first = new Map(), have = new Set(history.map((r) => `${r.day} ${r.rail}`));
  for (const r of history) if (!first.has(r.rail) || r.day < first.get(r.rail)) first.set(r.rail, r.day);
  const out = [];
  for (let i = GAP_DAYS - 1; i >= 0; i--) {
    const day = shiftDay(last, -i);
    const missing = rails.filter(({ id }) => first.has(id) && first.get(id) <= day && !have.has(`${day} ${id}`)).map(({ id }) => id);
    if (missing.length) out.push({ day, rails: missing });
  }
  return out;
}

// Adds rows to the history on file (in place of any row of the same day and rail) and rewrites
// the page data from it. Checks everything before writing anything.
//   saveRows({ rows, rails, historyPath, latestPath, now, history? }) → { history, data }
// history: the rows already on file, if the caller has them; else the file is read. The data
// commit uses this to add its run's rows to a main branch that moved while the job ran.
export async function saveRows({ rows, rails, historyPath, latestPath, now = Date.now(), history }) {
  const merged = mergeDay(history ?? (await readHistory(historyPath)), rows);
  const data = buildPageData({ rails, history: merged, now }); // checks every row before anything is written
  await writeHistory(historyPath, merged);
  await mkdir(dirname(latestPath), { recursive: true });
  // a new file put in place in one step: a job stopped part-way never leaves a cut-off file
  await writeFile(`${latestPath}.tmp`, JSON.stringify(data, null, 1) + "\n");
  await rename(`${latestPath}.tmp`, latestPath);
  return { history: merged, data };
}
