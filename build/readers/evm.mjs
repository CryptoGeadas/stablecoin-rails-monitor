// Chain reader for EVM chains: Ethereum, BNB Chain, Arbitrum and Base.
//
// Every chain reader has the same interface, so the rest of the build never knows the source:
//   reader.chain  → display name, e.g. "Ethereum"
//   reader.rails  → [{ id, coin }]
//   reader.measuresNewWallet = true: each transfer carries the new-wallet flag below, and the
//     daily job keeps the cost to a new wallet (method chosen in the new-wallet check, issue #2)
//   reader.readDay({ day: "YYYY-MM-DD", portal, priceOf(coinId, day) → USD, samples? = 24 }) →
//     { fees: { [railId]: [{ usd, newWallet }] } }
//   samples: how many samples of the day are read (the backfill reads 8), spread evenly over it.
//   Any failed read throws: a chain's day is read whole or not at all.
//
// How fees are read here: 24 samples of 5 minutes, one starting at each UTC hour. Each sample's
// first and last block come from the Portal's timestamps endpoint, so a chain whose block time
// changes during the day is still sampled at the right times. A plain transfer is a successful
// transaction sent straight to the token contract calling transfer(address,uint256) (sighash
// a9059cbb). Fee = gas used x gas price, plus the L1 fee on chains that charge one (Base: the
// Portal's l1Fee field).
//
// New wallets: a transfer that used at least NEW_WALLET_EXTRA_GAS more gas than the token's usual
// transfer (its 5th percentile) is flagged as going to a new wallet, and left out of the cost to a
// wallet that holds the coin. On Arbitrum the gas used also holds an L1 part that can jump for a
// while (2 of 24 samples on 2026-12-09), so the check uses L2 gas only. The L1 part is read from
// block receipts (l1Gas, see arbitrum-l1.mjs): first for the usual transfers (at or under the 5th
// percentile), whose median L1 part is taken off the line, then for every transfer that can reach
// that line. Transfers under it need no receipt: taking gas out only moves them further under.
//
// BNB Chain has transfers with a gas price of 0, paid by a sponsor: they are left out of the cost.
// A sample with no block in its 5 minutes (a halt) reads nothing.

import { quantile } from "../fees.mjs";
import { readSamples } from "./samples.mjs";

export const SAMPLES = 24;
export const SAMPLE_SECONDS = 300;
export const NEW_WALLET_EXTRA_GAS = 15_000;
const TRANSFER_SIGHASH = "0xa9059cbb";
const DAY_S = 86_400;

// unix seconds at which each sample starts: evenly over the UTC day, the first at midnight
export function sampleStarts(day, { samples = SAMPLES } = {}) {
  const d0 = Date.parse(`${day}T00:00:00Z`) / 1000;
  return Array.from({ length: samples }, (_, i) => d0 + Math.floor((DAY_S * i) / samples));
}

