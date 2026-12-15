import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeCctpReader, createCctpNet, NetError } from "./cctp.mjs";
const fail = (m) => new NetError("http_503", m);
import { DEPOSIT_FOR_BURN, TOKEN_MESSENGER_V2, SOLANA_BURNS, SOLANA_TOKEN_MESSENGER_V2, SOLANA_USDC } from "../cctp.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const DOMAIN = { Ethereum: 0, Arbitrum: 3, Solana: 5, Base: 6, Optimism: 2, Polygon: 7 };
const D0 = Date.parse("2026-12-12T00:00:00Z") / 1000;
const log = (tx, dest, threshold = 1000, logIndex = 0) => ({
  logIndex, transactionHash: tx,
  topics: [DEPOSIT_FOR_BURN, "0x" + "0".repeat(64), "0x" + "0".repeat(64), "0x" + word(threshold)],
  data: "0x" + [word(1_000_000), word(0), word(DOMAIN[dest]), word(0), word(0), word(100), word(224), word(0)].join(""),
});
// burns: [{ tx, dest, threshold?, block? }] → a fake Portal that serves them as blocks 1000..
function fakePortal(burns, { first = 1000, last = 1000 + 43_199 } = {}) {
  const calls = [];
  return {
    calls,
    async blockAt(dataset, t) { calls.push(["blockAt", t]); return t === D0 ? first : last + 1; },
    async stream(dataset, query, from, to) {
      calls.push(["stream", from, to, query]);
      const byBlock = new Map();
      burns.forEach((b, i) => {
        const n = b.block ?? first + i;
        if (n < from || n > to) return;
        if (!byBlock.has(n)) byBlock.set(n, []);
        byBlock.get(n).push(log(b.tx, b.dest, b.threshold, byBlock.get(n).length));
      });
      return [...byBlock.entries()].sort((a, b) => a[0] - b[0]).map(([n, logs]) => ({ header: { number: n, timestamp: D0 + (n - first) * 2 }, logs }));
    },
  };
}
// a Circle message for a burn
const msg = (src, dest, { executed = 1000, status = "complete", mint = "0xmint", fee = 100, amount = 1_000_000 } = {}) => ({
  cctpVersion: 2, status, destinationMintTxHash: mint,
  decodedMessage: { sourceDomain: String(DOMAIN[src]), destinationDomain: String(DOMAIN[dest]), finalityThresholdExecuted: executed == null ? null : String(executed), decodedMessageBody: { amount: String(amount), feeExecuted: String(fee) } },
});
// a fake Circle API and arrival lookups: answers by tx, arrival = burn time + delay
function fakeNet({ answers, arrivals = {}, delay = 20 }) {
  const asked = [];
  return {
    asked,
    async messages(domain, tx) { asked.push(tx); const a = answers[tx]; if (a instanceof Error) throw a; return a === undefined ? null : a; },
    async arrivalTime(chain, hash, burnTs) { const a = arrivals[hash]; if (a instanceof Error) throw a; return a === undefined ? burnTs + delay : a; },
  };
}
const quiet = { log() {}, error() {} };
const read = (reader, portal, net) => reader.readCctpDay({ day: "2026-12-12", portal, net, log: quiet });

test("only transfers on our routes are chosen and timed; transfers to other chains are only counted", async () => {
  const burns = [
    { tx: "0x01", dest: "Arbitrum" }, { tx: "0x02", dest: "Optimism" }, { tx: "0x03", dest: "Solana", threshold: 2000 },
    { tx: "0x04", dest: "Polygon" }, { tx: "0x05", dest: "Base" }, { tx: "0x06", dest: "Ethereum" }, // to itself: not a route
  ];
  const answers = { "0x01": { messages: [msg("Ethereum", "Arbitrum")] }, "0x03": { messages: [msg("Ethereum", "Solana", { executed: 2000, fee: 0 })] }, "0x05": { messages: [msg("Ethereum", "Base")] } };
  const net = fakeNet({ answers });
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), net);
  assert.deepEqual(net.asked, ["0x01", "0x03", "0x05"]); // Circle is never asked about the others
  assert.deepEqual(row.burns, { routes: 3, other: 3 });
  assert.equal(row.chosen, 3);
  assert.deepEqual(row.routes.Arbitrum.fast, { sent: 1, times: [20], fees: [0.0001] });
  assert.deepEqual(row.routes.Solana.standard, { sent: 1, times: [20], fees: [0] });
  assert.deepEqual(row.routes.Base.fast.times, [20]);
  assert.deepEqual(Object.keys(row.routes), ["Arbitrum", "Base", "Solana"]);
  assert.deepEqual(row.notTimed, { notArrived: 0, notReadable: 0 });
});

