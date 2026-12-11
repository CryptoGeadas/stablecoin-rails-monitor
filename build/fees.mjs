// Fee calculator (pure). Turns one day's sampled transfers of one rail into its figures.
//
//   feeStats([{ usd, newWallet }]) → { median, high, transfers }
//     Only transfers to wallets that already hold the coin count (newWallet: false); the reader
//     has already kept successful plain transfers only. median = cost of one transfer, high =
//     90th percentile. Under MIN_TRANSFERS transfers there is no figure (null), only the count.
//   newWalletStats([{ usd, newWallet }]) → { newWallet, newTransfers }
//     The cost of a transfer to a wallet that does not hold the coin yet (median, fee plus any
//     account rent), from the transfers flagged newWallet. Under MIN_TRANSFERS: null, only the count.
//   stakedShare([{ usd, newWallet, burned }]) → share or null (Tron)
//     The share of all transfers whose sender used staked or rented energy (burned: false), so
//     did not pay the full price. Every transfer must say; under MIN_TRANSFERS: null.
//   quantile(values, p) → nearest-rank percentile, or null for no values

export const MIN_TRANSFERS = 20;

export function quantile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}

// every real transfer pays some gas: a zero or missing fee means a broken read
function fees(transfers, newWallet) {
  const usd = transfers.filter((t) => !t.newWallet === !newWallet).map((t) => t.usd);
  const bad = usd.find((x) => !Number.isFinite(x) || x <= 0);
  if (bad !== undefined) throw new Error(`a transfer fee is not a number above 0: ${bad}`);
  return usd;
}

export function newWalletStats(transfers) {
  const usd = fees(transfers, true);
  return { newWallet: usd.length < MIN_TRANSFERS ? null : quantile(usd, 0.5), newTransfers: usd.length };
}

export function stakedShare(transfers) {
  const unflagged = transfers.filter((t) => typeof t.burned !== "boolean").length;
  if (unflagged) throw new Error(`${unflagged} of ${transfers.length} transfers do not say whether their sender burned TRX`);
  if (transfers.length < MIN_TRANSFERS) return null;
  return transfers.filter((t) => !t.burned).length / transfers.length;
}

export function feeStats(transfers) {
  const usd = fees(transfers, false);
  if (usd.length < MIN_TRANSFERS) return { median: null, high: null, transfers: usd.length };
  return { median: quantile(usd, 0.5), high: quantile(usd, 0.9), transfers: usd.length };
}
