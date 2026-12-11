// Tests for the data checks run on a day's rows before they are written (checks.mjs). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRow, MAX_USD, MAX_HIGH_USD, MAX_JUMP, JUMP_DAYS } from "./checks.mjs";

const row = (day, median, extra = {}) => ({ day, rail: "usdt-ethereum", median, high: median * 2, transfers: 500, ...extra });
const past = ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].map((d) => row(d, 0.02));

test("a normal day passes", () => {
  assert.equal(checkRow(row("2026-12-09", 0.03), past), null);
  assert.equal(checkRow(row("2026-12-09", 0.03), []), null, "a first day has nothing to jump from");
});

test("empty samples are refused: a rail with no transfer at all in the day's samples", () => {
  assert.match(checkRow({ day: "2026-12-09", rail: "usdt-ethereum", median: null, high: null, transfers: 0 }, past), /no transfer/);
  assert.match(checkRow({ day: "2026-12-09", rail: "usdt-solana", median: null, high: null, transfers: 0, newWallet: null, newTransfers: 0 }, past), /no transfer/);
  // a few transfers to new wallets only is still a read, not empty
  assert.equal(checkRow({ day: "2026-12-09", rail: "usdt-solana", median: null, high: null, transfers: 0, newWallet: null, newTransfers: 5 }, past), null);
});

test("impossible values are refused: zero, negative, not a number, or above the most a transfer can cost", () => {
  for (const bad of [0, -0.01, NaN, Infinity, MAX_USD + 1]) {
    assert.match(checkRow(row("2026-12-09", 0.02, { median: bad }), past) ?? "", /impossible/, `median ${bad}`);
  }
  assert.match(checkRow(row("2026-12-09", 0.02, { high: 0.01 }), past), /impossible/, "high fee under the cost");
  assert.match(checkRow(row("2026-12-09", 0.02, { newWallet: MAX_USD * 2, newTransfers: 40 }), past), /impossible/);
  assert.match(checkRow(row("2026-12-09", 0.02, { transfers: -3 }), past), /impossible/);
  assert.match(checkRow(row("2026-12-09", 0.02, { stakedShare: 1.5 }), past), /impossible/);
});

test("a very large jump from the rail's recent days is refused, up and down; a smaller one passes", () => {
  assert.match(checkRow(row("2026-12-09", 0.02 * (MAX_JUMP + 1)), past), /jump/);
  assert.match(checkRow(row("2026-12-09", 0.02 / (MAX_JUMP + 1)), past), /jump/);
  assert.equal(checkRow(row("2026-12-09", 0.02 * (MAX_JUMP - 1)), past), null);
  // compared with the rail's own days only, before the day, and only from 3 days on
  assert.equal(checkRow(row("2026-12-09", 1), past.slice(0, 2)), null);
  assert.equal(checkRow(row("2026-12-09", 1), past.map((r) => ({ ...r, rail: "usdc-base" }))), null);
  assert.equal(checkRow(row("2026-12-09", 1), past.map((r) => ({ ...r, day: "2026-12-20" }))), null);
});

test("the jump check can be skipped for a rail the owner accepted; the other checks still apply", () => {
  assert.equal(checkRow(row("2026-12-09", 0.02 * (MAX_JUMP + 1)), past, { jump: false }), null);
  assert.match(checkRow(row("2026-12-09", 0, { high: 1 }), past, { jump: false }), /impossible/);
});

test("a high fee far above the cost on a gas-spike day passes up to its own limit; a missing count does not", () => {
  assert.equal(checkRow(row("2026-12-09", 8, { high: 140 }), past.map((r) => ({ ...r, median: 5 }))), null);
  assert.match(checkRow(row("2026-12-09", 8, { high: MAX_HIGH_USD + 1 }), []), /impossible/);
  assert.match(checkRow(row("2026-12-09", 0.02, { transfers: null }), past), /impossible/);
});

test("only the rail's last JUMP_DAYS days count for a jump", () => {
  const old = Array.from({ length: 10 }, (_, i) => row(`2026-11-${String(10 + i).padStart(2, "0")}`, 2));
  const recent = Array.from({ length: JUMP_DAYS }, (_, i) => row(`2026-12-0${1 + i}`, 0.02));
  assert.equal(checkRow(row("2026-12-09", 0.03), [...old, ...recent]), null);
});