test("the Portal is asked for DepositForBurn logs of the CCTP contract only", async () => {
  const portal = fakePortal([]);
  await read(makeCctpReader({ source: "Arbitrum", dataset: "arbitrum-one" }), portal, fakeNet({ answers: {} })).catch(() => {});
  const q = portal.calls.find((c) => c[0] === "stream")[3];
  assert.deepEqual(q.logs, [{ address: [TOKEN_MESSENGER_V2], topic0: [DEPOSIT_FOR_BURN] }]);
});

test("at most 200 transfers per source, spread over the day", async () => {
  const burns = Array.from({ length: 1000 }, (_, i) => ({ tx: `0x${i}`, dest: "Base" }));
  const answers = Object.fromEntries(burns.map((b) => [b.tx, { messages: [msg("Arbitrum", "Base")] }]));
  const net = fakeNet({ answers });
  const row = await read(makeCctpReader({ source: "Arbitrum", dataset: "arbitrum-one" }), fakePortal(burns), net);
  assert.equal(net.asked.length, 200);
  assert.equal(row.chosen, 200);
  assert.equal(net.asked[0], "0x0");
  assert.equal(net.asked.at(-1), "0x995");
  assert.equal(row.routes.Base.fast.sent, 1000); // every transfer on the route counts for the fast share
  assert.equal(row.routes.Base.fast.times.length, 200);
});

test("fast and standard lines follow the speed Circle used; the sent counts follow the speed asked for", async () => {
  // asked fast, but sent at the standard speed (for example a fee too low for fast)
  const answers = { "0x01": { messages: [msg("Ethereum", "Base", { executed: 2000 })] } };
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal([{ tx: "0x01", dest: "Base", threshold: 1000 }]), fakeNet({ answers }));
  assert.equal(row.routes.Base.fast.sent, 1);
  assert.deepEqual(row.routes.Base.fast.times, []);
  assert.deepEqual(row.routes.Base.standard.times, [20]);
});

test("a transfer that has not arrived, or whose arrival cannot be read, is not timed and never counted as zero", async () => {
  const burns = ["0x01", "0x02", "0x03", "0x04", "0x05", "0x06", "0x07", "0x08", "0x09", "0x10"].map((tx) => ({ tx, dest: "Arbitrum" }));
  const answers = {
    "0x01": { messages: [msg("Ethereum", "Arbitrum", { status: "pending_confirmations", mint: null, executed: null })] }, // not attested yet
    "0x02": { messages: [msg("Ethereum", "Arbitrum", { mint: null })] }, // attested, never received
    "0x03": { messages: [msg("Ethereum", "Arbitrum", { mint: "0xbroken" })] }, // the arrival lookup fails
    "0x04": { messages: [msg("Ethereum", "Arbitrum", { mint: "0xbefore" })] }, // an arrival before the burn
    "0x05": fail("Circle 500"), // Circle's details could not be read
    ...Object.fromEntries(["0x06", "0x07", "0x08", "0x09", "0x10"].map((tx) => [tx, { messages: [msg("Ethereum", "Arbitrum")] }])),
  };
  const arrivals = { "0xbroken": fail("RPC 503"), "0xbefore": D0 - 10 };
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers, arrivals }));
  assert.deepEqual(row.routes.Arbitrum.fast.times, [20, 20, 20, 20, 20]);
  assert.deepEqual(row.notTimed, { notArrived: 2, notReadable: 3 });
  assert.equal(row.chosen, 10);
});

test("an arrival the destination chain cannot find is not readable, and not a zero", async () => {
  const answers = { "0x01": { messages: [msg("Ethereum", "Solana", { mint: "0xgone" })] }, "0x02": { messages: [msg("Ethereum", "Solana")] } };
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal([{ tx: "0x01", dest: "Solana" }, { tx: "0x02", dest: "Solana" }]), fakeNet({ answers, arrivals: { "0xgone": null } }));
  assert.deepEqual(row.notTimed, { notArrived: 0, notReadable: 1 });
  assert.deepEqual(row.routes.Solana.fast.times, [20]);
});