// l1Fee: add the Portal's l1Fee to each fee (Base).
// l1Gas: async ([{ block, index, gas }]) → Map("block:index" → L1 gas), for chains whose gas used
//   holds an L1 part (Arbitrum).
// sponsored: leave out transfers with a gas price of 0, paid by a sponsor (BNB Chain).
export function makeEvmReader({ chain, dataset, gasCoin, rails, l1Fee = false, l1Gas = null, sponsored = false }) {
  const byToken = new Map(rails.map((r) => [r.token.toLowerCase(), r.id]));
  const fields = { to: true, gasUsed: true, effectiveGasPrice: true, status: true };
  if (l1Fee) fields.l1Fee = true;
  if (l1Gas) fields.transactionIndex = true;
  // sets t.l1 on each transfer from the block receipts
  async function takeOutL1(txs) {
    if (!txs.length) return;
    const l1 = await l1Gas(txs.map(({ block, index, gas }) => ({ block, index, gas })));
    for (const t of txs) {
      const part = l1.get(`${t.block}:${t.index}`);
      if (!Number.isFinite(part) || part < 0 || part > t.gas) throw new Error(`${chain}: no usable L1 gas for a transfer in block ${t.block} (${part})`);
      t.l1 = part;
    }
  }
  return {
    chain,
    rails: rails.map(({ id, coin }) => ({ id, coin })),
    measuresNewWallet: true,
    async readDay({ day, portal, priceOf, samples: perDay }) {
      const price = await priceOf(gasCoin, day);
      if (!Number.isFinite(price) || price <= 0) throw new Error(`${chain}: no usable ${gasCoin} price for ${day} (${price})`);

      const query = { type: "evm", fields: { block: { number: true }, transaction: fields }, transactions: [{ to: [...byToken.keys()], sighash: [TRANSFER_SIGHASH] }] };
      const raw = Object.fromEntries(rails.map((r) => [r.id, []]));
      let l1FeeSeen = 0n;
      // samples are read a few at a time (samples.mjs); a sample with no block (a halt) reads nothing
      const { first: firstFrom, last: prevFrom, samples } = await readSamples({ portal, dataset, query, starts: sampleStarts(day, { samples: perDay }), seconds: SAMPLE_SECONDS, chain, day });
      for (const blocks of samples) {
        for (const b of blocks) {
          for (const t of b.transactions ?? []) {
            const id = byToken.get(String(t.to).toLowerCase());
            if (!id) continue;
            // a missing field is a broken answer, never a free or failed transfer
            if (t.status == null || t.gasUsed == null || t.effectiveGasPrice == null)
              throw new Error(`${chain}: a transaction in block ${b.header.number} has no status, gasUsed or effectiveGasPrice`);
            if (Number(t.status) !== 1) continue;
            // a gas price of 0 is a transfer paid by a sponsor, not by the sender (BNB Chain)
            if (sponsored && BigInt(t.effectiveGasPrice) === 0n) continue;
            if (l1Fee && t.l1Fee == null) throw new Error(`${chain}: a transfer in block ${b.header.number} has no l1Fee`);
            if (l1Gas && t.transactionIndex == null) throw new Error(`${chain}: a transfer in block ${b.header.number} has no transactionIndex`);
            const gas = BigInt(t.gasUsed), extra = l1Fee ? BigInt(t.l1Fee) : 0n, wei = gas * BigInt(t.effectiveGasPrice) + extra;
            l1FeeSeen += extra;
            raw[id].push({ gas: Number(gas), usd: (Number(wei) / 1e18) * price, block: b.header.number, index: Number(t.transactionIndex) });
          }
        }
      }
      if (!(prevFrom > firstFrom)) throw new Error(`${chain}: no blocks found for ${day} (${firstFrom}-${prevFrom})`);
      // an L1 fee field that is there but always 0 is a broken source, not a free L1
      if (l1Fee && l1FeeSeen === 0n && Object.values(raw).some((l) => l.length)) throw new Error(`${chain}: every transfer on ${day} has an l1Fee of 0`);

      const fees = {};
      for (const [id, list] of Object.entries(raw)) {
        const usual = quantile(list.map((t) => t.gas), 0.05);
        let line = usual + NEW_WALLET_EXTRA_GAS;
        if (l1Gas && list.length) {
          // Arbitrum: the line in L2 gas. The usual transfer's L1 part comes from the transfers at
          // or under the 5th percentile; then only transfers that can reach the line need a receipt.
          const low = list.filter((t) => t.gas <= usual);
          await takeOutL1(low);
          line = usual - quantile(low.map((t) => t.l1), 0.5) + NEW_WALLET_EXTRA_GAS;
          await takeOutL1(list.filter((t) => t.l1 === undefined && t.gas >= line));
        }
        fees[id] = list.map((t) => ({ usd: t.usd, newWallet: t.gas - (t.l1 ?? 0) >= line }));
      }
      return { fees };
    },
  };
}
