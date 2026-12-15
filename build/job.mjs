// The daily job's core: read one UTC day on every chain and turn it into history rows.
//   previousDay(now) → "YYYY-MM-DD", the last full UTC day before now
//   runDay({ day, readers, portal, priceOf, samples?, log }) → { rows, failed: [{ chain, reason }] }
//     samples: fee samples in the day (the backfill reads 8); left out, each reader takes its own 24
// A reader with measuresNewWallet also gives each row newWallet and newTransfers; a reader with
// burnPrice (Tron) gives stakedShare.
// Each chain stands alone: a failed chain gives no rows (its last good days stay in the
// history) and the others still run.

import { writeFile, mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { feeStats, newWalletStats, stakedShare } from "./fees.mjs";
import { join } from "node:path";
import { readHistory, writeHistory, mergeDay, readChainHistory, writeChainHistory, mergeChainDay, readCctpHistory, writeCctpHistory, mergeCctpDay, readSupplyHistory, writeSupplyHistory, mergeSupplyDays, addedSupplyRows, readCapacityHistory, writeCapacityHistory, mergeCapacityDays } from "./history.mjs";
import { buildPageData } from "./publish.mjs";
import { railList, checkSupplyRow, missingSupply, mayReplace } from "./raillist.mjs";
import { checkRow, checkChainRow, checkCctpRow, checkCapacityRow } from "./checks.mjs";
import { readStatusPage, recordRead, recordFailure, needsRead, readIncidentsFile, writeIncidentsFile } from "./incidents.mjs";

// a chain's second part, next to its fees: speed and outages (readers with readSpeed)
export const SPEED_PART = "speed and outages";
// where the chain rows live: next to the rail history (history/chains.jsonl)
export const chainsPathOf = (historyPath) => join(dirname(historyPath), "chains.jsonl");
// a chain's third part: the incidents on its own status page (incidents.mjs), in history/incidents.json
export const INCIDENTS_PART = "incidents";
export const incidentsPathOf = (historyPath) => join(dirname(historyPath), "incidents.json");
// a source chain's CCTP part (readers/cctp.mjs): one row per source per day, in history/cctp.jsonl
export const CCTP_PART = "CCTP";
export const cctpPathOf = (historyPath) => join(dirname(historyPath), "cctp.jsonl");
// the supply of both coins on every large chain (readers/supply.mjs): one row per day, in history/supply.jsonl
export const SUPPLY_PART = "Supply";
export const supplyPathOf = (historyPath) => join(dirname(historyPath), "supply.jsonl");
// Circle's fast-transfer capacity (readers/cctp.mjs): one row per day it is read, in history/capacity.jsonl
export const CAPACITY_PART = "fast capacity";
export const capacityPathOf = (historyPath) => join(dirname(historyPath), "capacity.jsonl");

export const previousDay = (now) => new Date(Date.parse(new Date(now).toISOString().slice(0, 10) + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);

export async function runDay({ day, readers, portal, priceOf, samples, log = console }) {
  const rows = [], failed = [];
  await Promise.all(readers.map(async (reader) => {
    const t0 = Date.now();
    try {
      const { fees } = await reader.readDay({ day, portal, priceOf, ...(samples ? { samples } : {}) });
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

// The readers of the rails on the list, as the supply on file gives it; a reader with only some
// of its rails on the list reads those alone.
export function listedReaders({ readers, rails, supplyHistory }) {
  const onList = new Set(railList({ rails, supplyHistory }).map((r) => r.id));
  return readers.flatMap((r) => {
    const ids = r.rails.map((x) => x.id).filter((id) => onList.has(id));
    return !ids.length ? [] : ids.length === r.rails.length ? [r] : [{ ...r, rails: r.rails.filter((x) => ids.includes(x.id)), ...r.only?.(ids) }];
  });
}

// The whole daily run on files.
//   runDaily({ day, readers, rails, portal, priceOf, historyPath, latestPath, chainsPath?, now, log, acceptJump,
//              statusPages?, fetchImpl?, feedWait?, incidentsPath?, cctp?, net?, cctpPath?, supply?, supplyPath?, capacity?, capacityPath?, deadline? })
//     incidentsRead: the chains whose status page was read (a failed one is in failed)
//     cctpRead: the CCTP sources read
//     → { day, nothingToDo, read: [chain], cctpRead, rows, chainRows, cctpRows, supplyRows, capacityRows, failed: [{ chain, part?, reason }],
//         refused: [{ rail, reason }], gaps: [{ day, rails }], data }
//   • A chain has two parts, read and saved on their own: its fees (one row per rail, in
//     historyPath) and, for readers with readSpeed, its speed and outages (one row per chain, in
//     chainsPath, next to it by default). Only the missing parts are read. When nothing is
//     missing (the first slot already finished), it reads and writes nothing: nothingToDo. So
//     the 11:17 slot, or a run started by hand, fills in what the 03:17 slot missed, whether it
//     failed, was skipped or never ran.
//   • Each part is checked (checks.mjs) and saved as soon as it is read, so a job cut off later
//     keeps it. A refused row, or one whose save fails, is not written and is reported; the
//     chain's other rows, and the other chains, are still written.
//   • A part that fails or is cut off gives no row: an incomplete day never enters the history,
//     so it never reaches the figures or bands, and a day without a chain row is "not read",
//     never a day without outages. The rail keeps its last good days.
//   • gaps: the days in the GAP_DAYS before yesterday that a rail, or a chain's speed and
//     outages, has no row for, after its first row (see historyGaps). Yesterday is left out: its
//     slots may not have run yet. They are reported, so a day that both slots missed stays in
//     the alert issue until it is read by hand.
//   • statusPages (incidents.mjs STATUS_PAGES): the chains of `rails` with a status feed also
//     get their incidents read (the "incidents" part), straight from the feed with a short
//     timeout, never from the Portal. A chain is read again only until it has a good read for the
//     day, so the second slot retries a failed feed. A failed feed is reported like any other
//     part and shows "could not be read" on the page; it never stops the other parts.
//   • cctp (readers/cctp.mjs readers, one per source chain) with net (createCctpNet): each source
//     is its own "CCTP" part, read only while the day has no CCTP row for it, and saved on its
//     own in cctpPath (history/cctp.jsonl by default). Its Portal reads share `portal` and its
//     limit; Circle's details and the arrival times come from net, off the Portal. A failed or
//     cut-off source gives no row and never stops the other parts.
//   • supply (readers/supply.mjs): read first, when the day has no supply row yet, because the
//     rail list follows from it (raillist.mjs): only rails on the list are read, and one that
//     joins is read the same day. The read also brings the 30 days before it: days missing on file
//     are added, and a figure that DefiLlama has corrected since replaces the one on file, so a
//     wrong figure does not keep a rail on the list. A rail on the list with no figure on the
//     last day read stays on it and is reported on every run until it has one. A failed read leaves the list as it was and never stops the
//     other parts.
//   • capacity: () → { day, usdc, at }, Circle's fast capacity now (createCctpNet). It is a figure of
//     the moment, not of `day`: it is read once per UTC day of `now`, so the second slot only reads
//     it when the first could not. A failed read gives no row and never stops the other parts; a
//     missed day cannot be read later, so it is not a gap.
//   • rails: every rail that has a reader; the page shows the ones on the list.
//   • deadline (ms, Date.now clock): passed to readSpeed, for speed readers that read off the
//     Portal (Base's public RPC), so they stop on time like the Portal does.
//   • acceptJump: rail ids whose very large jump the owner has checked and accepts (a real change
//     in fees); every other check still applies.
//   • samples, jumpAround: for the backfill (backfill.mjs). Fewer fee samples in the day, and the
//     jump check against the days nearest to it on both sides, not only the days before it.
//   • A day that has not ended yet is refused. A broken history stops the run before any read.
export const GAP_DAYS = 7;
export async function runDaily({ day, readers, rails, portal, priceOf, historyPath, latestPath, chainsPath = chainsPathOf(historyPath), now = Date.now(), log = console, acceptJump = [], statusPages = {}, fetchImpl, feedWait, incidentsPath = incidentsPathOf(historyPath), cctp = [], net, cctpPath = cctpPathOf(historyPath), supply, supplyPath = supplyPathOf(historyPath), capacity, capacityPath = capacityPathOf(historyPath), deadline = Infinity, samples, jumpAround = false }) {
  if (cctp.length && !net) throw new Error("the CCTP part needs net (createCctpNet) for Circle's details and the arrival times");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw new Error(`not a day: "${day}"`);
  if (day > previousDay(now)) throw new Error(`${day} has not ended yet (last full UTC day: ${previousDay(now)})`);
  let history = await readHistory(historyPath);
  let chainHistory = await readChainHistory(chainsPath);
  if (!history.length) log.warn?.("::warning::the history is empty: starting a new one");
  let incidents = await readIncidentsFile(incidentsPath, log);
  let cctpHistory = await readCctpHistory(cctpPath);
  let supplyHistory = await readSupplyHistory(supplyPath);
  let capacityHistory = await readCapacityHistory(capacityPath);
  let data = buildPageData({ rails, history, chainHistory, incidents, cctpHistory, supplyHistory, capacityHistory, now }); // a broken history stops the run before any read
  const have = new Set(history.filter((r) => r.day === day).map((r) => r.rail));
  const haveChain = new Set(chainHistory.filter((r) => r.day === day).map((r) => r.chain));
  const rows = [], chainRows = [], cctpRows = [], supplyRows = [], capacityRows = [], failed = [], refused = [];
  // one save at a time, each on the history as the last save left it; a failed save refuses
  // only that part's rows
  let saving = Promise.resolve();
  const save = (what, rowsToSave, chainRowsToSave, cctpRowsToSave = [], supplyRowsToSave = [], capacityRowsToSave = []) => {
    saving = saving.then(async () => {
      try {
        ({ history, chainHistory, cctpHistory, supplyHistory, capacityHistory, data } = await saveRows({ rows: rowsToSave, chainRows: chainRowsToSave, cctpRows: cctpRowsToSave, supplyRows: supplyRowsToSave, supplyPath, supplyHistory, capacityRows: capacityRowsToSave, capacityPath, capacityHistory, rails, historyPath, latestPath, chainsPath, cctpPath, now, history, chainHistory, cctpHistory, incidents, incidentsPath }));
        rows.push(...rowsToSave);
        chainRows.push(...chainRowsToSave);
        cctpRows.push(...cctpRowsToSave);
        supplyRows.push(...supplyRowsToSave);
        capacityRows.push(...capacityRowsToSave);
      } catch (e) {
        for (const g of rowsToSave) refused.push({ rail: g.rail, reason: `not saved: ${e.message}` });
        for (const g of chainRowsToSave) refused.push({ rail: `${g.chain} ${SPEED_PART}`, reason: `not saved: ${e.message}` });
        for (const g of cctpRowsToSave) refused.push({ rail: `${g.source} ${CCTP_PART}`, reason: `not saved: ${e.message}` });
        if (supplyRowsToSave.length) refused.push({ rail: SUPPLY_PART, reason: `not saved: ${e.message}` });
        if (capacityRowsToSave.length) refused.push({ rail: `Circle ${CAPACITY_PART}`, reason: `not saved: ${e.message}` });
        log.error(`${what}: NOT WRITTEN for ${day}: ${e.message}`);
      }
    });
    return saving;
  };
  const needSupply = !!supply && !supplyHistory.some((r) => r.day === day);
  if (needSupply) await supplyPart();
  // the list as the supply on file now gives it
  const listed = railList({ rails, supplyHistory });
  const active = listedReaders({ readers, rails, supplyHistory });
  const needFees = (r) => r.rails.some(({ id }) => !have.has(id));
  const needSpeed = (r) => typeof r.readSpeed === "function" && !haveChain.has(r.chain);
  const todo = active.filter((r) => needFees(r) || needSpeed(r));
  const haveCctp = new Set(cctpHistory.filter((r) => r.day === day).map((r) => r.source));
  const cctpTodo = cctp.filter((r) => !haveCctp.has(r.source));
  const feeds = [...new Set(listed.map((r) => r.chain))].filter((c) => statusPages[c]?.feed && needsRead(incidents, c, day));
  const today = new Date(now).toISOString().slice(0, 10);
  const needCapacity = !!capacity && !capacityHistory.some((r) => r.day === today);
  const nothing = !needCapacity && !needSupply && !todo.length && !feeds.length && !cctpTodo.length;
  if (nothing) log.log(`${day} is complete: every rail and chain has its row. Nothing to read.`);
  // the supply of the day, and of the days before it that are not on file
  async function supplyPart() {
    const t0 = Date.now();
    let read;
    try {
      read = await supply.readSupply({ day });
    } catch (e) {
      failed.push({ chain: SUPPLY_PART, reason: e.message });
      log.error(`${SUPPLY_PART}: NOT READ for ${day}: ${e.message}`);
      return;
    }
    const onFile = new Map(supplyHistory.map((r) => [r.day, r]));
    const good = addedSupplyRows(supplyHistory, read).filter((r) => {
      const why = checkSupplyRow(r);
      // only the day being read is a problem to report: an older day gets no new chance by a retry
      if (why && r.day === day) { refused.push({ rail: SUPPLY_PART, reason: why }); log.error(`${SUPPLY_PART}: NOT WRITTEN for ${day}: ${why}`); }
      else if (why) log.warn?.(`${SUPPLY_PART}: ${r.day} left as it was: ${why}`);
      return !why && mayReplace(onFile.get(r.day), r);
    });
    if (good.length) await save(SUPPLY_PART, [], [], [], good);
    log.log(`${SUPPLY_PART}: ${good.length} days new or corrected · ${Math.round((Date.now() - t0) / 1000)} s`);
  }
  async function fees(reader) {
    const r = await runDay({ day, readers: [reader], portal, priceOf, samples, log });
    failed.push(...r.failed);
    // a chain is read whole, but a rail that already has its row for the day keeps it: the backfill
    // reads fewer samples than the run that wrote it
    const good = r.rows.filter((row) => !have.has(row.rail)).filter((row) => {
      const why = checkRow(row, history, { jump: !acceptJump.includes(row.rail), around: jumpAround });
      if (why) { refused.push({ rail: row.rail, reason: why }); log.error(`${row.rail}: NOT WRITTEN for ${day}: ${why}`); }
      return !why;
    });
    if (good.length) await save(reader.chain, good, []);
  }
  async function speed(reader) {
    const t0 = Date.now();
    let row;
    try {
      const { blocks, blockSeconds, outages } = await reader.readSpeed({ day, portal, deadline });
      row = { day, chain: reader.chain, blocks, blockSeconds, outages };
    } catch (e) {
      failed.push({ chain: reader.chain, part: SPEED_PART, reason: e.message });
      log.error(`${reader.chain} ${SPEED_PART}: NOT READ for ${day}: ${e.message}`);
      return;
    }
    const why = checkChainRow(row);
    if (why) { refused.push({ rail: `${reader.chain} ${SPEED_PART}`, reason: why }); log.error(`${reader.chain} ${SPEED_PART}: NOT WRITTEN for ${day}: ${why}`); return; }
    log.log(`${reader.chain} ${SPEED_PART}: ${row.blocks} blocks, ${row.blockSeconds} s between blocks, ${row.outages.length} outages (${Math.round(row.outages.reduce((s, o) => s + o.inDay, 0) / 6) / 10} min) · ${Math.round((Date.now() - t0) / 1000)} s`);
    await save(`${reader.chain} ${SPEED_PART}`, [], [row]);
  }
  // a source chain's CCTP transfers: read, checked and saved on their own
  async function cctpPart(reader) {
    const t0 = Date.now();
    let row;
    try {
      row = await reader.readCctpDay({ day, portal, net, log });
    } catch (e) {
      failed.push({ chain: reader.source, part: CCTP_PART, reason: e.message });
      log.error(`${reader.source} ${CCTP_PART}: NOT READ for ${day}: ${e.message}`);
      return;
    }
    const why = checkCctpRow(row);
    if (why) { refused.push({ rail: `${reader.source} ${CCTP_PART}`, reason: why }); log.error(`${reader.source} ${CCTP_PART}: NOT WRITTEN for ${day}: ${why}`); return; }
    log.log(`${reader.source} ${CCTP_PART}: saved · ${Math.round((Date.now() - t0) / 1000)} s`);
    await save(`${reader.source} ${CCTP_PART}`, [], [], [row]);
  }
  // Circle's fast capacity, as it is now
  async function capacityPart() {
    let row;
    try {
      row = await capacity();
    } catch (e) {
      failed.push({ chain: "Circle", part: CAPACITY_PART, reason: `today's figure (${today}): ${e.message}` });
      log.error(`Circle ${CAPACITY_PART}: NOT READ on ${today}: ${e.message}`);
      return;
    }
    const why = checkCapacityRow(row);
    if (why) { refused.push({ rail: `Circle ${CAPACITY_PART}`, reason: why }); log.error(`Circle ${CAPACITY_PART}: NOT WRITTEN on ${today}: ${why}`); return; }
    log.log(`Circle ${CAPACITY_PART}: ${row.usdc} USDC at ${row.at}`);
    await save(`Circle ${CAPACITY_PART}`, [], [], [], [], [row]);
  }
  // a status feed: read, then saved like the other parts (a failure is saved too, so the page
  // says the feed could not be read)
  async function statusPage(chain) {
    const t0 = Date.now();
    let next;
    try {
      const r = await readStatusPage(statusPages[chain], day, { fetchImpl, wait: feedWait });
      next = (store) => recordRead(store, chain, day, r);
      log.log(`${chain} ${INCIDENTS_PART}: ${r.incidents.length} in the last 90 days${r.since ? ` (the feed reaches back to ${r.since})` : ""} · ${Math.round((Date.now() - t0) / 1000)} s`);
    } catch (e) {
      failed.push({ chain, part: INCIDENTS_PART, reason: e.message });
      log.error(`${chain} ${INCIDENTS_PART}: NOT READ for ${day}: ${e.message}`);
      next = (store) => recordFailure(store, chain, day, e.message);
    }
    saving = saving.then(async () => {
      const before = incidents;
      try {
        incidents = next(incidents);
        ({ data } = await saveRows({ rows: [], rails, historyPath, latestPath, chainsPath, cctpPath, supplyPath, capacityPath, now, history, chainHistory, cctpHistory, supplyHistory, capacityHistory, incidents, incidentsPath, writeIncidents: true }));
      } catch (e) {
        incidents = before;
        refused.push({ rail: `${chain} ${INCIDENTS_PART}`, reason: `not saved: ${e.message}` });
        log.error(`${chain} ${INCIDENTS_PART}: NOT WRITTEN for ${day}: ${e.message}`);
      }
    });
    return saving;
  }
  await Promise.all([...todo.flatMap((reader) => [needFees(reader) ? fees(reader) : null, needSpeed(reader) ? speed(reader) : null].filter(Boolean)), ...feeds.map(statusPage), ...cctpTodo.map(cctpPart), ...(needCapacity ? [capacityPart()] : [])]);
  const lost = missingSupply({ rails, supplyHistory });
  if (lost) { failed.push({ chain: SUPPLY_PART, reason: lost }); log.error(`${SUPPLY_PART}: ${lost}`); }
  const order = readers.flatMap((r) => r.rails.map((x) => x.id));
  rows.sort((a, b) => order.indexOf(a.rail) - order.indexOf(b.rail));
  const last = shiftDay(previousDay(now), -1);
  // a day on which a rail, or every rail of a chain, was off the list is not a gap
  const listOn = (d) => railList({ rails, supplyHistory: supplyHistory.filter((r) => r.day <= d) });
  const speedGaps = historyGaps(chainHistory.map((r) => ({ day: r.day, rail: `${r.chain} ${SPEED_PART}` })), active.filter((r) => typeof r.readSpeed === "function").map((r) => ({ id: `${r.chain} ${SPEED_PART}` })), last)
    .map((g) => ({ ...g, rails: g.rails.filter((id) => listOn(g.day).some((r) => `${r.chain} ${SPEED_PART}` === id)) })).filter((g) => g.rails.length);
  const cctpGaps = historyGaps(cctpHistory.map((r) => ({ day: r.day, rail: `${r.source} ${CCTP_PART}` })), cctp.map((r) => ({ id: `${r.source} ${CCTP_PART}` })), last);
  const gaps = historyGaps(history, listed, last).map((g) => ({ ...g, rails: g.rails.filter((id) => listOn(g.day).some((r) => r.id === id)) })).filter((g) => g.rails.length);
  for (const g of [...speedGaps, ...cctpGaps]) {
    const same = gaps.find((x) => x.day === g.day);
    if (same) same.rails.push(...g.rails); else gaps.push(g);
  }
  gaps.sort((a, b) => (a.day < b.day ? -1 : 1));
  return { day, nothingToDo: nothing, read: todo.map((r) => r.chain), cctpRead: cctpRows.map((r) => r.source), cctpRows, supplyRows, capacityRows, incidentsRead: feeds.filter((c) => !failed.some((f) => f.chain === c && f.part === INCIDENTS_PART)), rows, chainRows, failed, refused, gaps, data };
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

// Adds rows to the history on file (in place of any row of the same day and rail, or day and
// chain) and rewrites the page data from it. Checks everything before writing anything.
//   saveRows({ rows, chainRows?, cctpRows?, supplyRows?, capacityRows?, rails, historyPath, latestPath, chainsPath?, cctpPath?, supplyPath?, capacityPath?,
//              now, history?, chainHistory?, cctpHistory?, supplyHistory?, capacityHistory?, incidents?, incidentsPath?, writeIncidents? })
//     → { history, chainHistory, cctpHistory, supplyHistory, capacityHistory, data }
// history / chainHistory: the rows already on file, if the caller has them; else the files are
// read. The data commit uses this to add its run's rows to a main branch that moved while the
// job ran. A file is only rewritten when it has rows to add.
export async function saveRows({ rows, chainRows = [], cctpRows = [], supplyRows = [], capacityRows = [], rails, historyPath, latestPath, chainsPath = chainsPathOf(historyPath), cctpPath = cctpPathOf(historyPath), supplyPath = supplyPathOf(historyPath), capacityPath = capacityPathOf(historyPath), now = Date.now(), history, chainHistory, cctpHistory, supplyHistory, capacityHistory, incidents, incidentsPath = incidentsPathOf(historyPath), writeIncidents = false }) {
  const merged = mergeDay(history ?? (await readHistory(historyPath)), rows);
  const mergedChains = mergeChainDay(chainHistory ?? (await readChainHistory(chainsPath)), chainRows);
  const mergedCctp = mergeCctpDay(cctpHistory ?? (await readCctpHistory(cctpPath)), cctpRows);
  const mergedSupply = mergeSupplyDays(supplyHistory ?? (await readSupplyHistory(supplyPath)), supplyRows);
  const mergedCapacity = mergeCapacityDays(capacityHistory ?? (await readCapacityHistory(capacityPath)), capacityRows);
  const inc = incidents ?? (await readIncidentsFile(incidentsPath)); // the incidents file: rewritten only with writeIncidents
  const data = buildPageData({ rails, history: merged, chainHistory: mergedChains, incidents: inc, cctpHistory: mergedCctp, supplyHistory: mergedSupply, capacityHistory: mergedCapacity, now }); // checks every row before anything is written
  if (rows.length || !history) await writeHistory(historyPath, merged);
  if (chainRows.length) await writeChainHistory(chainsPath, mergedChains);
  if (cctpRows.length) await writeCctpHistory(cctpPath, mergedCctp);
  if (supplyRows.length) await writeSupplyHistory(supplyPath, mergedSupply);
  if (capacityRows.length) await writeCapacityHistory(capacityPath, mergedCapacity);
  await mkdir(dirname(latestPath), { recursive: true });
  // a new file put in place in one step: a job stopped part-way never leaves a cut-off file
  await writeFile(`${latestPath}.tmp`, JSON.stringify(data, null, 1) + "\n");
  await rename(`${latestPath}.tmp`, latestPath);
  // last: if a write above fails, the file still lacks this read, so the next slot reads it again
  if (writeIncidents) await writeIncidentsFile(incidentsPath, inc);
  return { history: merged, chainHistory: mergedChains, cctpHistory: mergedCctp, supplyHistory: mergedSupply, capacityHistory: mergedCapacity, data };
}
