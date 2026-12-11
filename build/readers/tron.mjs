// Chain reader for Tron (USDT). Same interface as every chain reader (see evm.mjs):
//   reader.readDay({ day, portal, priceOf }) → { fees: { [railId]: [{ usd, newWallet, burned }] } }
//   reader.measuresNewWallet: the two energy levels (about 65,000 and 130,000) tell new wallets apart
//   reader.burnPrice: the cost is the full price; the job also measures the staked or rented share
//   Any failed read throws: a chain's day is read whole or not at all.
//
// The cost is the burn price: what a sender pays with no staked or rented energy, so all of
// it in TRX. Most senders pay another way; `burned` on each transfer lets the fee calculator
// measure that share.
//   • 24 samples of 5 minutes, one starting at each UTC hour, found by block time, like the
//     EVM chains. A plain transfer is a successful call of
//     transfer(address,uint256) (sighash a9059cbb) on the token contract.
//   • Burn price (sun per energy) = median, over transfers that burned TRX for energy, of
//     energyFee / energy burned. Energy burned = total energy minus what the sender's stake
//     (energyUsage) and the contract owner (originEnergyUsage) paid.
//   • Bandwidth = median netFee (sun) of transfers that burned TRX for bandwidth.
//   • Cost of a transfer = (its energy x burn price + bandwidth) / 1e6 x TRX price, where its
//     energy is the total less the contract owner's part (a sender never pays that part).
//     Both prices come from that day's transfers, so a change by the network needs no code change.
//   • New wallet: NEW_WALLET_RATIO times the usual energy (the 25th percentile) or more. About 65,000
//     energy to a wallet that holds USDT, about 130,000 to one that does not. A ratio, because
//     the contract's energy penalty raises both together. The 25th percentile stays on the
//     usual level with up to a quarter of cheap spam and up to three quarters of new wallets.
//   • burned: the sender used none of its own staked or rented energy (energyUsage is 0), so
//     the fee calculator can measure the share that did.
// The Portal leaves a number field null when it is zero.

import { quantile } from "../fees.mjs";
import { sampleStarts, SAMPLE_SECONDS } from "./evm.mjs";

export const NEW_WALLET_RATIO = 1.5;
const TRANSFER_SIGHASH = "a9059cbb";
const FIELDS = ["energyFee", "energyUsage", "originEnergyUsage", "netFee"];
// null is zero; anything else must be a number of 0 or more, or the read is broken
const num = (x) => {
  if (x == null) return 0;
  const n = Number(x);
  if (x === "" || !Number.isFinite(n) || n < 0) throw new Error(`the Portal sent a bad number: ${JSON.stringify(x)}`);
  return n;
};

export function makeTronReader({ chain, dataset, gasCoin, rails }) {
  // the Portal does not say which contract a transfer called, so one reader reads one rail
  if (rails.length !== 1) throw new Error(`${chain}: the Tron reader reads exactly one rail, not ${rails.length}`);
  const [rail] = rails;
  return {
    chain,
    measuresNewWallet: true,
    burnPrice: true,
    rails: rails.map(({ id, coin }) => ({ id, coin })),
    async readDay({ day, portal, priceOf }) {
      const trx = await priceOf(gasCoin, day);
      if (!Number.isFinite(trx) || trx <= 0) throw new Error(`${chain}: no usable ${gasCoin} price for ${day} (${trx})`);
      const query = {
        type: "tron",
        fields: {
          block: { number: true },
          transaction: { energyFee: true, energyUsage: true, energyUsageTotal: true, originEnergyUsage: true, netFee: true, result: true },
        },
        triggerSmartContractTransactions: [{ contract: [rail.contract.toLowerCase()], sighash: [TRANSFER_SIGHASH] }],
      };
      const raw = [];
      let firstFrom = null, prevFrom = -Infinity;
      for (const start of sampleStarts(day)) {
        const from = await portal.blockAt(dataset, start);
        const end = await portal.blockAt(dataset, start + SAMPLE_SECONDS);
        // block numbers must grow with time: anything else is a broken timestamps answer
        if (!(from >= prevFrom) || !(end >= from)) throw new Error(`${chain}: the Portal's blocks for ${day} do not grow with time (${prevFrom}, ${from}, ${end})`);
        prevFrom = from;
        firstFrom ??= from;
        if (end === from) continue; // no block in these 5 minutes (a halt): nothing to read
        for (const b of await portal.stream(dataset, query, from, end - 1)) {
          for (const t of b.transactions ?? []) {
            if (t.result == null) throw new Error(`${chain}: a transaction in block ${b.header.number} has no result`);
            if (t.result !== "SUCCESS") continue;
            if (t.energyUsageTotal == null) throw new Error(`${chain}: a successful transfer in block ${b.header.number} has no energyUsageTotal`);
            // null means zero; a field left out of the answer means a broken read
            const gone = FIELDS.filter((f) => !(f in t));
            if (gone.length) throw new Error(`${chain}: a transfer in block ${b.header.number} has no ${gone.join(", ")}`);
            raw.push(t);
          }
        }
      }

      if (!(prevFrom > firstFrom)) throw new Error(`${chain}: no blocks found for ${day} (${firstFrom}-${prevFrom})`);

      // every transfer pays its energy with TRX or with staked or rented energy; neither means
      // the contract owner paid it all, and the staked or rented share would be wrong
      const free = raw.find((t) => num(t.energyFee) === 0 && num(t.energyUsage) === 0);
      if (free) throw new Error(`${chain}: a transfer paid for its energy neither in TRX nor with staked energy (total ${free.energyUsageTotal}, owner ${free.originEnergyUsage})`);
      const burnedEnergy = (t) => num(t.energyUsageTotal) - num(t.energyUsage) - num(t.originEnergyUsage);
      const paid = raw.filter((t) => num(t.energyFee) > 0);
      const odd = paid.find((t) => !(burnedEnergy(t) > 0));
      if (odd) throw new Error(`${chain}: a transfer paid ${odd.energyFee} sun for energy but burned none (total ${odd.energyUsageTotal}, staked ${odd.energyUsage}, owner ${odd.originEnergyUsage})`);
      const prices = paid.map((t) => num(t.energyFee) / burnedEnergy(t));
      if (!prices.length) throw new Error(`${chain}: no transfer burned TRX for energy on ${day}, so there is no burn price`);
      const sunPerEnergy = quantile(prices, 0.5);
      const bandwidthSun = quantile(raw.filter((t) => num(t.netFee) > 0).map((t) => num(t.netFee)), 0.5);
      if (bandwidthSun === null) throw new Error(`${chain}: no transfer paid for bandwidth on ${day}, so there is no bandwidth price`);

      const senderEnergy = (t) => num(t.energyUsageTotal) - num(t.originEnergyUsage);
      const usual = quantile(raw.map(senderEnergy), 0.25);
      if (!(usual > 0)) throw new Error(`${chain}: the usual transfer used no energy on ${day}`);
      const fees = raw.map((t) => ({
        usd: ((senderEnergy(t) * sunPerEnergy + bandwidthSun) / 1e6) * trx,
        newWallet: senderEnergy(t) >= usual * NEW_WALLET_RATIO,
        burned: num(t.energyUsage) === 0,
      }));
      return { fees: { [rail.id]: fees } };
    },
  };
}