test("when Circle's details or the arrivals fail for most chosen transfers, the part fails so a later slot reads it again", async () => {
  const burns = Array.from({ length: 20 }, (_, i) => ({ tx: `0x${i}`, dest: "Base" }));
  const answers = Object.fromEntries(burns.map((b, i) => [b.tx, i < 11 ? fail("Circle 503") : { messages: [msg("Ethereum", "Base")] }]));
  await assert.rejects(read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers })), /only 9 of 20 chosen transfers could be timed/);
});

test("a day with no CCTP transfer at all in the blocks read is a broken read, not a quiet day", async () => {
  await assert.rejects(read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal([]), fakeNet({ answers: {} })), /no CCTP transfer at all/);
});

test("Base is read in 24 short windows spread over the day, and the row says so", async () => {
  const portal = fakePortal([{ tx: "0x01", dest: "Ethereum", block: 1000 }]);
  const row = await read(makeCctpReader({ source: "Base", dataset: "base-mainnet", windows: 24, windowSeconds: 600 }), portal, fakeNet({ answers: { "0x01": { messages: [msg("Base", "Ethereum")] } } }));
  const streams = portal.calls.filter((c) => c[0] === "stream");
  assert.equal(streams.length, 24);
  assert.deepEqual(streams[0].slice(1, 3), [1000, 1299]); // 600 s of 2 s blocks
  assert.deepEqual(streams[1].slice(1, 3), [2800, 3099]); // one each hour
  assert.equal(row.windows, 24);
  assert.equal(row.seconds, 24 * 600);
});

test("a full-day read covers the whole day and says so", async () => {
  const portal = fakePortal([{ tx: "0x01", dest: "Base" }]);
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), portal, fakeNet({ answers: { "0x01": { messages: [msg("Ethereum", "Base")] } } }));
  assert.deepEqual(portal.calls.filter((c) => c[0] === "stream").map((c) => c.slice(1, 3)), [[1000, 44199]]);
  assert.equal(row.windows, 1);
  assert.equal(row.seconds, 86400);
});

test("a failed Portal read fails the part", async () => {
  const portal = fakePortal([]);
  portal.stream = async () => { throw new Error("SQD Portal 0 out_of_time"); };
  await assert.rejects(read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), portal, fakeNet({ answers: {} })), /out_of_time/);
});

// ── the network side: Circle's API and the destination chains' public RPCs ──
const res = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });
function net(responses, opts = {}) {
  const urls = [];
  let t = 0;
  const n = createCctpNet({ fetchImpl: async (url, init) => { urls.push([url, init?.body ? JSON.parse(init.body) : null]); const r = responses.shift(); if (r instanceof Error) throw r; return r; }, sleep: async (ms) => { t += ms; }, now: () => t, ...opts });
  return { n, urls };
}

test("Circle's details are asked by source domain and transaction, with no key", async () => {
  const { n, urls } = net([res(200, fixture("cctp-iris-ethereum.json"))]);
  const a = await n.messages(0, "0xabc");
  assert.equal(urls[0][0], "https://iris-api.circle.com/v2/messages/0?transactionHash=0xabc");
  assert.equal(a.messages.length, 1);
});

test("Circle's 404 means no message found (null); a busy answer is retried", async () => {
  assert.equal(await net([res(404, { error: "not found" })]).n.messages(0, "0x1"), null);
  const { n, urls } = net([res(429, {}, { "retry-after": "1" }), res(200, { messages: [] })]);
  assert.deepEqual(await n.messages(0, "0x1"), { messages: [] });
  assert.equal(urls.length, 2);
});

test("Circle failing every try is an error, not an empty answer", async () => {
  const { n } = net(Array.from({ length: 10 }, () => res(503, {})));
  await assert.rejects(n.messages(0, "0x1"), /Circle/);
});

test("an EVM arrival is the block time of the mint transaction", async () => {
  const { n, urls } = net([res(200, { result: { blockNumber: "0x10" } }), res(200, { result: { timestamp: "0x6553f100" } })]);
  assert.equal(await n.arrivalTime("Arbitrum", "0xmint"), 0x6553f100);
  assert.equal(urls[0][1].method, "eth_getTransactionReceipt");
  assert.equal(urls[1][1].method, "eth_getBlockByNumber");
});

