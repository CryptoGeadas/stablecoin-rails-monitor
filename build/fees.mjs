// Fee calculator (pure). Turns one day's sampled transfers of one rail into its figures.
//
//   feeStats([{ usd, newWallet }]) → { median, high, transfers }
//     Only transfers to wallets that already hold the coin count (newWallet: false); the reader
//     has already kept successful plain transfers only. median = cost of one transfer, high =
//     90th percentile. Under MIN_TRANSFERS transfers there is no figure (null), only the count.
//   quantile(values, p) → nearest-rank percentile, or null for no values

export const MIN_TRANSFERS = 20;

export function quantile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}

export function feeStats(transfers) {
  const usd = transfers.filter((t) => !t.newWallet).map((t) => t.usd);
  // every real transfer pays some gas: a zero or missing fee means a broken read
  const bad = usd.find((x) => !Number.isFinite(x) || x <= 0);
  if (bad !== undefined) throw new Error(`a transfer fee is not a number above 0: ${bad}`);
  if (usd.length < MIN_TRANSFERS) return { median: null, high: null, transfers: usd.length };
  return { median: quantile(usd, 0.5), high: quantile(usd, 0.9), transfers: usd.length };
}
