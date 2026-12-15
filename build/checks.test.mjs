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

// ── chain rows (speed and outages) ──
import { checkChainRow } from "./checks.mjs";
const chainRow = (extra = {}) => ({ day: "2026-12-09", chain: "Ethereum", blocks: 7200, blockSeconds: 12, outages: [], ...extra });

test("a chain row with a normal day, or a real outage, passes", () => {
  assert.equal(checkChainRow(chainRow()), null);
  assert.equal(checkChainRow(chainRow({ outages: [{ start: "2026-12-09T10:00:00Z", seconds: 61, inDay: 61 }] })), null);
  // an outage that started the day before: only its part in this day counts here
  assert.equal(checkChainRow(chainRow({ outages: [{ start: "2026-12-08T23:58:00Z", seconds: 300, inDay: 180 }] })), null);
  // a day without any block is one outage over the whole day
  assert.equal(checkChainRow(chainRow({ blocks: 0, blockSeconds: null, outages: [{ start: "2026-12-08T23:59:57Z", seconds: 86_410, inDay: 86_400 }] })), null);
});

test("impossible chain rows are refused", () => {
  assert.match(checkChainRow(chainRow({ blocks: -1 })), /block count/);
  assert.match(checkChainRow(chainRow({ blockSeconds: 0 })), /time between blocks/);
  assert.equal(checkChainRow(chainRow({ blockSeconds: null })), null, "not measurable that day (all blocks in one second)");
  assert.match(checkChainRow(chainRow({ blocks: 1, blockSeconds: 12 })), /time between blocks/);
  assert.match(checkChainRow(chainRow({ outages: [{ start: "2026-12-08T23:58:00Z", seconds: 300, inDay: 300 }] })), /outage/, "only 180 s of it fall in the day");
  assert.match(checkChainRow(chainRow({ outages: null })), /outages/);
  assert.match(checkChainRow(chainRow({ outages: [{ start: "2026-12-09T10:00:00Z", seconds: 60, inDay: 60 }] })), /outage/);
  assert.match(checkChainRow(chainRow({ outages: [{ start: "2026-12-09T10:00:00Z", seconds: 90, inDay: 91 }] })), /outage/);
  assert.match(checkChainRow(chainRow({ outages: [{ start: "2026-12-10T00:00:00Z", seconds: 90, inDay: 90 }] })), /outage/);
  assert.match(checkChainRow(chainRow({ outages: [{ start: "not a time", seconds: 90, inDay: 90 }] })), /outage/);
  assert.match(checkChainRow(chainRow({ blocks: 0, blockSeconds: null, outages: [] })), /no block/);
  assert.match(checkChainRow(chainRow({ day: "2026-13-01" })), /day/);
});

import { checkCctpRow } from "./checks.mjs";
const empty = () => ({ sent: 0, times: [], fees: [] });
const good = () => ({ day: "2026-12-12", source: "Ethereum", windows: 1, seconds: 86400, burns: { routes: 3, other: 5 }, chosen: 3, notTimed: { notArrived: 1, notReadable: 0 },
  routes: { Arbitrum: { fast: { sent: 2, times: [20, 25], fees: [0.0001, 0.0001] }, standard: empty() }, Base: { fast: empty(), standard: { sent: 1, times: [], fees: [] } }, Solana: { fast: empty(), standard: empty() } } });

test("a good CCTP row may be written", () => assert.equal(checkCctpRow(good()), null));

test("a CCTP row whose chosen transfers do not add up to timed plus not timed is refused", () => {
  const r = good(); r.notTimed.notArrived = 2;
  assert.match(checkCctpRow(r), /timed and not-timed transfers/);
});

test("a CCTP row with no transfer at all, a negative time or an impossible fee is refused", () => {
  const none = good(); none.burns = { routes: 0, other: 0 }; none.chosen = 0; none.notTimed.notArrived = 0; none.routes.Arbitrum.fast = empty();
  assert.match(checkCctpRow(none), /no CCTP transfer/);
  const neg = good(); neg.routes.Arbitrum.fast.times = [-5, 25];
  assert.match(checkCctpRow(neg), /impossible time/);
  const fee = good(); fee.routes.Arbitrum.fast.fees = [1.5, 0.0001];
  assert.match(checkCctpRow(fee), /impossible fee/);
});

test("a CCTP row for a source or route we do not read is refused", () => {
  const src = good(); src.source = "Tron";
  assert.match(checkCctpRow(src), /source/);
  const route = good(); route.routes.Ethereum = { fast: empty(), standard: empty() };
  assert.match(checkCctpRow(route), /routes/);
});

test("a CCTP row with counts that do not match, a time over a week or a bad read size is refused", () => {
  const sent = good(); sent.burns.routes = 4;
  assert.match(checkCctpRow(sent), /transfers by speed/);
  const week = good(); week.routes.Arbitrum.fast.times = [20, 8 * 86400];
  assert.match(checkCctpRow(week), /impossible time/);
  const win = good(); win.windows = 0;
  assert.match(checkCctpRow(win), /impossible read/);
  const frac = good(); frac.burns.other = 1.5;
  assert.match(checkCctpRow(frac), /whole number/);
  const fees = good(); fees.routes.Arbitrum.fast.fees = [0.0001, 0.0001, 0.0001];
  assert.match(checkCctpRow(fees), /more fees than timed/);
});

test("a CCTP row's delay details: good ones pass, impossible ones are refused", () => {
  const withD = (base = { details: 2, delays: { insufficient_fee: 1 } }) => { const r = good(); Object.assign(r.routes.Arbitrum, base); for (const to of ["Base", "Solana"]) Object.assign(r.routes[to], { details: 0, delays: {} }); return r; };
  assert.equal(checkCctpRow(withD()), null);
  assert.match(checkCctpRow(withD({ details: 2, delays: { x: 3 } })), /more delayed/);
  assert.match(checkCctpRow(withD({ details: 1, delays: {} })), /more timed/);
  assert.match(checkCctpRow(withD({ details: 9, delays: {} })), /details of 9/);
  assert.match(checkCctpRow(withD({ details: 2, delays: { x: 0.5 } })), /impossible delay/);
  const part = withD(); delete part.routes.Base.details; delete part.routes.Base.delays;
  assert.match(checkCctpRow(part), /only/);
});

import { checkCapacityRow } from "./checks.mjs";
test("a fast capacity row needs a day, a figure of 0 or more and the time it was read on that day", () => {
  const ok = { day: "2026-12-15", usdc: 53_853_810.05, at: "2026-12-15T03:20:00.000Z" };
  assert.equal(checkCapacityRow(ok), null);
  assert.equal(checkCapacityRow({ ...ok, usdc: 0 }), null); // Circle can really have none left
  for (const bad of [{ day: "15 Dec" }, { usdc: null }, { usdc: -1 }, { usdc: "5" }, { usdc: NaN }, { at: null }, { at: "2026-12-14T23:00:00Z" }]) assert.ok(checkCapacityRow({ ...ok, ...bad }), JSON.stringify(bad));
});