test("a Solana arrival is the block time of the mint transaction, in one request", async () => {
  const { n, urls } = net([res(200, { result: { blockTime: 1797076900, slot: 5 } })]);
  assert.equal(await n.arrivalTime("Solana", "5sig"), 1797076900);
  assert.equal(urls.length, 1);
  assert.equal(urls[0][1].method, "getTransaction");
  assert.equal(urls[0][1].params[1].maxSupportedTransactionVersion, 1); // the Solana RPC refused version 1 transactions with 0 on 2026-12-12
});

test("a mint transaction the destination chain does not know is null, not a time", async () => {
  assert.equal(await net([res(200, { result: null })]).n.arrivalTime("Base", "0xmint"), null);
  assert.equal(await net([res(200, { result: null }), res(200, { result: null })]).n.arrivalTime("Solana", "sig"), null);
});

test("an RPC error answer is an error, never a time", async () => {
  await assert.rejects(net([res(200, { error: { code: -32000, message: "header not found" } })]).n.arrivalTime("Base", "0xmint"), /header not found/);
});

test("no request starts after the job's deadline", async () => {
  const { n, urls } = net([res(200, { messages: [] })], { deadline: -1 });
  await assert.rejects(n.messages(0, "0x1"), /out_of_time|deadline/);
  assert.equal(urls.length, 0);
});

test("the log says why chosen transfers could not be read, with no address or hash in it", async () => {
  const lines = [];
  const answers = { "0x01": { messages: [msg("Ethereum", "Base", { mint: "0xmint1" })] }, "0x02": fail("Circle: HTTP 503 after 5 tries (a transfer's details)"), "0x03": { messages: [msg("Ethereum", "Base")] }, "0x04": { messages: [msg("Ethereum", "Base")] } };
  const arrivals = { "0xmint1": fail(`Base RPC: transaction 0x${"ab".repeat(32)} not indexed`) };
  await makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }).readCctpDay({ day: "2026-12-12", portal: fakePortal(["0x01", "0x02", "0x03", "0x04"].map((tx) => ({ tx, dest: "Base" }))), net: fakeNet({ answers, arrivals }), log: { log: (l) => lines.push(l) } });
  assert.match(lines[0], /2 not readable \(/);
  assert.match(lines[0], /1: Base RPC: transaction \[left out\] not indexed/);
  assert.match(lines[0], /1: Circle: HTTP 503 after 5 tries[;)]/);
  assert.doesNotMatch(lines[0], /abab/);
});

// ── review fixes ──
const ten = (dest = "Base") => Array.from({ length: 10 }, (_, i) => ({ tx: `0x${i}`, dest }));
const okAll = (src, dest, burns) => Object.fromEntries(burns.map((b) => [b.tx, { messages: [msg(src, dest)] }]));

test("a bug (not a failed request or a bad answer) fails the part, never counts as an unreadable transfer", async () => {
  const burns = ten();
  const answers = { ...okAll("Ethereum", "Base", burns), "0x3": new TypeError("x is not a function") };
  await assert.rejects(read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers })), /x is not a function/);
});

test("hitting the job's deadline in Circle's call or an arrival fails the part, never a short row", async () => {
  const late = Object.assign(new NetError("out_of_time", "deadline reached"), {});
  const burns = ten();
  await assert.rejects(read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers: { ...okAll("Ethereum", "Base", burns), "0x5": late } })), /deadline/);
  const answers = okAll("Ethereum", "Base", burns); answers["0x5"] = { messages: [msg("Ethereum", "Base", { mint: "0xlate" })] };
  await assert.rejects(read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers, arrivals: { "0xlate": late } })), /deadline/);
});

test("exactly half timed is written; with under 10 chosen, all unreadable still fails", async () => {
  const burns = ten();
  const answers = Object.fromEntries(burns.map((b, i) => [b.tx, i < 5 ? fail("Circle 503") : { messages: [msg("Ethereum", "Base")] }]));
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers }));
  assert.equal(row.notTimed.notReadable, 5);
  const three = burns.slice(0, 3);
  await assert.rejects(read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(three), fakeNet({ answers: Object.fromEntries(three.map((b) => [b.tx, fail("Circle 503")])) })), /only 0 of 3/);
});

