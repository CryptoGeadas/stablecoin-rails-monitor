// Time until final: how long until a payment can no longer be reversed. It comes from each
// chain's published rules, never from a measurement, and each value keeps its source link.
//
//   FINALITY[chain] → { seconds, over?, rule, source }
//     over: true = more than `seconds` (the rules give a part with no fixed length on top)
//   finalBand({ seconds, over }) → "good" | "middle" | "weak", on the PRD's lines:
//     under 2 min good, 2 to 15 min middle (both ends included), over 15 min weak
//   finalText({ seconds, over }) → "about 0.15 s", "about 1.1 s", "about 57 s", "about 15 min" (#30)
// CCTP times use the same lines (finalBand).
//
// Checked against each chain's own documentation on 2026-12-29 (FINAL_CHECKED, #30):
//   • Ethereum: ethereum.org says a block takes about 15 minutes to finalize. Two checkpoints of
//     32 slots of 12 s must be confirmed after it: 64 to 96 slots, 13 to 19 minutes.
//   • Tron: a block is solidified once 19 of the 27 producers have built a block at its height or
//     above; with producers in turn and one block every 3 s that is 19 blocks, 57 s.
//   • BNB Chain: fast finality makes a block final two blocks later when two thirds of the
//     validators vote; with 0.45 s blocks the docs give about 1.125 s.
//   • Solana: Alpenglow went live on mainnet on 21 October 2026 (epoch 1064, solana.com). A block
//     is final once 80% of the stake votes for it, or 60% in two rounds (Anza's commitments page);
//     the target is about 150 ms. Anza's Alpenglow page still called it "upcoming" on 2026-12-29.
//   • Base and Arbitrum: a transaction is final once its batch is posted to Ethereum and that
//     Ethereum block is final (about 15 minutes, as above). Base's docs give about 2 minutes for
//     the batch. Arbitrum's docs give no usual wait, so it is the median time between Arbitrum
//     One batches posted to Ethereum on 2026-12-28 (SequencerInbox, read with the SQD Portal):
//     552 batches, 156 s apart (90th percentile 216 s, longest 336 s), so about 3 minutes.

export const FINAL_CHECKED = "2026-12-29";
const ETH_FINAL_MIN = 15;
const ARB_BATCH_MIN = 3; // measured, see above: a median of 2.6 min between batches
const rollup = (wait, extra = "") => ({
  seconds: (wait + ETH_FINAL_MIN) * 60,
  rule: `A transaction is final once its batch is posted to Ethereum, usually after about ${wait} minute${wait === 1 ? "" : "s"}, and that Ethereum block is final, about ${ETH_FINAL_MIN} minutes later: about ${wait + ETH_FINAL_MIN} minutes in all.${extra}`,
});

// Chains whose time until final is long, but where a transfer shows up in a block within
// seconds: their detail also says how soon, from the measured time between blocks.
export const SHOWS_UP = ["Arbitrum", "Base"];

export const FINAL_LINES = { good: 120, weak: 900 }; // seconds: under 2 min good, over 15 min weak

export const FINALITY = {
  Ethereum: {
    seconds: ETH_FINAL_MIN * 60,
    rule: "A block is final once validators holding two thirds of the stake have confirmed two checkpoints after it. Checkpoints come every 32 slots of 12 s, so this takes 13 to 19 minutes, about 15 minutes.",
    source: "https://ethereum.org/en/roadmap/single-slot-finality/",
  },
  Tron: {
    seconds: 57,
    rule: "A block is final once 19 of the 27 block producers have built a block on it or after it. They take turns, one block every 3 s, so that is 19 blocks, about 57 s.",
    source: "https://developers.tron.network/docs/concensus",
  },
  "BNB Chain": {
    seconds: 1.125,
    rule: "Fast finality: a block is final two blocks later when two thirds of the validators vote for it. With 0.45 s blocks that is about 1.1 s.",
    source: "https://docs.bnbchain.org/bnb-smart-chain/introduction/",
  },
  Arbitrum: {
    ...rollup(ARB_BATCH_MIN, " Arbitrum's docs give no usual wait: on 28 Dec 2026 a batch was posted every 2.6 minutes (median of 552 batches)."),
    source: "https://docs.arbitrum.io/how-arbitrum-works/deep-dives/finality",
  },
  Base: {
    ...rollup(2),
    source: "https://docs.base.org/base-chain/network-information/transaction-finality",
  },
  Solana: {
    seconds: 0.15,
    rule: "Since Alpenglow went live on 21 October 2026, a block is final once validators holding 80% of the stake vote for it, or 60% in two rounds. The target is about 0.15 s; it can take longer when the network is slow.",
    source: "https://solana.com/upgrades/alpenglow",
  },
};

// "over" a value is banded as a value just above it
export function finalBand({ seconds, over = false }) {
  const s = over ? seconds + 1e-6 : seconds;
  return s < FINAL_LINES.good ? "good" : s <= FINAL_LINES.weak ? "middle" : "weak";
}

export function finalText({ seconds, over = false }) {
  const t = seconds < 1 ? `${Number(seconds.toPrecision(2))} s` : seconds < 10 ? `${Math.round(seconds * 10) / 10} s` : seconds < 120 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`;
  return over ? `Over ${t}` : `about ${t}`;
}
