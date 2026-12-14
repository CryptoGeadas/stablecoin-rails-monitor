// The payout calculator (site/payout.js): monthly cost, its share of the money sent, the split
// between existing and new wallets, "Not measured", "est." and the lowest and highest result.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXAMPLE, formProblem, monthlyCost, payoutResult } from "../site/payout.js";

const rail = (id, cost, newWallet, extra = {}) => ({
  id, chain: id.split("-")[1], coin: id.split("-")[0].toUpperCase(),
  cost: cost === null ? { notMeasured: "Too few plain transfers in the samples to give a cost." } : { usd: cost, band: "good", label: "Good", days: 5 },
  newWallet: newWallet === null ? { notMeasured: "New wallets were not measured on the days read." } : typeof newWallet === "number" ? { usd: newWallet, days: 5 } : newWallet,
  ...extra,
});
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const form = (newPct, count = 5000, amount = 200) => ({ amount, count, newPct });

test("the example values are 5,000 payouts of $200 with 20% to new wallets", () => {
  assert.deepEqual(EXAMPLE, { amount: 200, count: 5000, newPct: 20 });
  assert.equal(formProblem(EXAMPLE), null);
});

test("monthly cost, its share of the money sent and the split are right at 0%, 20% and 100% new wallets", () => {
  const r = rail("usdc-solana", 0.0006, 0.045);
  // 0%: all 5,000 payouts go to wallets that hold the coin
  const m0 = monthlyCost(r, form(0));
  close(m0.usd, 5000 * 0.0006);
  close(m0.share, (5000 * 0.0006) / (5000 * 200));
  assert.deepEqual([m0.existing.payouts, m0.fresh.payouts], [5000, 0]);
  close(m0.existing.usd, 3);
  assert.equal(m0.fresh.usd, 0);
  // 20%: 4,000 x cost + 1,000 x new-wallet cost
  const m20 = monthlyCost(r, form(20));
  assert.deepEqual([m20.existing.payouts, m20.fresh.payouts], [4000, 1000]);
  close(m20.existing.usd, 4000 * 0.0006);
  close(m20.fresh.usd, 1000 * 0.045);
  close(m20.usd, 4000 * 0.0006 + 1000 * 0.045);
  close(m20.share, (4000 * 0.0006 + 1000 * 0.045) / 1_000_000);
  // 100%: every payout goes to a new wallet
  const m100 = monthlyCost(r, form(100));
  assert.deepEqual([m100.existing.payouts, m100.fresh.payouts], [0, 5000]);
  assert.equal(m100.existing.usd, 0);
  close(m100.usd, 5000 * 0.045);
  close(m100.share, (5000 * 0.045) / 1_000_000);
});

test("the split always adds up to the number of payouts and to the monthly cost", () => {
  const r = rail("usdt-tron", 1.83, 3.62);
  for (const [count, pct] of [[7, 35], [1, 5], [12345, 95], [3, 35]]) {
    const m = monthlyCost(r, form(pct, count));
    close(m.existing.payouts + m.fresh.payouts, count);
    close(m.existing.usd + m.fresh.usd, m.usd);
    assert.ok(Number.isInteger(m.fresh.payouts), "whole payouts");
  }
  assert.equal(monthlyCost(r, form(35, 3)).fresh.payouts, 1);
});

test("an empty, zero or missing number of payouts gives no amount and says what to enter", () => {
  for (const count of [NaN, 0, 0.5, -3, null]) {
    assert.match(formProblem(form(20, count)), /^Enter the number of payouts per month/);
    assert.equal(monthlyCost(rail("usdc-solana", 0.0006, 0.045), form(20, count)), null);
    const res = payoutResult([rail("usdc-solana", 0.0006, 0.045)], form(20, count));
    assert.match(res.problem, /^Enter the number of payouts per month/);
    assert.equal(res.lowest, undefined);
  }
  for (const amount of [NaN, 0, 0.5]) assert.match(formProblem(form(20, 5000, amount)), /^Enter the average payout/);
  assert.match(formProblem(form(20, 1.5)), /whole number/, "a payout is not split");
  assert.match(formProblem(form(20, 1e10, 1e300)), /smaller/, "a total too large to work out is not shown as 0%");
  assert.match(formProblem(form(NaN)), /share going to new wallets/);
  assert.match(formProblem(form(101)), /share going to new wallets/);
});

