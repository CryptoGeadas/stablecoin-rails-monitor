// CCTP: USDC moved between chains by Circle's Cross-Chain Transfer Protocol (V2). Pure parts:
// the routes, reading a burn log and Circle's details, choosing the transfers to time, and the
// route calculator. The reader that fetches them is readers/cctp.mjs.
//
//   ROUTES → [{ from, to }]: the 9 routes from Ethereum, Arbitrum and Base to another of the 4
//     USDC chains (Ethereum, Arbitrum, Base, Solana). Routes from Solana come later.
//   decodeBurn(log, ts, source) → { tx, logIndex, ts, dest, fast }
//     dest = the destination chain when the transfer is on one of our routes, else null (counted
//     only). fast = the speed the sender asked for (minFinalityThreshold of 1000 or less).
//   chooseSpread(list, n) → at most n items, spread evenly over the list (the list is in block order)
//   parseMessages(irisAnswer, source) → [{ dest, fast, feeRate, status, mintTx }] for the messages
//     on our routes. fast = the speed Circle used (finalityThresholdExecuted), null when not known
//     yet; feeRate = fee executed / amount; mintTx = the arrival transaction on the destination
//     chain, null until it arrived.
//   routeLines({ rows, end, days = LINE_DAYS }) → one entry per route (see below)
//   timeText(seconds) → "25 s" under 2 minutes, else "18 min 48 s"
//
// Route calculator (pure). Pools the cctp history rows (history.mjs) of the LINE_DAYS days up to
// `end`. Each route has a fast and a standard line:
//   { from, to, days, lastDay, fastShare, fast, standard } or { from, to, notMeasured: reason }
//   line = { timed, tooFew: true } under MIN_TIMED timed transfers, else
//          { timed, median: { seconds, text, band, label }, p90, fee }
//     p90 = { seconds, text } from P90_FROM timed transfers, else { notMeasured: reason }
//     fee = { share } (median fee as a share of the amount; no band) or { notMeasured: reason }
//   fastShare = { share, sent }: the share of the route's transfers in the blocks read that asked
//     for fast, timed or not; { notMeasured } with no transfer on the route.
// The median time is banded on the time-until-final lines (finality.mjs). Only timed transfers
// are in a line: one that did not arrive, or whose arrival could not be read, is never a zero.

import { quantile } from "./fees.mjs";
import { finalBand } from "./finality.mjs";
const BAND_LABELS = { good: "Good", middle: "Middle", weak: "Weak" }; // as in publish.mjs

export const TOKEN_MESSENGER_V2 = "0x28b5a0e9c621a5badaa536219b3a228c8168cf5d"; // the same address on every EVM chain
// DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient,
//   uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee,
//   uint32 indexed minFinalityThreshold, bytes hookData)
export const DEPOSIT_FOR_BURN = "0x0c8c1cbdc5190613ebd485511d4e2812cfa45eecb79d845893331fedad5130a5";
export const DOMAINS = { 0: "Ethereum", 3: "Arbitrum", 5: "Solana", 6: "Base" };
export const DOMAIN_OF = Object.fromEntries(Object.entries(DOMAINS).map(([d, c]) => [c, Number(d)]));
export const CHAINS = ["Ethereum", "Arbitrum", "Base", "Solana"];
export const SOURCES = ["Ethereum", "Arbitrum", "Base"];
export const ROUTES = SOURCES.flatMap((from) => CHAINS.filter((to) => to !== from).map((to) => ({ from, to })));
export const FAST_MAX = 1000; // a finality threshold of 1000 or less is a fast transfer
export const PER_SOURCE = 200; // transfers timed per source per day, at most
export const MIN_TIMED = 10; // a line needs this many timed transfers in LINE_DAYS days
export const P90_FROM = 20; // the 90th percentile needs this many
export const LINE_DAYS = 7;

const destOf = (domain, source) => (DOMAINS[domain] && DOMAINS[domain] !== source ? DOMAINS[domain] : null);

