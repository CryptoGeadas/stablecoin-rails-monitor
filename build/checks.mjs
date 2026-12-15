// Data checks (pure). Run on each rail's new day row before it is written to the history.
//
//   checkRow(row, history, { jump = true, around = false }) → null when the row may be written, else the reason it
//     may not. jump: false skips the jump check only, for a rail whose new fee level the owner
//     has checked and accepts (the workflow's accept_jump input); without it a real, lasting
//     change of fees would be refused every day, since refused rows never enter the history.
//     A refused row is not written: the rail keeps its last good days, shows "Data from [date]",
//     and the reason goes to the "Daily update problems" issue.
//
//     around: true compares the cost with the JUMP_DAYS days nearest to the row on both sides: the
//     backfill fills past days, newest first, so the days before them are often not read yet.
//
// What is refused:
//   • Empty samples: no transfer at all in the day's samples. Every rail on the page moves
//     thousands of transfers a day, so an empty read is a broken source, not a quiet day.
//   • Impossible values: a cost, high fee or new-wallet cost that is not a number above 0, or a
//     cost or new-wallet cost over MAX_USD for one transfer, or a high fee over MAX_HIGH_USD
//     (the 1 in 10 can go far above the median on a gas-spike day); a high fee under the cost;
//     a bad count; a share outside 0-1.
//   • A very large jump: a cost more than MAX_JUMP times above or below the median of the rail's
//     own last JUMP_DAYS days before this one (needs at least 3 of them). Fees do move, often
//     2 to 5 times in a day, but a jump this large has always been a broken read so far.

import { quantile } from "./fees.mjs";
import { SOURCES, CHAINS } from "./cctp.mjs";

export const MAX_USD = 100;
export const MAX_HIGH_USD = 1000;
export const MAX_JUMP = 20;
export const JUMP_DAYS = 7;

const usdOk = (x, max = MAX_USD) => x === null || x === undefined || (Number.isFinite(x) && x > 0 && x <= max);
const countOk = (n) => n === null || n === undefined || (Number.isInteger(n) && n >= 0);

export function checkRow(r, history, { jump = true, around = false } = {}) {
  if (!usdOk(r.median) || !usdOk(r.high, MAX_HIGH_USD) || !usdOk(r.newWallet)) return `impossible value: cost ${r.median}, high fee ${r.high}, new-wallet cost ${r.newWallet} (each must be above $0; at most $${MAX_USD}, the high fee $${MAX_HIGH_USD})`;
  if (r.median != null && r.high != null && r.high < r.median) return `impossible value: high fee ${r.high} under the cost ${r.median}`;
  if (!countOk(r.transfers) || r.transfers == null || !countOk(r.newTransfers)) return `impossible value: transfer count ${r.transfers}, new-wallet count ${r.newTransfers}`;
  if (r.stakedShare != null && !(r.stakedShare >= 0 && r.stakedShare <= 1)) return `impossible value: staked or rented share ${r.stakedShare}`;
  if (r.transfers + (r.newTransfers ?? 0) === 0) return "empty samples: no transfer at all in the day's samples";
  if (jump && r.median != null) {
    const away = (h) => Math.abs(Date.parse(h.day) - Date.parse(r.day));
    const before = history.filter((h) => h.rail === r.rail && (around ? h.day !== r.day : h.day < r.day) && h.median != null).sort((a, b) => away(a) - away(b)).slice(0, JUMP_DAYS);
    if (before.length >= 3) {
      const usual = quantile(before.map((h) => h.median), 0.5);
      const ratio = r.median / usual;
      if (ratio > MAX_JUMP || ratio < 1 / MAX_JUMP) return `very large jump: cost ${r.median} against a median of ${usual} over the ${before.length} days ${around ? "nearest to it" : "before"} (more than ${MAX_JUMP} times)`;
    }
  }
  return null;
}

// A chain's speed and outage row for a day (outages.mjs, history/chains.jsonl): null when it
// may be written, else the reason it may not.
const DAY_S = 86_400;
export function checkChainRow(r) {
  const d0 = Date.parse(`${r?.day}T00:00:00Z`) / 1000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r?.day ?? "") || !Number.isFinite(d0) || new Date(d0 * 1000).toISOString().slice(0, 10) !== r.day) return `bad day: ${r?.day}`;
  if (typeof r.chain !== "string" || !r.chain) return "no chain";
  if (!Number.isInteger(r.blocks) || r.blocks < 0 || r.blocks > 2_000_000) return `impossible value: block count ${r.blocks}`;
  // null: not measurable that day (fewer than 2 blocks, or all in one second)
  if (r.blockSeconds !== null && !(r.blocks >= 2 && Number.isFinite(r.blockSeconds) && r.blockSeconds > 0 && r.blockSeconds <= DAY_S)) return `impossible value: time between blocks ${r.blockSeconds} with ${r.blocks} blocks`;
  if (!Array.isArray(r.outages)) return "no outages list (an empty list is a day without outages)";
  let total = 0;
  for (const o of r.outages) {
    const t = Date.parse(o?.start) / 1000;
    const fits = Math.min(t + o.seconds, d0 + DAY_S) - Math.max(t, d0); // its part inside the day
    if (!Number.isFinite(t) || !(o.seconds > 60) || !(o.inDay > 0) || o.inDay > o.seconds || t >= d0 + DAY_S || t + o.seconds <= d0 || Math.abs(o.inDay - fits) > 0.01) return `impossible outage: ${JSON.stringify(o)}`;
    total += o.inDay;
  }
  if (total > DAY_S + 0.01) return `impossible value: ${total} s of outages in one day`;
  if (r.blocks === 0 && total < DAY_S - 0.01) return "no block in the day, but no outage over the whole day";
  return null;
}

