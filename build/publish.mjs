// Publisher (pure). Turns the history into the page's data file (site/data/latest.json).
//
//   buildPageData({ rails: [{ id, chain, coin, measuresNewWallet?, newWalletEst?, burnPrice? }], history: rows, now }) →
//     { generatedAt, dataDay, windowDays, bands, rails: [{ id, chain, coin, lastDay, cost, high, newWallet, latest, transfers, fullPrice? }] }
//   lastDay = the rail's latest day read; transfers = its count on dataDay, or null: every plain
//     transfer read, to wallets that hold the coin and to new wallets (#30)
//   latest = { day, usd }: the median of the rail's latest day read, or { day?, notMeasured: reason }
//   cost = { usd, band, label, days } or { notMeasured: reason }; on a burn-price rail (Tron)
//     { usd, fullPrice: true, days }: no band, as most senders pay less than the full price (#30)
//   high = { usd, days }              or { notMeasured: reason }
//   newWallet = { usd, days, est? }   or { notMeasured: reason }: the cost to a wallet that does not
//     hold the coin yet. Only for rails whose reader measuresNewWallet. est: true on rails whose
//     method is not proven yet (newWalletEst), so the page shows it, and costs using it, as "est."
//   fullPrice (burnPrice rails only, Tron) = { stakedShare, days } or { notMeasured: reason }: the
//     cost is the full price, paid with no staked or rented energy; stakedShare = the share of
//     transfers that used staked or rented energy instead (median of the daily shares)
//   daily = [{ day, usd } or { day, gap: "notRead" | "tooFew" }], oldest first: the daily median cost
//     of the HISTORY_DAYS days up to the latest day in the history, for the chart in the row's
//     detail. A day with no figure is a gap, never a 0. Not on a rail without a reader.
//   A rail's cost, high fee and new-wallet cost are the median of its daily figures over the last WINDOW_DAYS days
//   up to the latest day in the history, with the number of days used. Every row is checked
//   first: one broken row stops the publish, so a broken source cannot publish nonsense.
//   The output holds totals only.
//
// Speed and outages (chainHistory: the chain rows of history/chains.jsonl, see outages.mjs):
//   final = { seconds, over?, text, band, label, from: "chain rules", rule, source } from
//     finality.mjs, or { notMeasured: reason } for a chain without one yet
//   blockTime = { seconds, days }: the median of the measured daily time between blocks over
//     the last WINDOW_DAYS days, or { notMeasured: reason }
//   showsUp: true on chains whose detail also says how soon a transfer shows up (finality.mjs)
//   outages (rails with outages: true; else { notMeasured: reason }) =
//     { days90: { minutes, count, daysRead, band?, label? }, days30: { minutes, count, daysRead },
//       strip: [{ day, state: "clear" | "outage" | "notRead", minutes? }] (OUTAGE_DAYS days, oldest first),
//       list: [{ day, start: "HH:MM UTC", minutes }] (newest first) }
//     A day without a chain row was not read: it counts in neither the minutes nor the days
//     read, and never as a day without outages. minutes and count are null with no day read.
//     The band only comes with all OUTAGE_DAYS days read. An outage that crosses midnight is
//     listed and counted once, with its minutes split between the two days.
//
// Incidents (incidents: the incidents file, history/incidents.json, see incidents.mjs). No band:
//   { page, day, list: [{ day, title, link }], since? }: read from the chain's own status page
//     for `day`; since = the feed reaches back only to that day
//   { noPage: true, checked: [url] }: no official status page found
//   { page, notRead: reason, failedDay?, last?: { day, list, since? } }: the feed could not be
//     read; last = the last good read, if any
//   { page, notYet: true }: not read yet (a new chain or a new page)
//
// CCTP (cctpHistory: the rows of history/cctp.jsonl, see readers/cctp.mjs and cctp.mjs):
//   cctp = { days, minTimed, p90From, end, routes: routeLines (cctp.mjs), sources: [source], capacity }
//   end = the latest day of the rails or the CCTP rows; the lines pool the `days` days up to it.
//   source = { chain, days, lastDay, read, burns: { routes, other }, chosen, timed, notTimed: { notArrived, notReadable } }
//     summed over those days, or { chain, notMeasured: reason }. Totals only: the daily times
//     and fees stay in the history.
//   capacity (capacityHistory: the rows of history/capacity.jsonl) = { day, usdc, at }, Circle's fast
//     capacity as read on the UTC day of `now`, or { notMeasured: reason, day, last? } when that day
//     has no read; last = the latest read before it. Never a 0 for a failed read.
//
// Rail list, supply and best tags (supplyHistory: the rows of history/supply.jsonl, raillist.mjs):
//   rails goes in as every rail that has a reader and comes out as the rails on the list.
//   noReader: the reason a rail on the list cannot be read; each of its measures is Not measured.
//   supply = supplyOf, rule = { joinUsd, exitDays }, hold = holdOf: the share of all USDT and USDC
//     on the measured rails
//   best = the measures a rail is the best on: "cost", "final", "outages" (the ones with bands).
//     Rails that tie share it; when all measured rails tie, none has it. Two figures that the page
//     shows the same way are a tie. For outages only rails with all 90 days read compete.