test("most arrivals unreadable fails the part too, not only Circle failing", async () => {
  const burns = ten();
  const answers = Object.fromEntries(burns.map((b) => [b.tx, { messages: [msg("Ethereum", "Base", { mint: `m${b.tx}` })] }]));
  const arrivals = Object.fromEntries(burns.slice(0, 6).map((b) => [`m${b.tx}`, fail("Base RPC 503")]));
  await assert.rejects(read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers, arrivals })), /only 4 of 10/);
});

test("a transaction with a burn on a route and one to another chain: only the route's transfer is chosen and timed", async () => {
  const portal = fakePortal([{ tx: "0x01", dest: "Arbitrum", block: 1000 }, { tx: "0x01", dest: "Optimism", block: 1000 }]);
  const answers = { "0x01": { messages: [msg("Ethereum", "Optimism"), msg("Ethereum", "Arbitrum")] } };
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), portal, fakeNet({ answers }));
  assert.deepEqual(row.burns, { routes: 1, other: 1 });
  assert.equal(row.chosen, 1);
  assert.deepEqual(row.routes.Arbitrum.fast.times, [20]);
});

test("a transaction with two burns on a route and one message in Circle's answer: one timed, one not readable, and the row passes its checks", async () => {
  const { checkCctpRow } = await import("../checks.mjs");
  const burns = [{ tx: "0x01", dest: "Base", block: 1000 }, { tx: "0x01", dest: "Base", block: 1000 }];
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers: { "0x01": { messages: [msg("Ethereum", "Base")] } } }));
  assert.equal(row.chosen, 2);
  assert.deepEqual(row.notTimed, { notArrived: 0, notReadable: 1 });
  assert.equal(checkCctpRow(row), null);
});

test("a CCTP V1 message and a complete message without the speed used are not timed", async () => {
  const burns = ten();
  const answers = okAll("Ethereum", "Base", burns);
  answers["0x1"] = { messages: [{ ...msg("Ethereum", "Base"), cctpVersion: 1 }] };
  answers["0x2"] = { messages: [msg("Ethereum", "Base", { executed: null })] };
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers }));
  assert.deepEqual(row.notTimed, { notArrived: 0, notReadable: 2 });
  assert.equal(row.routes.Base.fast.times.length, 8);
});

test("an RPC answer with neither result nor error is an error, not a missing arrival", async () => {
  await assert.rejects(net([res(200, { jsonrpc: "2.0", id: 1 })]).n.arrivalTime("Base", "0xmint"), /no result/);
});

test("an answer body that cannot be read (cut off or too slow) is a failed request, not a bug", async () => {
  const broken = { ...res(200, {}), json: async () => { throw new DOMException("The operation timed out.", "TimeoutError"); } };
  const e = await net([broken]).n.messages(0, "0x1").catch((x) => x);
  assert.ok(e instanceof NetError);
  assert.match(e.message, /could not be read \(TimeoutError\)/);
});

test("a Solana arrival falls back to the second public RPC when the first keeps refusing", async () => {
  const { n, urls } = net([...Array.from({ length: 5 }, () => res(429, {})), res(200, { result: { blockTime: 1797076900 } })]);
  assert.equal(await n.arrivalTime("Solana", "sig"), 1797076900);
  assert.equal(new URL(urls[0][0]).host, "solana-rpc.publicnode.com");
  assert.equal(new URL(urls.at(-1)[0]).host, "api.mainnet-beta.solana.com");
});

// ── transfers leaving Solana ──
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const to58 = (bytes) => { let n = BigInt("0x" + Buffer.from(bytes).toString("hex")), s = ""; while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; } return s; };
const solIns = ({ kind = "plain", dest, threshold = 1000 }, transactionIndex) => {
  const b = Buffer.alloc(kind === "plain" ? 96 : 132);
  Buffer.from(SOLANA_BURNS[kind].slice(2), "hex").copy(b, 0);
  b.writeBigUInt64LE(1_000_000n, 8); b.writeUInt32LE(DOMAIN[dest], 16); b.writeUInt32LE(threshold, 92);
  return { transactionIndex, data: to58(b) };
};
// burns: [{ tx, kind?, dest, threshold?, err?, ins?: [burn], slot }] → a fake Portal for Solana's slots
function solPortal(burns, change = () => {}) {
  const calls = [], first = 10_000, slots = 216_000; // 0.4 s a slot
  return {
    calls,
    async blockAt(dataset, t) { return t === D0 ? first : first + slots; },
    async stream(dataset, query, from, to, opts) {
      calls.push({ dataset, query, from, to, opts });
      const blocks = burns.filter((b) => b.slot >= from && b.slot <= to).map((b) => ({
        header: { number: b.slot, timestamp: D0 + Math.floor((b.slot - first) * 0.4) },
        transactions: [{ transactionIndex: 7, signatures: [b.tx], err: b.err ?? null }],
        instructions: (b.ins ?? [b]).map((x) => solIns(x, 7)),
      }));
      blocks.forEach(change);
      return blocks;
    },
  };
}
const solReader = () => makeCctpReader({ source: "Solana", dataset: "solana-mainnet", windows: 24, windowSeconds: 180 });

