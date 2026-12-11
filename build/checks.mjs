// Data checks (pure). Run on each rail's new day row before it is written to the history.
//
//   checkRow(row, history, { jump = true }) → null when the row may be written, else the reason it
//     may not. jump: false skips the jump check only, for a rail whose new fee level the owner
//     has checked and accepts (the workflow's accept_jump input); without it a real, lasting
//     change of fees would be refused every day, since refused rows never enter the history.
//     A refused row is not written: the rail keeps its last good days, shows "Data from [date]",
//     and the reason goes to the "Daily update problems" issue.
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

export const MAX_USD = 100;
export const MAX_HIGH_USD = 1000;
export const MAX_JUMP = 20;
export const JUMP_DAYS = 7;

const usdOk = (x, max = MAX_USD) => x === null || x === undefined || (Number.isFinite(x) && x > 0 && x <= max);
const countOk = (n) => n === null || n === undefined || (Number.isInteger(n) && n >= 0);

export function checkRow(r, history, { jump = true } = {}) {
  if (!usdOk(r.median) || !usdOk(r.high, MAX_HIGH_USD) || !usdOk(r.newWallet)) return `impossible value: cost ${r.median}, high fee ${r.high}, new-wallet cost ${r.newWallet} (each must be above $0; at most $${MAX_USD}, the high fee $${MAX_HIGH_USD})`;
  if (r.median != null && r.high != null && r.high < r.median) return `impossible value: high fee ${r.high} under the cost ${r.median}`;
  if (!countOk(r.transfers) || r.transfers == null || !countOk(r.newTransfers)) return `impossible value: transfer count ${r.transfers}, new-wallet count ${r.newTransfers}`;
  if (r.stakedShare != null && !(r.stakedShare >= 0 && r.stakedShare <= 1)) return `impossible value: staked or rented share ${r.stakedShare}`;
  if (r.transfers + (r.newTransfers ?? 0) === 0) return "empty samples: no transfer at all in the day's samples";
  if (jump && r.median != null) {
    const before = history.filter((h) => h.rail === r.rail && h.day < r.day && h.median != null).sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-JUMP_DAYS);
    if (before.length >= 3) {
      const usual = quantile(before.map((h) => h.median), 0.5);
      const ratio = r.median / usual;
      if (ratio > MAX_JUMP || ratio < 1 / MAX_JUMP) return `very large jump: cost ${r.median} against a median of ${usual} over the ${before.length} days before (more than ${MAX_JUMP} times)`;
    }
  }
  return null;
}
