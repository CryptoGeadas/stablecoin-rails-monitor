// The daily job's core: read one UTC day on every chain and turn it into history rows.
//   previousDay(now) → "YYYY-MM-DD", the last full UTC day before now
//   runDay({ day, readers, portal, priceOf, log }) → { rows, failed: [{ chain, reason }] }
// A reader with measuresNewWallet also gives each row newWallet and newTransfers; a reader with
// burnPrice (Tron) gives stakedShare.
// Each chain stands alone: a failed chain gives no rows (its last good days stay in the
// history) and the others still run.

import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { feeStats, newWalletStats, stakedShare } from "./fees.mjs";
import { readHistory, writeHistory, mergeDay } from "./history.mjs";
import { buildPageData } from "./publish.mjs";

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

// The whole daily run on files: read the day, then check everything before writing anything.
//   runDaily({ day, readers, rails, portal, priceOf, historyPath, latestPath, now, log })
//     → { rows, failed, data }. A day that has not ended yet is refused.
// A failed chain keeps its earlier days; the other chains are still written.
export async function runDaily({ day, readers, rails, portal, priceOf, historyPath, latestPath, now = Date.now(), log = console }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw new Error(`not a day: "${day}"`);
  if (day > previousDay(now)) throw new Error(`${day} has not ended yet (last full UTC day: ${previousDay(now)})`);
  const old = await readHistory(historyPath);
  if (!old.length) log.warn?.("::warning::the history is empty: starting a new one");
  const { rows, failed } = await runDay({ day, readers, portal, priceOf, log });
  const history = mergeDay(old, rows);
  const data = buildPageData({ rails, history, now }); // checks every row before anything is written
  await writeHistory(historyPath, history);
  await mkdir(dirname(latestPath), { recursive: true });
  await writeFile(latestPath, JSON.stringify(data, null, 1) + "\n");
  return { rows, failed, data };
}