// A source chain's CCTP row for a day (readers/cctp.mjs, history/cctp.jsonl): null when it may be
// written, else the reason it may not. Every chosen transfer is timed or counted as not timed.
export const MAX_CCTP_SECONDS = 7 * DAY_S; // a transfer timed at over a week is a broken read
export const MAX_CCTP_FEE = 1; // a fee can be a large share of a small transfer, but never more than all of it
export function checkCctpRow(r) {
  const d0 = Date.parse(`${r?.day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r?.day ?? "") || !Number.isFinite(d0) || new Date(d0).toISOString().slice(0, 10) !== r.day) return `bad day: ${r?.day}`;
  if (!SOURCES.includes(r.source)) return `not a CCTP source we read: ${r.source}`;
  const int = (n) => Number.isInteger(n) && n >= 0;
  if (!(Number.isInteger(r.windows) && r.windows >= 1) || !(r.seconds > 0 && r.seconds <= DAY_S)) return `impossible read: ${r.windows} windows, ${r.seconds} s`;
  if (!int(r.burns?.routes) || !int(r.burns?.other) || !int(r.chosen) || !int(r.notTimed?.notArrived) || !int(r.notTimed?.notReadable)) return "impossible value: a transfer count is not a whole number of 0 or more";
  if (r.burns.routes + r.burns.other === 0) return "no CCTP transfer at all in the blocks read";
  if (r.chosen > r.burns.routes) return `impossible value: ${r.chosen} chosen of ${r.burns.routes} transfers on our routes`;
  const want = CHAINS.filter((c) => c !== r.source);
  const have = Object.keys(r.routes ?? {}).sort();
  if (have.join() !== [...want].sort().join()) return `routes ${have.join(", ")}, not ${want.join(", ")}`;
  let timed = 0, sent = 0, details = 0;
  for (const to of want) for (const speed of ["fast", "standard"]) {
    const l = r.routes[to][speed];
    if (!int(l?.sent) || !Array.isArray(l.times) || !Array.isArray(l.fees)) return `impossible line: ${r.source} to ${to} ${speed}`;
    if (l.times.some((s) => !(Number.isFinite(s) && s >= 0 && s <= MAX_CCTP_SECONDS))) return `impossible time on ${r.source} to ${to} ${speed}`;
    if (l.fees.some((f) => !(Number.isFinite(f) && f >= 0 && f <= MAX_CCTP_FEE))) return `impossible fee on ${r.source} to ${to} ${speed}`;
    if (l.fees.length > l.times.length) return `more fees than timed transfers on ${r.source} to ${to} ${speed}`;
    timed += l.times.length;
    sent += l.sent;
  }
  // the delay details: on every route, or on none (a row read before they were kept)
  const withDetails = want.filter((to) => r.routes[to].details !== undefined || r.routes[to].delays !== undefined);
  if (withDetails.length && withDetails.length !== want.length) return `delay details on ${withDetails.join(", ")} only`;
  for (const to of withDetails) {
    const x = r.routes[to], counts = Object.entries(x.delays ?? {});
    if (!int(x.details) || typeof x.delays !== "object" || x.delays === null || counts.some(([reason, n]) => !reason || !int(n) || n === 0)) return `impossible delay details on ${r.source} to ${to}`;
    if (counts.reduce((s, [, n]) => s + n, 0) > x.details) return `more delayed transfers than transfers with details on ${r.source} to ${to}`;
    if (x.details < x.fast.times.length + x.standard.times.length) return `more timed transfers than transfers with details on ${r.source} to ${to}`;
    details += x.details;
  }
  if (details > r.chosen) return `impossible value: details of ${details} transfers, ${r.chosen} chosen`;
  if (sent !== r.burns.routes) return `impossible value: ${sent} transfers by speed, ${r.burns.routes} on our routes`;
  if (timed + r.notTimed.notArrived + r.notTimed.notReadable !== r.chosen) return `timed and not-timed transfers (${timed} + ${r.notTimed.notArrived} + ${r.notTimed.notReadable}) do not add up to the ${r.chosen} chosen`;
  return null;
}

// A day's fast capacity row (readers/cctp.mjs capacity, history/capacity.jsonl): null when it may be
// written, else the reason it may not. 0 is a real figure (Circle has none left), never a failed read.
export function checkCapacityRow(r) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r?.day ?? "") || !Number.isFinite(Date.parse(`${r.day}T00:00:00Z`))) return `bad day: ${r?.day}`;
  if (!(Number.isFinite(r.usdc) && r.usdc >= 0)) return `impossible value: fast capacity ${r.usdc}`;
  if (typeof r.at !== "string" || !Number.isFinite(Date.parse(r.at)) || new Date(r.at).toISOString().slice(0, 10) !== r.day) return `bad read time: ${r.at} for ${r.day}`;
  return null;
}