import { quantile, MIN_TRANSFERS } from "./fees.mjs";
import { FINALITY, SHOWS_UP, FINAL_LINES, finalBand, finalText } from "./finality.mjs";
import { checkChainRow, checkCctpRow, checkCapacityRow } from "./checks.mjs";
import { routeLines, SOURCES, LINE_DAYS, MIN_TIMED, P90_FROM } from "./cctp.mjs";
import { railList, supplyOf, holdOf, checkSupplyRow, JOIN_USD, EXIT_DAYS } from "./raillist.mjs";
import { usd as usdText, minutesText } from "../site/render.js"; // figures as the page shows them, for ties
import { checkIncidents, incidentsOf, INCIDENT_DAYS } from "./incidents.mjs";

export const WINDOW_DAYS = 30;
export const COST_LINES = { good: 0.01, weak: 1 }; // under $0.01 good, over $1 weak
export const BAND_LABELS = { good: "Good", middle: "Middle", weak: "Weak" };

export const HISTORY_DAYS = 90; // the daily cost chart
export const OUTAGE_DAYS = 90;
// minutes without new blocks in 90 days: 0 good, more than 0 and under 60 middle, 60 or more weak
export const OUTAGE_LINES = { weak: 60 };
export const outageBand = (minutes) => (minutes === 0 ? "good" : minutes < OUTAGE_LINES.weak ? "middle" : "weak");

// The band lines in words, written from the same values the bands are given by, so the page
// (main page and methodology) never shows lines that differ from the ones the build uses.
const dollars = (x) => (Number.isInteger(x) ? `$${x}` : x >= 0.01 ? `$${x.toFixed(2)}` : `$${x}`);
const duration = (s) => (s % 60 === 0 ? { n: s / 60, unit: "min" } : { n: s, unit: "s" });
function durationRange(a, b) {
  const [x, y] = [duration(a), duration(b)];
  return x.unit === y.unit ? `${x.n} to ${y.n} ${y.unit}` : `${x.n} ${x.unit} to ${y.n} ${y.unit}`;
}
const durationText = (s) => { const d = duration(s); return `${d.n} ${d.unit}`; };
export function bandLines({ cost = COST_LINES, final = FINAL_LINES, outages = OUTAGE_LINES } = {}) {
  return {
    cost: { good: `under ${dollars(cost.good)}`, middle: `${dollars(cost.good)} to ${dollars(cost.weak)}`, weak: `over ${dollars(cost.weak)}` },
    final: { good: `under ${durationText(final.good)}`, middle: durationRange(final.good, final.weak), weak: `over ${durationText(final.weak)}` },
    outages: { good: "0 minutes", middle: `more than 0 and under ${outages.weak} minutes`, weak: `${outages.weak} minutes or more` },
  };
}
const r3 = (x) => Math.round(x * 1000) / 1000;
const r6 = (x) => Math.round(x * 1e6) / 1e6;

function finalOf(chain) {
  const f = FINALITY[chain];
  if (!f) return { notMeasured: "The time until final for this chain is not added yet." };
  const band = finalBand(f);
  return { seconds: f.seconds, ...(f.over ? { over: true } : {}), text: finalText(f), band, label: BAND_LABELS[band], from: "chain rules", rule: f.rule, source: f.source };
}

function outageWindow(rows, from, to) {
  const inWin = rows.filter((r) => r.day >= from && r.day <= to);
  if (!inWin.length) return { minutes: null, count: null, daysRead: 0 };
  const seconds = inWin.reduce((s, r) => s + r.outages.reduce((t, o) => t + o.inDay, 0), 0);
  // minutes kept precise (the outages are in thousandths of a second): the band is set on the
  // exact figure, so a very short outage is not 0 and 59.9999 minutes are not 60
  return { minutes: r6(seconds / 60), count: new Set(inWin.flatMap((r) => r.outages.map((o) => o.start))).size, daysRead: inWin.length };
}

