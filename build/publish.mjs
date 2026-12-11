// Publisher (pure). Turns the history into the page's data file (site/data/latest.json).
//
//   buildPageData({ rails: [{ id, chain, coin, measuresNewWallet?, burnPrice? }], history: rows, now }) →
//     { generatedAt, dataDay, windowDays, bands, rails: [{ id, chain, coin, lastDay, cost, high, newWallet, latest, transfers, fullPrice? }] }
//   lastDay = the rail's latest day read; transfers = its count on dataDay, or null
//   latest = { day, usd }: the median of the rail's latest day read, or { day?, notMeasured: reason }
//   cost = { usd, band, label, days } or { notMeasured: reason }
//   high = { usd, days }              or { notMeasured: reason }
//   newWallet = { usd, days }         or { notMeasured: reason }: the cost to a wallet that does not
//     hold the coin yet. Only for rails whose reader measuresNewWallet (a proven method).
//   fullPrice (burnPrice rails only, Tron) = { stakedShare, days } or { notMeasured: reason }: the
//     cost is the full price, paid with no staked or rented energy; stakedShare = the share of
//     transfers that used staked or rented energy instead (median of the daily shares)
//   A rail's cost and high fee are the median of its daily figures over the last WINDOW_DAYS days
//   up to the latest day in the history, with the number of days used. Every row is checked
//   first: one broken row stops the publish, so a broken source cannot publish nonsense.
//   The output holds totals only.

import { quantile, MIN_TRANSFERS } from "./fees.mjs";

export const WINDOW_DAYS = 30;
export const COST_LINES = { good: 0.01, weak: 1 }; // under $0.01 good, over $1 weak
export const BAND_LABELS = { good: "Good", middle: "Middle", weak: "Weak" };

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

export const NEW_WALLET_NOT_PROVEN = "The method for new wallets on this chain is not proven yet.";

function newWalletCost(measuresNewWallet, rows) {
  if (!measuresNewWallet) return { notMeasured: NEW_WALLET_NOT_PROVEN };
  const measured = rows.filter((r) => r.newWallet != null);
  if (measured.length) return { usd: quantile(measured.map((r) => r.newWallet), 0.5), days: measured.length };
  if (!rows.length) return { notMeasured: `No day read yet in the last ${WINDOW_DAYS} days.` };
  if (rows.some((r) => r.newTransfers != null)) return { notMeasured: "Too few transfers to new wallets in the samples to give a cost." };
  return { notMeasured: "New wallets were not measured on the days read." };
}

export function buildPageData({ rails, history, now }) {
  history.forEach(check);
  const burnRails = new Set(rails.filter((r) => r.burnPrice).map((r) => r.id));
  history.forEach((r, i) => checkShare(r, i, burnRails));
  const dataDay = history.reduce((m, r) => (m === null || r.day > m ? r.day : m), null);
  const from = dataDay && shift(dataDay, -(WINDOW_DAYS - 1));
  return {
    generatedAt: new Date(now).toISOString(),
    dataDay,
    windowDays: WINDOW_DAYS,
    bands: { cost: { good: "under $0.01", middle: "$0.01 to $1", weak: "over $1" } },
    rails: rails.map(({ id, chain, coin, measuresNewWallet, burnPrice }) => {
      const rows = history.filter((r) => r.rail === id && r.day >= from && r.day <= dataDay).sort((a, b) => (a.day < b.day ? -1 : 1));
      const measured = rows.filter((r) => r.median !== null);
      const latest = rows.at(-1);
      let cost, high;
      if (measured.length) {
        const usd = quantile(measured.map((r) => r.median), 0.5);
        cost = { usd, band: costBand(usd), label: BAND_LABELS[costBand(usd)], days: measured.length };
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
      const out = { id, chain, coin, lastDay: latest ? latest.day : null, cost, high, newWallet: newWalletCost(measuresNewWallet, rows), latest: latestValue, transfers: latest?.day === dataDay ? latest.transfers : null };
      if (burnPrice) out.fullPrice = fullPrice(rows);
      return out;
    }),
  };
}
