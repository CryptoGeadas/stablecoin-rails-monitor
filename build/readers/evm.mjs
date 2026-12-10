// Chain reader for EVM chains (Ethereum now; BNB Chain, Arbitrum and Base later).
//
// Every chain reader has the same interface, so the rest of the build never knows the source:
//   reader.chain  → display name, e.g. "Ethereum"
//   reader.rails  → [{ id, coin }]
//   reader.readDay({ day: "YYYY-MM-DD", portal, priceOf(coinId, day) → USD }) →
//     { fees: { [railId]: [{ usd, newWallet }] } }
//   Any failed read throws: a chain's day is read whole or not at all.
//
// How fees are read here: 24 samples of 5 minutes, placed evenly by block number between the
// day's first and last block. A plain transfer is a successful transaction sent straight to the
// token contract calling transfer(address,uint256) (sighash a9059cbb). Fee = gas used x gas price.
// A transfer that used at least NEW_WALLET_EXTRA_GAS more gas than the token's usual transfer
// (its 5th percentile) is flagged as going to a new wallet. That rule is an estimate, not proven
// (issue #2), so it only decides what is left out of the cost to a wallet that holds the coin.

import { quantile } from "../fees.mjs";

export const SAMPLES = 24;
export const SAMPLE_SECONDS = 300;
export const NEW_WALLET_EXTRA_GAS = 15_000;
const TRANSFER_SIGHASH = "0xa9059cbb";
const DAY_S = 86_400;

// [[fromBlock, toBlock]] for `samples` windows of about `seconds` each, between first and last.
export function sampleWindows(first, last, { samples = SAMPLES, seconds = SAMPLE_SECONDS } = {}) {
  const count = last - first + 1;
  const len = Math.max(1, Math.round((seconds * count) / DAY_S));
  return Array.from({ length: samples }, (_, i) => {
    const from = first + Math.floor((count * i) / samples);
    return [from, Math.min(last, from + len - 1)];
  });
}

export function makeEvmReader({ chain, dataset, gasCoin, rails }) {
  const byToken = new Map(rails.map((r) => [r.token.toLowerCase(), r.id]));
  return {
    chain,
    rails: rails.map(({ id, coin }) => ({ id, coin })),
    async readDay({ day, portal, priceOf }) {
      const price = await priceOf(gasCoin, day);
      if (!Number.isFinite(price) || price <= 0) throw new Error(`${chain}: no usable ${gasCoin} price for ${day} (${price})`);
      const start = Date.parse(`${day}T00:00:00Z`) / 1000;
      const first = await portal.blockAt(dataset, start);
      const last = (await portal.blockAt(dataset, start + DAY_S)) - 1;
      if (!(last > first)) throw new Error(`${chain}: no blocks found for ${day} (${first}-${last})`);

      const query = {
        type: "evm",
        fields: { block: { number: true }, transaction: { to: true, gasUsed: true, effectiveGasPrice: true, status: true } },
        transactions: [{ to: [...byToken.keys()], sighash: [TRANSFER_SIGHASH] }],
      };
      const raw = Object.fromEntries(rails.map((r) => [r.id, []]));
      for (const [from, to] of sampleWindows(first, last)) {
        for (const b of await portal.stream(dataset, query, from, to)) {
          for (const t of b.transactions ?? []) {
            const id = byToken.get(String(t.to).toLowerCase());
            if (!id) continue;
            // a missing field is a broken answer, never a free or failed transfer
            if (t.status == null || t.gasUsed == null || t.effectiveGasPrice == null)
              throw new Error(`${chain}: a transaction in block ${b.header.number} has no status, gasUsed or effectiveGasPrice`);
            if (Number(t.status) !== 1) continue;
            const gas = BigInt(t.gasUsed), wei = gas * BigInt(t.effectiveGasPrice);
            raw[id].push({ gas: Number(gas), usd: (Number(wei) / 1e18) * price });
          }
        }
      }
      const fees = {};
      for (const [id, list] of Object.entries(raw)) {
        const usual = quantile(list.map((t) => t.gas), 0.05);
        fees[id] = list.map((t) => ({ usd: t.usd, newWallet: t.gas >= usual + NEW_WALLET_EXTRA_GAS }));
      }
      return { fees };
    },
  };
}