function outagesOf(rows, lastDay) {
  if (!lastDay) return { days90: { minutes: null, count: null, daysRead: 0 }, days30: { minutes: null, count: null, daysRead: 0 }, strip: [], list: [] };
  const from90 = shift(lastDay, -(OUTAGE_DAYS - 1)), from30 = shift(lastDay, -(WINDOW_DAYS - 1));
  const days90 = outageWindow(rows, from90, lastDay);
  if (days90.daysRead === OUTAGE_DAYS) { const band = outageBand(days90.minutes); Object.assign(days90, { band, label: BAND_LABELS[band] }); }
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const strip = Array.from({ length: OUTAGE_DAYS }, (_, i) => {
    const day = shift(from90, i), r = byDay.get(day);
    if (!r) return { day, state: "notRead" };
    const minutes = r6(r.outages.reduce((t, o) => t + o.inDay, 0) / 60);
    return { day, state: r.outages.length ? "outage" : "clear", minutes };
  });
  const seen = new Map();
  for (const r of rows) if (r.day >= from90 && r.day <= lastDay) for (const o of r.outages) seen.set(o.start, o);
  // an outage that started before the window is listed on the window's first day, from 00:00
  const list = [...seen.values()].sort((a, b) => (a.start < b.start ? 1 : -1)).map((o) => {
    const before = o.start.slice(0, 10) < from90;
    return { day: before ? from90 : o.start.slice(0, 10), start: before ? "before 00:00 UTC" : `${o.start.slice(11, 16)} UTC`, minutes: r6(o.seconds / 60) };
  });
  return { days90, days30: outageWindow(rows, from30, lastDay), strip, list };
}

// measure → { value: lower is better, null when it cannot compete; text: the same text is a tie }
const BEST = {
  cost: { value: (r) => (r.cost.band ? r.cost.usd : null), text: usdText }, // a full price does not compete
  final: { value: (r) => (r.final.notMeasured ? null : r.final.seconds + (r.final.over ? 0.5 : 0)), text: String },
  outages: { value: (r) => (r.outages.days90?.band ? r.outages.days90.minutes : null), text: minutesText },
};
function setBest(rails) {
  for (const r of rails) r.best = [];
  for (const [key, { value, text }] of Object.entries(BEST)) {
    const all = rails.filter((r) => !r.noReader).map((rail) => ({ rail, x: value(rail) })).filter(({ x }) => x !== null);
    if (!all.length) continue;
    const low = text(Math.min(...all.map(({ x }) => x)));
    const best = all.filter(({ x }) => text(x) === low);
    if (best.length < all.length) for (const { rail } of best) rail.best.push(key);
  }
}

export const costBand = (usd) => (usd < COST_LINES.good ? "good" : usd <= COST_LINES.weak ? "middle" : "weak");

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const money = (x) => x === null || (Number.isFinite(x) && x > 0);

function check(r, i) {
  const fail = (why) => { throw new Error(`history row ${i + 1} (${r?.day} ${r?.rail}): ${why}`); };
  if (!DAY.test(r?.day ?? "") || Number.isNaN(Date.parse(r.day))) fail("bad day");
  if (typeof r.rail !== "string" || !r.rail) fail("no rail");
  if (!Number.isInteger(r.transfers) || r.transfers < 0) fail("bad transfer count");
  if (!money(r.median) || !money(r.high)) fail("cost or high fee is not a number above 0");
  if ((r.median === null) !== (r.high === null)) fail("cost and high fee must both be there or both be missing");
  if (r.median !== null && r.high < r.median) fail("high fee under the cost");
  if (r.newWallet !== undefined && !money(r.newWallet)) fail("new-wallet cost is not a number above 0");
  if (r.newTransfers != null && (!Number.isInteger(r.newTransfers) || r.newTransfers < 0)) fail("bad new-wallet transfer count");
  if (r.newWallet != null && !(r.newTransfers >= MIN_TRANSFERS)) fail(`a new-wallet cost needs at least ${MIN_TRANSFERS} new-wallet transfers`);
  if (r.newWallet == null && r.newTransfers >= MIN_TRANSFERS) fail("enough new-wallet transfers but no new-wallet cost");
  if (r.stakedShare != null && !(typeof r.stakedShare === "number" && r.stakedShare >= 0 && r.stakedShare <= 1)) fail("staked or rented share is not between 0 and 1");
}

