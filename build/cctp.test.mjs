import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ROUTES, DEPOSIT_FOR_BURN, decodeBurn, chooseSpread, parseMessages, routeLines, timeText, MIN_TIMED, P90_FROM } from "./cctp.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
// a DepositForBurn log as the Portal sends it (addresses and hashes made up)
const burnLog = ({ dest = 3, threshold = 1000, tx = "0xaa", logIndex = 0 } = {}) => ({
  logIndex, transactionHash: tx,
  topics: [DEPOSIT_FOR_BURN, "0x" + "0".repeat(64), "0x" + "0".repeat(64), "0x" + word(threshold)],
  data: "0x" + [word(21997800), word(0), word(dest), word(0), word(0), word(2200), word(224), word(0)].join(""),
});

test("there are 9 routes: from Ethereum, Arbitrum and Base to the other 3 USDC chains", () => {
  assert.equal(ROUTES.length, 9);
  assert.ok(!ROUTES.some((r) => r.from === r.to));
  assert.ok(!ROUTES.some((r) => r.from === "Solana"));
  assert.deepEqual(ROUTES.filter((r) => r.from === "Base").map((r) => r.to), ["Ethereum", "Arbitrum", "Solana"]);
});

test("a DepositForBurn log gives its destination chain and the speed asked for", () => {
  assert.deepEqual(decodeBurn(burnLog({ dest: 3, threshold: 1000 }), 100, "Ethereum"), { tx: "0xaa", logIndex: 0, ts: 100, dest: "Arbitrum", fast: true });
  assert.deepEqual(decodeBurn(burnLog({ dest: 5, threshold: 2000 }), 100, "Ethereum"), { tx: "0xaa", logIndex: 0, ts: 100, dest: "Solana", fast: false });
  // another chain: no route, only counted
  assert.equal(decodeBurn(burnLog({ dest: 2 }), 100, "Ethereum").dest, null);
  // the same chain is not a route
  assert.equal(decodeBurn(burnLog({ dest: 0 }), 100, "Ethereum").dest, null);
});

test("a log that is not a DepositForBurn, or is cut off, is an error, never a transfer", () => {
  assert.throws(() => decodeBurn({ ...burnLog(), topics: ["0x50c55e"] }, 100, "Ethereum"), /not a DepositForBurn/);
  assert.throws(() => decodeBurn({ ...burnLog(), data: "0x1234" }, 100, "Ethereum"), /cut off/);
});

test("the transfers chosen are spread over the whole list, at most n", () => {
  const list = Array.from({ length: 1000 }, (_, i) => i);
  const c = chooseSpread(list, 200);
  assert.equal(c.length, 200);
  assert.equal(c[0], 0);
  assert.ok(c.at(-1) >= 990);
  assert.deepEqual(chooseSpread([1, 2, 3], 200), [1, 2, 3]);
  assert.deepEqual(chooseSpread([], 200), []);
});

test("Circle's details give the speed used, the fee as a share of the amount and the arrival hash", () => {
  const m = parseMessages(fixture("cctp-iris-ethereum.json"), "Ethereum");
  assert.equal(m.length, 1);
  assert.equal(m[0].dest, "Arbitrum");
  assert.equal(m[0].fast, true);
  assert.equal(m[0].status, "complete");
  assert.ok(Math.abs(m[0].feeRate - 2199 / 21997800) < 1e-12);
  assert.match(m[0].mintTx, /^0x/);
});

test("a message to another chain is kept out of Circle's details for the routes", () => {
  const j = fixture("cctp-iris-ethereum.json");
  j.messages[0].decodedMessage.destinationDomain = "2";
  assert.deepEqual(parseMessages(j, "Ethereum"), []);
});

test("a message not yet attested has no speed used and no arrival", () => {
  const j = fixture("cctp-iris-ethereum.json");
  Object.assign(j.messages[0], { status: "pending_confirmations", destinationMintTxHash: null });
  j.messages[0].decodedMessage.finalityThresholdExecuted = null;
  const [m] = parseMessages(j, "Ethereum");
  assert.equal(m.fast, null);
  assert.equal(m.mintTx, null);
});

test("time text: seconds under 2 minutes, then minutes and seconds, so it never sits on the other side of a band line", () => {
  assert.equal(timeText(25), "25 s");
  assert.equal(timeText(119), "119 s");
  assert.equal(timeText(120), "2 min 0 s");
  assert.equal(timeText(901), "15 min 1 s");
  assert.equal(timeText(3366), "56 min 6 s");
});

