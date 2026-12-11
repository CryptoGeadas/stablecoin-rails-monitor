import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHistory, mergeDay, serializeHistory } from "./history.mjs";

const row = (day, rail, median, high = median * 2, transfers = 100) => ({ day, rail, median, high, transfers });

test("writing the same day twice leaves the history unchanged", () => {
  const day = [row("2026-12-08", "usdt-ethereum", 0.03), row("2026-12-08", "usdc-ethereum", 0.016)];
  const once = serializeHistory(mergeDay([], day));
  const twice = serializeHistory(mergeDay(parseHistory(once), day));
  assert.equal(twice, once);
});

test("a day read again replaces that day's rows only; other days stay as they were", () => {
  const h = mergeDay([], [row("2026-12-07", "usdt-ethereum", 0.04), row("2026-12-08", "usdt-ethereum", 0.03)]);
  const next = mergeDay(h, [row("2026-12-08", "usdt-ethereum", 0.05)]);
  assert.deepEqual(next.map((r) => [r.day, r.median]), [["2026-12-07", 0.04], ["2026-12-08", 0.05]]);
});

test("rows are kept in day then rail order, one JSON line each, whatever order they come in", () => {
  const h = mergeDay([], [row("2026-12-08", "usdt-ethereum", 0.03), row("2026-12-07", "usdc-ethereum", 0.01), row("2026-12-08", "usdc-ethereum", 0.02)]);
  const text = serializeHistory(h);
  assert.deepEqual(text.trim().split("\n").map((l) => { const r = JSON.parse(l); return `${r.day} ${r.rail}`; }), ["2026-12-07 usdc-ethereum", "2026-12-08 usdc-ethereum", "2026-12-08 usdt-ethereum"]);
  assert.ok(text.endsWith("\n"));
});

test("an empty file is an empty history; a broken line is an error", () => {
  assert.deepEqual(parseHistory(""), []);
  assert.throws(() => parseHistory('{"day":"2026-12-08"\n'), /line 1/);
});

test("a day with too few transfers is kept with no cost, so the day still counts as read", () => {
  const h = mergeDay([], [{ day: "2026-12-08", rail: "usdt-ethereum", median: null, high: null, transfers: 3 }]);
  assert.equal(parseHistory(serializeHistory(h))[0].median, null);
});

test("the new-wallet cost and count are kept; rows without them keep them empty", () => {
  const h = mergeDay([], [{ ...row("2026-12-08", "usdc-solana", 0.0005), newWallet: 0.15, newTransfers: 25 }, row("2026-12-08", "usdt-ethereum", 0.03)]);
  const back = parseHistory(serializeHistory(h));
  assert.equal(back[0].newWallet, 0.15);
  assert.equal(back[0].newTransfers, 25);
  assert.equal(back[1].newWallet, null);
  assert.equal(back[1].newTransfers, null);
});

test("the staked or rented share is kept; rails without it keep null", () => {
  const h = mergeDay([], [{ day: "2026-12-09", rail: "usdt-tron", median: 1.83, high: 1.83, transfers: 900, newWallet: 3.61, newTransfers: 200, stakedShare: 0.91 }, row("2026-12-09", "usdt-ethereum", 0.03)]);
  const back = parseHistory(serializeHistory(h));
  assert.equal(back.find((r) => r.rail === "usdt-tron").stakedShare, 0.91);
  assert.equal(back.find((r) => r.rail === "usdt-ethereum").stakedShare, null);
});

// ---- the safe data commit (issue #13) ----
import { addedRows } from "./history.mjs";

test("the rows a run added are the rows of its history that are new or changed since it started", () => {
  const a = { day: "2026-12-09", rail: "usdt-ethereum", median: 0.03, high: 0.09, transfers: 400 };
  const b = { day: "2026-12-09", rail: "usdt-tron", median: 1.8, high: 1.8, transfers: 900 };
  const a2 = { ...a, median: 0.031, high: 0.1 };
  const base = serializeHistory([a]), ours = serializeHistory([a2, b]);
  assert.deepEqual(addedRows(parseHistory(base), parseHistory(ours)).map((r) => [r.rail, r.median]), [["usdt-ethereum", 0.031], ["usdt-tron", 1.8]]);
  assert.deepEqual(addedRows(parseHistory(ours), parseHistory(ours)), []);
});