test("from Solana, only transfers that leave are asked for and counted, plain and with a hook; arrivals are not", async () => {
  const portal = solPortal([{ tx: "s1", dest: "Ethereum", slot: 10_000 }, { tx: "s2", kind: "hook", dest: "Base", threshold: 2000, slot: 10_001 }, { tx: "s3", kind: "hook", dest: "Optimism", slot: 10_002 }]);
  const answers = { s1: { messages: [msg("Solana", "Ethereum")] }, s2: { messages: [msg("Solana", "Base", { executed: 2000, fee: 0 })] } };
  const net = fakeNet({ answers });
  const row = await read(solReader(), portal, net);
  // the query names the CCTP program, USDC and the two burn instructions: no arrival instruction
  assert.deepEqual(portal.calls[0].query.instructions, [{ programId: [SOLANA_TOKEN_MESSENGER_V2], d8: [SOLANA_BURNS.plain, SOLANA_BURNS.hook], a10: [SOLANA_USDC], isCommitted: true, transaction: true }]);
  assert.deepEqual(row.burns, { routes: 2, other: 1 });
  assert.deepEqual(net.asked, ["s1", "s2"]);
  assert.deepEqual(row.routes.Ethereum.fast.times, [20]);
  assert.deepEqual(row.routes.Base.standard.times, [20]);
  assert.deepEqual(Object.keys(row.routes), ["Ethereum", "Arbitrum", "Base"]);
  const { checkCctpRow } = await import("../checks.mjs");
  assert.equal(checkCctpRow(row), null);
});

test("an arrival on Solana that comes back anyway fails the part, never counts as a transfer that left", async () => {
  const portal = solPortal([{ tx: "s1", dest: "Ethereum", slot: 10_000 }], (b) => { b.instructions[0].data = to58(Buffer.concat([Buffer.alloc(8, 9), Buffer.alloc(100)])); });
  await assert.rejects(read(solReader(), portal, fakeNet({ answers: {} })), /not a burn/);
});

test("Solana is read in 24 windows of 3 minutes, which may end on skipped slots", async () => {
  const portal = solPortal([{ tx: "s1", dest: "Base", slot: 10_000 }]);
  const row = await read(solReader(), portal, fakeNet({ answers: { s1: { messages: [msg("Solana", "Base")] } } }));
  assert.equal(portal.calls.length, 24);
  assert.deepEqual([portal.calls[0].from, portal.calls[0].to, portal.calls[1].from], [10_000, 10_449, 19_000]);
  assert.ok(portal.calls[0].opts.maxMissingTail > 0);
  assert.equal(row.windows, 24);
  assert.equal(row.seconds, 24 * 180);
});

test("a failed Solana transaction is not a transfer; two burns in one transaction are two", async () => {
  const portal = solPortal([{ tx: "bad", dest: "Base", err: { InstructionError: [0] }, slot: 10_000 }, { tx: "s2", ins: [{ dest: "Base" }, { kind: "hook", dest: "Base" }], slot: 10_001 }]);
  const net = fakeNet({ answers: { s2: { messages: [msg("Solana", "Base"), msg("Solana", "Base")] } } });
  const row = await read(solReader(), portal, net);
  assert.deepEqual(net.asked, ["s2"]);
  assert.equal(row.burns.routes, 2);
  assert.deepEqual(row.routes.Base.fast.times, [20, 20]);
});