export function decodeBurn(log, ts, source) {
  if (log?.topics?.[0] !== DEPOSIT_FOR_BURN || log.topics.length !== 4) throw new Error(`${source} CCTP: a log that is not a DepositForBurn`);
  const data = String(log.data ?? "").replace(/^0x/, "");
  if (data.length < 64 * 7) throw new Error(`${source} CCTP: a DepositForBurn log is cut off`);
  const domain = Number(BigInt("0x" + data.slice(128, 192)));
  return { tx: log.transactionHash, logIndex: log.logIndex, ts, dest: destOf(domain, source), fast: Number(BigInt(log.topics[3])) <= FAST_MAX };
}

export function chooseSpread(list, n) {
  if (list.length <= n) return [...list];
  return Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]);
}

export function parseMessages(answer, source) {
  if (!Array.isArray(answer?.messages)) throw Object.assign(new Error(`Circle's answer has no messages list`), { code: "bad_answer" });
  const out = [];
  for (const m of answer.messages) {
    if (m?.cctpVersion !== 2) continue; // V1 transfers are not read (their burns are not counted either)
    const d = m.decodedMessage;
    if (!d) continue; // not decoded yet: no destination known, so not on a route we can tell
    if (DOMAINS[d.sourceDomain] !== source) continue;
    const dest = destOf(Number(d.destinationDomain), source);
    if (!dest) continue;
    const executed = d.finalityThresholdExecuted == null ? null : Number(d.finalityThresholdExecuted);
    const amount = Number(d.decodedMessageBody?.amount), fee = Number(d.decodedMessageBody?.feeExecuted ?? NaN);
    out.push({
      dest,
      fast: Number.isFinite(executed) && executed > 0 ? executed <= FAST_MAX : null,
      feeRate: amount > 0 && Number.isFinite(fee) && fee >= 0 ? fee / amount : null,
      status: m.status ?? null,
      mintTx: typeof m.destinationMintTxHash === "string" && m.destinationMintTxHash ? m.destinationMintTxHash : null,
    });
  }
  return out;
}

export function timeText(s) {
  if (s < 120) return `${Math.round(s)} s`;
  const r = Math.round(s);
  return `${Math.floor(r / 60)} min ${r % 60} s`;
}

const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function line(times, fees) {
  if (times.length < MIN_TIMED) return { timed: times.length, tooFew: true };
  const m = quantile(times, 0.5), band = finalBand({ seconds: m });
  const p = quantile(times, 0.9);
  return {
    timed: times.length,
    median: { seconds: m, text: timeText(m), band, label: BAND_LABELS[band] },
    p90: times.length >= P90_FROM ? { seconds: p, text: timeText(p) } : { notMeasured: `Needs ${P90_FROM} timed transfers; ${times.length} so far.` },
    fee: fees.length ? { share: quantile(fees, 0.5) } : { notMeasured: "No fee read for these transfers." },
  };
}

export function routeLines({ rows, end, days = LINE_DAYS }) {
  const from = end && shift(end, -(days - 1));
  return ROUTES.map((route) => {
    const mine = end ? rows.filter((r) => r.source === route.from && r.day >= from && r.day <= end) : [];
    if (!mine.length) return { ...route, notMeasured: `No day read yet in the last ${days} days.` };
    const pool = (speed, k) => mine.flatMap((r) => r.routes?.[route.to]?.[speed]?.[k] ?? []);
    const sent = (speed) => mine.reduce((s, r) => s + (r.routes?.[route.to]?.[speed]?.sent ?? 0), 0);
    const fast = sent("fast"), all = fast + sent("standard");
    return {
      ...route,
      days: mine.length,
      lastDay: mine.reduce((m, r) => (r.day > m ? r.day : m), mine[0].day),
      fastShare: all ? { share: fast / all, sent: all } : { notMeasured: "No transfer on this route in the blocks read." },
      fast: line(pool("fast", "times"), pool("fast", "fees")),
      standard: line(pool("standard", "times"), pool("standard", "fees")),
    };
  });
}