// cctp history rows (see history.mjs) for one source
const line = (n, secs = 30, fee = 0.0001) => ({ sent: n, times: Array(n).fill(secs), fees: Array(n).fill(fee) });
const row = (day, to, fast, standard = line(0)) => ({ day, source: "Ethereum", windows: 1, seconds: 86400, burns: { routes: 0, other: 0 }, chosen: 0, notTimed: { notArrived: 0, notReadable: 0 }, routes: { Arbitrum: { fast: line(0), standard: line(0) }, Solana: { fast: line(0), standard: line(0) }, Base: { fast: line(0), standard: line(0) }, [to]: { fast, standard } } });
const lineOf = (rows, to = "Arbitrum") => routeLines({ rows, end: "2026-12-12" }).find((r) => r.from === "Ethereum" && r.to === to);

test(`a line with ${MIN_TIMED - 1} timed transfers in the last 7 days shows too few; one with ${MIN_TIMED} shows a median with its band`, () => {
  const few = lineOf([row("2026-12-10", "Arbitrum", line(4)), row("2026-12-12", "Arbitrum", line(5))]);
  assert.deepEqual(few.fast, { timed: 9, tooFew: true });
  const ten = lineOf([row("2026-12-10", "Arbitrum", line(4)), row("2026-12-12", "Arbitrum", line(6))]);
  assert.equal(ten.fast.timed, 10);
  assert.deepEqual(ten.fast.median, { seconds: 30, text: "30 s", band: "good", label: "Good" });
});

test("transfers older than 7 days do not count toward a line", () => {
  const r = lineOf([row("2026-12-05", "Arbitrum", line(20)), row("2026-12-12", "Arbitrum", line(9))]);
  assert.equal(r.fast.tooFew, true);
  assert.equal(r.fast.timed, 9);
});

test(`the 90th percentile appears from ${P90_FROM} timed transfers`, () => {
  const times = (n) => ({ sent: n, times: Array.from({ length: n }, (_, i) => 60 * (i + 1)), fees: Array(n).fill(0) });
  const nineteen = lineOf([row("2026-12-12", "Arbitrum", line(0), times(19))]);
  assert.equal(nineteen.standard.p90.notMeasured, "Needs 20 timed transfers; 19 so far.");
  const twenty = lineOf([row("2026-12-12", "Arbitrum", line(0), times(20))]);
  assert.deepEqual(twenty.standard.p90, { seconds: 1080, text: "18 min 0 s" });
  assert.deepEqual(twenty.standard.median, { seconds: 600, text: "10 min 0 s", band: "middle", label: "Middle" });
});

test("median time bands use the time-until-final lines", () => {
  assert.equal(lineOf([row("2026-12-12", "Arbitrum", line(10, 119))]).fast.median.band, "good");
  assert.equal(lineOf([row("2026-12-12", "Arbitrum", line(10, 900))]).fast.median.band, "middle");
  assert.equal(lineOf([row("2026-12-12", "Arbitrum", line(10, 901))]).fast.median.band, "weak");
});

test("the median fee is a share of the amount, with no band", () => {
  const r = lineOf([row("2026-12-12", "Arbitrum", line(10, 30, 0.0001))]);
  assert.deepEqual(r.fast.fee, { share: 0.0001 });
  const free = lineOf([row("2026-12-12", "Arbitrum", line(0), line(10, 1100, 0))]);
  assert.deepEqual(free.standard.fee, { share: 0 });
});

test("the share sent as fast counts every transfer on the route in the blocks read, timed or not", () => {
  const r = lineOf([row("2026-12-12", "Arbitrum", { sent: 30, times: [], fees: [] }, { sent: 10, times: [], fees: [] })]);
  assert.deepEqual(r.fastShare, { share: 0.75, sent: 40 });
  const none = lineOf([row("2026-12-12", "Base", line(0))]);
  assert.match(none.fastShare.notMeasured, /No transfer on this route/);
});

test("a route whose source has no day read in the last 7 days is Not measured, never zero", () => {
  const r = routeLines({ rows: [], end: "2026-12-12" });
  assert.equal(r.length, 9);
  for (const x of r) assert.match(x.notMeasured, /No day read yet in the last 7 days/);
});

test("a route keeps the last day its source was read, for the old-data label", () => {
  const r = lineOf([row("2026-12-10", "Arbitrum", line(10))]);
  assert.equal(r.lastDay, "2026-12-10");
  assert.equal(r.days, 1);
});