// burn-price rails (Tron) measure the share on every day with enough transfers; others never
function checkShare(r, i, burnRails) {
  const fail = (why) => { throw new Error(`history row ${i + 1} (${r.day} ${r.rail}): ${why}`); };
  if (burnRails.has(r.rail) && r.stakedShare == null && r.transfers >= MIN_TRANSFERS) fail("enough transfers but no staked or rented share");
  if (r.stakedShare != null && !burnRails.has(r.rail)) fail("a staked or rented share on a rail that does not use the burn price");
}

function fullPrice(rows) {
  const measured = rows.filter((r) => r.stakedShare != null);
  if (measured.length) return { stakedShare: quantile(measured.map((r) => r.stakedShare), 0.5), days: measured.length };
  if (!rows.length) return { notMeasured: `No day read yet in the last ${WINDOW_DAYS} days.` };
  return { notMeasured: "The share of transfers that used staked or rented energy was not measured on the days read." };
}

function dailyOf(rows, dataDay) {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return Array.from({ length: HISTORY_DAYS }, (_, i) => {
    const day = shift(dataDay, i - (HISTORY_DAYS - 1)), r = byDay.get(day);
    return !r ? { day, gap: "notRead" } : r.median === null ? { day, gap: "tooFew" } : { day, usd: Number(r.median.toPrecision(6)) };
  });
}

export const NEW_WALLET_NOT_PROVEN = "The method for new wallets on this chain is not proven yet.";

function newWalletCost(measuresNewWallet, rows, est) {
  if (!measuresNewWallet) return { notMeasured: NEW_WALLET_NOT_PROVEN };
  const measured = rows.filter((r) => r.newWallet != null);
  if (measured.length) return { usd: quantile(measured.map((r) => r.newWallet), 0.5), days: measured.length, ...(est ? { est: true } : {}) };
  if (!rows.length) return { notMeasured: `No day read yet in the last ${WINDOW_DAYS} days.` };
  if (rows.some((r) => r.newTransfers != null)) return { notMeasured: "Too few transfers to new wallets in the samples to give a cost." };
  return { notMeasured: "New wallets were not measured on the days read." };
}

// what a source's rows read: "the whole day", or "24 windows of 10 min a day"
function readText(rows) {
  const kinds = [...new Set(rows.map((r) => (r.windows === 1 ? "the whole day" : `${r.windows} windows of ${Math.round(r.seconds / r.windows / 60)} min a day`)))];
  return kinds.join(" or ");
}

function capacityOf(rows, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const last = rows.filter((r) => r.day <= day).reduce((m, r) => (!m || r.day > m.day ? r : m), null);
  return last?.day === day ? { ...last } : { notMeasured: `Not read on ${day}.`, day, ...(last ? { last: { ...last } } : {}) };
}

function cctpOf(cctpHistory, end, capacity) {
  const from = end && shift(end, -(LINE_DAYS - 1));
  const sources = SOURCES.map((chain) => {
    const rows = end ? cctpHistory.filter((r) => r.source === chain && r.day >= from && r.day <= end) : [];
    if (!rows.length) return { chain, notMeasured: `No day read yet in the last ${LINE_DAYS} days.` };
    const sum = (f) => rows.reduce((s, r) => s + f(r), 0);
    const timed = sum((r) => Object.values(r.routes).reduce((t, l) => t + l.fast.times.length + l.standard.times.length, 0));
    return {
      chain, days: rows.length, lastDay: rows.reduce((m, r) => (r.day > m ? r.day : m), rows[0].day), read: readText(rows),
      burns: { routes: sum((r) => r.burns.routes), other: sum((r) => r.burns.other) }, chosen: sum((r) => r.chosen), timed,
      notTimed: { notArrived: sum((r) => r.notTimed.notArrived), notReadable: sum((r) => r.notTimed.notReadable) },
    };
  });
  return { days: LINE_DAYS, minTimed: MIN_TIMED, p90From: P90_FROM, end, routes: routeLines({ rows: cctpHistory, end }), sources, capacity };
}