test("a Solana burn that comes with no transaction, signature, result or time is a broken answer", async () => {
  for (const breakIt of [(b) => { b.transactions = []; }, (b) => { b.transactions[0].signatures = []; }, (b) => { delete b.transactions[0].err; }, (b) => { b.header.timestamp = null; }]) {
    const portal = solPortal([{ tx: "s1", dest: "Base", slot: 10_000 }], breakIt);
    await assert.rejects(read(solReader(), portal, fakeNet({ answers: { s1: { messages: [msg("Solana", "Base")] } } })), /Solana CCTP: a burn in slot 10000/);
  }
});

// ── delays and fast capacity ──
test("each route counts the transfers Circle gave details for and the delay reasons, also for ones not timed", async () => {
  const late = (m, delayReason) => ({ messages: [{ ...m, delayReason }] });
  const burns = ["0x01", "0x02", "0x03", "0x04", "0x05", "0x06"].map((tx) => ({ tx, dest: "Base" }));
  const ok = { messages: [msg("Ethereum", "Base")] };
  const answers = { "0x01": late(msg("Ethereum", "Base", { executed: 2000 }), "insufficient_fee"), "0x02": late(msg("Ethereum", "Base", { status: "pending_confirmations", mint: null }), "something_new"), "0x03": fail("Circle 503"), "0x04": ok, "0x05": ok, "0x06": ok };
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal(burns), fakeNet({ answers }));
  assert.equal(row.routes.Base.details, 5); // the one Circle could not be asked about is not counted as on time
  assert.deepEqual(row.routes.Base.delays, { insufficient_fee: 1, something_new: 1 });
  assert.equal(row.routes.Arbitrum.details, 0);
});

test("a delay reason with an address or hash in it, or a very long one, is cleaned before it is kept", async () => {
  const m = { ...msg("Ethereum", "Base"), delayReason: `held 0x${"ab".repeat(32)} ${"x y ".repeat(100)}` };
  const row = await read(makeCctpReader({ source: "Ethereum", dataset: "ethereum-mainnet" }), fakePortal([{ tx: "0x01", dest: "Base" }]), fakeNet({ answers: { "0x01": { messages: [m] } } }));
  const [reason] = Object.keys(row.routes.Base.delays);
  assert.ok(reason.startsWith("held [left out]"));
  assert.ok(reason.length <= 100);
});

const AT = Date.parse("2026-12-15T03:20:00Z");
test("the fast capacity is Circle's figure in USDC with the time it was read", async () => {
  const { n, urls } = net([res(200, { allowance: 53853810.05, lastUpdated: "2026-12-15T03:19:38.718Z" })], { now: () => AT });
  assert.deepEqual(await n.capacity(), { day: "2026-12-15", usdc: 53853810.05, at: "2026-12-15T03:20:00.000Z" });
  assert.equal(urls[0][0], "https://iris-api.circle.com/v2/fastBurn/USDC/allowance");
});

test("a fast capacity that is missing, not a number, below 0 or old is an error, never 0", async () => {
  const lastUpdated = "2026-12-15T03:19:00Z";
  for (const body of [{}, null, { allowance: null, lastUpdated }, { allowance: "5", lastUpdated }, { allowance: -1, lastUpdated }, { allowance: 5 }, { allowance: 5, lastUpdated: "2026-12-13T00:00:00Z" }])
    await assert.rejects(net([res(200, body)], { now: () => AT }).n.capacity(), NetError);
  await assert.rejects(net([res(404, {})], { now: () => AT }).n.capacity(), /HTTP 404/);
});

test("a transaction the first public RPC no longer keeps is asked of the next one; unknown to all is null", async () => {
  const { n, urls } = net([res(200, { result: null }), res(200, { result: { blockTime: 1797076900 } })]);
  assert.equal(await n.arrivalTime("Solana", "sig"), 1797076900);
  assert.deepEqual(urls.map((u) => new URL(u[0]).host), ["solana-rpc.publicnode.com", "api.mainnet-beta.solana.com"]);
  const none = net([res(200, { result: null }), res(200, { result: null })]);
  assert.equal(await none.n.arrivalTime("Solana", "sig"), null);
  assert.equal(none.urls.length, 2);
});

test("Solana's own public RPC is asked under its limit of 10 lookups in 10 s", async () => {
  const { RPCS } = await import("./cctp.mjs");
  assert.ok(RPCS.Solana.find((r) => r.url.includes("mainnet-beta")).gap > 1000);
});