test("a rail with no measured new-wallet cost has a monthly cost only at 0% new wallets", () => {
  const r = rail("usdt-ethereum", 0.02, null);
  close(monthlyCost(r, form(0)).usd, 5000 * 0.02);
  for (const pct of [5, 20, 100]) {
    const m = monthlyCost(r, form(pct));
    assert.match(m.notMeasured, /cost to a new wallet is not measured/i);
    assert.equal(m.usd, undefined);
  }
  // a data file without the new-wallet figure at all
  const old = { ...rail("usdt-ethereum", 0.02, 0.1) }; delete old.newWallet;
  assert.ok(monthlyCost(old, form(20)).notMeasured);
  close(monthlyCost(old, form(0)).usd, 100);
});

test("a rail with no measured cost per transfer has a monthly cost only at 100% new wallets", () => {
  const r = rail("usdc-base", null, 0.05);
  assert.match(monthlyCost(r, form(20)).notMeasured, /cost per transfer is not measured/i);
  close(monthlyCost(r, form(100)).usd, 5000 * 0.05);
});

test("lowest and highest leave out rails that are Not measured and say how many", () => {
  const rails = [rail("usdc-solana", 0.0006, 0.045), rail("usdt-ethereum", 0.02, null), rail("usdt-tron", 1.83, 3.62), rail("usdc-base", 0.0004, null)];
  const res = payoutResult(rails, form(20));
  assert.deepEqual(res.lowest.rails.map((x) => x.id), ["usdc-solana"]);
  assert.deepEqual(res.highest.rails.map((x) => x.id), ["usdt-tron"]);
  close(res.highest.cost.usd, 4000 * 1.83 + 1000 * 3.62);
  assert.equal(res.leftOut, 2);
  assert.equal(res.total, 4);
  // at 0% every rail with a cost counts
  const zero = payoutResult(rails, form(0));
  assert.equal(zero.leftOut, 0);
  assert.deepEqual(zero.lowest.rails.map((x) => x.id), ["usdc-base"]);
});

test("rails that tie are named together", () => {
  const res = payoutResult([rail("usdt-solana", 0.0006, 0.05), rail("usdc-solana", 0.0006, 0.04), rail("usdt-tron", 1.8, 3.6)], form(0));
  assert.deepEqual(res.lowest.rails.map((x) => x.id), ["usdt-solana", "usdc-solana"]);
});

test("with no rail measured there is no lowest or highest", () => {
  const res = payoutResult([rail("usdt-ethereum", 0.02, null)], form(20));
  assert.equal(res.lowest, null);
  assert.equal(res.highest, null);
  assert.equal(res.leftOut, 1);
});

test("a new-wallet cost from a method not proven yet makes the monthly cost est., except at 0% new wallets", () => {
  const tron = rail("usdt-tron", 1.83, { usd: 3.62, days: 5, est: true });
  assert.equal(monthlyCost(tron, form(0)).est, false);
  assert.equal(monthlyCost(tron, form(20)).est, true);
  assert.equal(monthlyCost(tron, form(100)).est, true);
  assert.equal(monthlyCost(rail("usdc-solana", 0.0006, 0.045), form(20)).est, false, "a proven method is not est.");
  // the result line carries it too
  const res = payoutResult([rail("usdc-solana", 0.0006, 0.045), tron], form(20));
  assert.equal(res.highest.cost.est, true);
  assert.equal(res.lowest.cost.est, false);
  assert.equal(payoutResult([rail("usdc-solana", 0.0006, 0.045), tron], form(0)).highest.cost.est, false);
});
