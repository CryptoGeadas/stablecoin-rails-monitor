import { test } from "node:test";
import assert from "node:assert/strict";
import { feeStats, newWalletStats, stakedShare, quantile, MIN_TRANSFERS } from "./fees.mjs";

const plain = (usd) => ({ usd, newWallet: false });

test("cost is the median and the high fee the 90th percentile of transfers to wallets that hold the coin", () => {
  // 1..100 cents: median 50, 90th percentile 90 (nearest rank)
  const s = feeStats(Array.from({ length: 100 }, (_, i) => plain((i + 1) / 100)));
  assert.equal(s.median, 0.5);
  assert.equal(s.high, 0.9);
  assert.equal(s.transfers, 100);
});

test("transfers to new wallets do not count in the cost", () => {
  const list = [...Array.from({ length: 30 }, () => plain(0.02)), ...Array.from({ length: 30 }, () => ({ usd: 5, newWallet: true }))];
  const s = feeStats(list);
  assert.equal(s.median, 0.02);
  assert.equal(s.high, 0.02);
  assert.equal(s.transfers, 30);
});

test("with too few transfers there is no cost, only the count", () => {
  const s = feeStats(Array.from({ length: MIN_TRANSFERS - 1 }, () => plain(0.01)));
  assert.deepEqual(s, { median: null, high: null, transfers: MIN_TRANSFERS - 1 });
  assert.equal(feeStats(Array.from({ length: MIN_TRANSFERS }, () => plain(0.01))).median, 0.01);
});

test("a fee that is not a number is an error, not a zero", () => {
  assert.throws(() => feeStats([...Array.from({ length: 30 }, () => plain(0.01)), plain(NaN)]), /fee/);
  assert.throws(() => feeStats([...Array.from({ length: 30 }, () => plain(0.01)), plain(-1)]), /fee/);
  assert.throws(() => feeStats([...Array.from({ length: 30 }, () => plain(0.01)), plain(0)]), /fee/, "a free transfer means a broken read");
});

test("quantile is the nearest rank and does not change its input", () => {
  const a = [3, 1, 2, 4];
  assert.equal(quantile(a, 0.5), 2);
  assert.equal(quantile(a, 0.9), 4);
  assert.equal(quantile([7], 0.9), 7);
  assert.equal(quantile([], 0.5), null);
  assert.deepEqual(a, [3, 1, 2, 4]);
});

test("the new-wallet cost is the median of transfers to new wallets, with their count", () => {
  const list = [...Array.from({ length: 30 }, () => plain(0.001)), ...[0.1, 0.2, 0.3].flatMap((x) => Array.from({ length: 10 }, () => ({ usd: x, newWallet: true })))];
  assert.deepEqual(newWalletStats(list), { newWallet: 0.2, newTransfers: 30 });
});

test("with too few transfers to new wallets there is no new-wallet cost, only the count", () => {
  const list = Array.from({ length: MIN_TRANSFERS - 1 }, () => ({ usd: 0.2, newWallet: true }));
  assert.deepEqual(newWalletStats(list), { newWallet: null, newTransfers: MIN_TRANSFERS - 1 });
  assert.throws(() => newWalletStats([...list, { usd: 0, newWallet: true }]), /fee/);
});

// ---- staked or rented share (issue #6, Tron) ----
test("the staked or rented share is measured over all transfers, new wallets included", () => {
  // 9 of 100 senders burned TRX: 91% used staked or rented energy
  const list = Array.from({ length: 100 }, (_, i) => ({ usd: 1.7, newWallet: i % 5 === 0, burned: i < 9 }));
  assert.equal(stakedShare(list), 0.91);
});

test("a staked or rented share of 0 is a real 0; with too few transfers there is no share", () => {
  assert.equal(stakedShare(Array.from({ length: 30 }, () => ({ usd: 1.7, newWallet: false, burned: true }))), 0);
  assert.equal(stakedShare(Array.from({ length: MIN_TRANSFERS - 1 }, () => ({ usd: 1.7, newWallet: false, burned: false }))), null);
});

test("a transfer that does not say whether its sender burned TRX is an error, not a guess", () => {
  assert.throws(() => stakedShare([...Array.from({ length: 30 }, () => ({ usd: 1.7, newWallet: false, burned: true })), plain(1.7)]), /burned/);
});