export function buildPageData({ rails, history, chainHistory = [], incidents = {}, cctpHistory = [], supplyHistory = [], capacityHistory = [], now }) {
  supplyHistory.forEach((r, i) => { const why = checkSupplyRow(r); if (why) throw new Error(`supply row ${i + 1} (${r?.day}): ${why}`); });
  checkIncidents(incidents);
  cctpHistory.forEach((r, i) => { const why = checkCctpRow(r); if (why) throw new Error(`cctp row ${i + 1} (${r?.day} ${r?.source}): ${why}`); });
  capacityHistory.forEach((r, i) => { const why = checkCapacityRow(r); if (why) throw new Error(`capacity row ${i + 1} (${r?.day}): ${why}`); });
  history.forEach(check);
  chainHistory.forEach((r, i) => { const why = checkChainRow(r); if (why) throw new Error(`chain row ${i + 1} (${r?.day} ${r?.chain}): ${why}`); });
  const burnRails = new Set(rails.filter((r) => r.burnPrice).map((r) => r.id));
  history.forEach((r, i) => checkShare(r, i, burnRails));
  const dataDay = history.reduce((m, r) => (m === null || r.day > m ? r.day : m), null);
  // the outage window ends on the data day, like the cost; with no rail row yet, on the latest chain row
  const lastDay = dataDay ?? chainHistory.reduce((m, r) => (m === null || r.day > m ? r.day : m), null);
  const from = dataDay && shift(dataDay, -(WINDOW_DAYS - 1));
  const cctpEnd = [dataDay, ...cctpHistory.map((r) => r.day)].reduce((m, d) => (d && (m === null || d > m) ? d : m), null);
  const listed = railList({ rails, supplyHistory }).map(({ id, chain, coin, measuresNewWallet, newWalletEst, burnPrice, outages, noReader }) => {
    const rows = history.filter((r) => r.rail === id && r.day >= from && r.day <= dataDay).sort((a, b) => (a.day < b.day ? -1 : 1));
    const measured = rows.filter((r) => r.median !== null);
    const latest = rows.at(-1);
    let cost, high;
    if (measured.length) {
      const usd = quantile(measured.map((r) => r.median), 0.5);
      cost = burnPrice ? { usd, fullPrice: true, days: measured.length } : { usd, band: costBand(usd), label: BAND_LABELS[costBand(usd)], days: measured.length };
      high = { usd: quantile(measured.map((r) => r.high), 0.5), days: measured.length };
    } else {
      const why = rows.length
        ? "Too few plain transfers in the samples to give a cost."
        : `No day read yet in the last ${WINDOW_DAYS} days.`;
      cost = { notMeasured: why };
      high = { notMeasured: why };
    }
    const latestValue = !latest
      ? { notMeasured: `No day read yet in the last ${WINDOW_DAYS} days.` }
      : latest.median === null
        ? { day: latest.day, notMeasured: "Too few plain transfers in the samples on its last day." }
        : { day: latest.day, usd: latest.median };
    // the count is for the data day only; a rail not read that day has no count
    const out = { id, chain, coin, lastDay: latest ? latest.day : null, cost, high, newWallet: newWalletCost(measuresNewWallet, rows, newWalletEst), latest: latestValue, transfers: latest?.day === dataDay ? latest.transfers + (latest.newTransfers ?? 0) : null };
    if (noReader) {
      out.noReader = noReader;
      for (const k of ["cost", "high", "newWallet", "latest"]) out[k] = { notMeasured: "No reader for this rail." };
    } else if (dataDay) out.daily = dailyOf(history.filter((r) => r.rail === id), dataDay);
    out.supply = supplyOf({ chain, coin }, supplyHistory, dataDay);
    if (burnPrice) out.fullPrice = fullPrice(rows);
    out.final = finalOf(chain);
    const chainRows = chainHistory.filter((r) => r.chain === chain && r.day <= lastDay).sort((a, b) => (a.day < b.day ? -1 : 1));
    const timed = chainRows.filter((r) => r.day >= shift(lastDay, -(WINDOW_DAYS - 1)) && r.blockSeconds != null);
    out.blockTime = !outages
      ? { notMeasured: "Block times on this chain are not read yet." }
      : timed.length
        ? { seconds: r3(quantile(timed.map((r) => r.blockSeconds), 0.5)), days: timed.length }
        : { notMeasured: `No day read yet in the last ${WINDOW_DAYS} days.` };
    if (SHOWS_UP.includes(chain)) out.showsUp = true;
    out.outages = outages ? outagesOf(chainRows, lastDay) : { notMeasured: "Outages on this chain are not read yet." };
    out.incidents = incidentsOf(chain, incidents);
    return out;
  });
  setBest(listed);
  return {
    generatedAt: new Date(now).toISOString(),
    dataDay,
    windowDays: WINDOW_DAYS,
    bands: bandLines(),
    outageDays: OUTAGE_DAYS,
    incidentDays: INCIDENT_DAYS,
    rule: { joinUsd: JOIN_USD, exitDays: EXIT_DAYS },
    hold: holdOf(listed, supplyHistory),
    rails: listed,
    cctp: cctpOf(cctpHistory, cctpEnd, capacityOf(capacityHistory, now)),
  };
}
