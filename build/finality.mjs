// Time until final: how long until a payment can no longer be reversed. It comes from each
// chain's published rules, never from a measurement, and each value keeps its source link.
//
//   FINALITY[chain] → { seconds, over?, rule, source }
//     over: true = more than `seconds` (the rules give a part with no fixed length on top)
//   finalBand({ seconds, over }) → "good" | "middle" | "weak", on the PRD's lines:
//     under 2 min good, 2 to 15 min middle (both ends included), over 15 min weak
//   finalText({ seconds, over }) → "1.1 s", "57 s", "15 min", "Over 15 min"
// CCTP times use the same lines (finalBand).
//
// Checked against each chain's own documentation on 2026-12-12:
//   • Ethereum: ethereum.org says a block takes about 15 minutes to finalize (two epochs of
//     32 slots of 12 s, 12.8 min, after the epoch the block is in).
//   • Tron: a block is final (solidified) once 19 of the 27 block producers have built on it;
//     with one block every 3 s that is 19 blocks, 57 s ("about 1 minute" in the docs).
//   • BNB Chain: fast finality makes a block final two blocks later when enough validators
//     vote; with 0.45 s blocks the docs give about 1.125 s.
//   • Arbitrum: a transaction is final once its batch is posted to Ethereum and that Ethereum
//     block is final. That is Ethereum's 15 minutes plus the wait for the batch, which has no
//     fixed length (the batch poster's default limit is one hour), so: over 15 minutes.
// Checked on 2026-12-14:
//   • Base: Base's docs give three stages. A transaction is in a block within a second, its batch
//     is posted to Ethereum after about 2 minutes, and it is final once that Ethereum block is
//     final (older than 2 epochs, 64 blocks): about 20 minutes.
//   • Solana: a block is finalized once 31 or more confirmed blocks are built on it (Tower BFT,
//     Anza's docs): 32 slots, 12.8 s with the 0.4 s slots the docs plan for. The slots measured
//     on 2026-12-13 were shorter (about 0.21 s), so 12.8 s is the upper end. The same page
//     describes Alpenglow, where final comes sooner; whether it is live was not confirmed.

// Chains whose time until final is long, but where a transfer shows up in a block within
// seconds: their detail also says how soon, from the measured time between blocks.
export const SHOWS_UP = ["Arbitrum", "Base"];

export const FINAL_LINES = { good: 120, weak: 900 }; // seconds: under 2 min good, over 15 min weak

export const FINALITY = {
  Ethereum: {
    seconds: 900,
    rule: "A block is final after about 15 minutes: two checkpoints, 32 slots of 12 s apart, must be confirmed by validators holding two thirds of the stake.",
    source: "https://ethereum.org/en/roadmap/single-slot-finality/",
  },
  Tron: {
    seconds: 57,
    rule: "A block is final once 19 of the 27 block producers have built on it: 19 blocks of 3 s, about 1 minute.",
    source: "https://developers.tron.network/docs/concensus",
  },
  "BNB Chain": {
    seconds: 1.125,
    rule: "Fast finality: a block is final two blocks later when two thirds of the validators vote for it. With 0.45 s blocks that is about 1.1 s.",
    source: "https://docs.bnbchain.org/bnb-smart-chain/introduction/",
  },
  Arbitrum: {
    seconds: 900,
    over: true,
    rule: "A transaction is final once its batch is posted to Ethereum and that Ethereum block is final: about 15 minutes after the batch, plus the wait for the batch, which has no fixed length.",
    source: "https://docs.arbitrum.io/how-arbitrum-works/deep-dives/finality",
  },
  Base: {
    seconds: 1200,
    rule: "A transaction is final once its batch is posted to Ethereum, after about 2 minutes, and that Ethereum block is final: about 20 minutes in all.",
    source: "https://docs.base.org/base-chain/network-information/transaction-finality",
  },
  Solana: {
    seconds: 12.8,
    rule: "A block is final once 31 more confirmed blocks are built on it: 32 slots, at most about 13 s with slots of 0.4 s or shorter.",
    source: "https://docs.anza.xyz/consensus/commitments",
  },
};

// "over" a value is banded as a value just above it
export function finalBand({ seconds, over = false }) {
  const s = over ? seconds + 1e-6 : seconds;
  return s < FINAL_LINES.good ? "good" : s <= FINAL_LINES.weak ? "middle" : "weak";
}

export function finalText({ seconds, over = false }) {
  const t = seconds < 10 ? `${Math.round(seconds * 10) / 10} s` : seconds < 120 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`;
  return over ? `Over ${t}` : t;
}
