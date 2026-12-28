import { test } from "node:test";
import assert from "node:assert/strict";
import { makeArbitrumL1Gas, ARBITRUM_RPCS } from "./arbitrum-l1.mjs";

const hex = (n) => "0x" + n.toString(16);
const receipt = (index, gasUsed, l1) => ({ transactionIndex: hex(index), gasUsed: hex(gasUsed), gasUsedForL1: hex(l1), transactionHash: "0x" + "ab".repeat(32) });
const ok = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result }) });
const noSleep = async () => {};

test("reads each block's receipts once and returns the L1 gas of each transfer asked", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push([url, body.method, body.params[0]]);
    const n = Number(body.params[0]);
    return ok(n === 100 ? [receipt(0, 21_000, 0), receipt(1, 105_000, 60_000), receipt(2, 45_500, 300)] : [receipt(0, 70_000, 12_000)]);
  };
  const l1Gas = makeArbitrumL1Gas({ fetchImpl, sleep: noSleep });
  const m = await l1Gas([{ block: 100, index: 1, gas: 105_000 }, { block: 100, index: 2, gas: 45_500 }, { block: 101, index: 0, gas: 70_000 }]);
  assert.deepEqual([...m.entries()].sort(), [["100:1", 60_000], ["100:2", 300], ["101:0", 12_000]]);
  assert.equal(calls.length, 2, "one call per block");
  assert.ok(calls.every(([, method]) => method === "eth_getBlockReceipts"));
  assert.deepEqual(calls.map((c) => c[2]).sort(), ["0x64", "0x65"]);
  assert.ok(calls.every(([url]) => ARBITRUM_RPCS.includes(url)));
});

test("a failed or refused answer is tried again on the next public node", async () => {
  const urls = [];
  let n = 0;
  const fetchImpl = async (url) => {
    urls.push(url);
    n++;
    if (n === 1) throw new Error("socket hang up");
    if (n === 2) return { ok: false, status: 429, json: async () => ({}) };
    if (n === 3) return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "limit" } }) };
    return ok([receipt(0, 50_000, 100)]);
  };
  const m = await makeArbitrumL1Gas({ fetchImpl, sleep: noSleep }).call(null, [{ block: 7, index: 0, gas: 50_000 }]);
  assert.equal(m.get("7:0"), 100);
  assert.equal(urls.length, 4);
  assert.notEqual(urls[0], urls[1], "switches node after a failure");
});

test("a block whose receipts never come is an error after the last try", async () => {
  let n = 0;
  const fetchImpl = async () => (n++, { ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(makeArbitrumL1Gas({ fetchImpl, sleep: noSleep, tries: 3 })([{ block: 7, index: 0, gas: 1 }]), /receipts of block 7/);
  assert.equal(n, 3);
});

test("a receipt that does not match the transfer's gas, or has no L1 gas, is an error", async () => {
  const wrong = makeArbitrumL1Gas({ fetchImpl: async () => ok([receipt(0, 49_999, 100)]), sleep: noSleep });
  await assert.rejects(wrong([{ block: 7, index: 0, gas: 50_000 }]), /does not match/);
  const missing = makeArbitrumL1Gas({ fetchImpl: async () => ok([{ transactionIndex: "0x0", gasUsed: hex(50_000) }]), sleep: noSleep });
  await assert.rejects(missing([{ block: 7, index: 0, gas: 50_000 }]), /gasUsedForL1/);
  const gone = makeArbitrumL1Gas({ fetchImpl: async () => ok([receipt(1, 50_000, 100)]), sleep: noSleep });
  await assert.rejects(gone([{ block: 7, index: 0, gas: 50_000 }]), /no receipt/);
});

test("no more than the set number of blocks are asked at once", async () => {
  let open = 0, most = 0;
  const fetchImpl = async (url, init) => {
    open++; most = Math.max(most, open);
    await new Promise((r) => setTimeout(r, 2));
    open--;
    return ok([receipt(0, 50_000, 1)]);
  };
  const txs = Array.from({ length: 20 }, (_, i) => ({ block: i, index: 0, gas: 50_000 }));
  const m = await makeArbitrumL1Gas({ fetchImpl, sleep: noSleep, workers: 3 })(txs);
  assert.equal(m.size, 20);
  assert.equal(most, 3);
});

test("one block that does not match stops the other workers: no more calls after the day has failed", async () => {
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    const n = Number(JSON.parse(init.body).params[0]);
    await new Promise((r) => setTimeout(r, 1));
    return ok([receipt(0, n === 0 ? 1 : 50_000, 1)]); // block 0 does not match its transfer
  };
  const txs = Array.from({ length: 50 }, (_, i) => ({ block: i, index: 0, gas: 50_000 }));
  await assert.rejects(makeArbitrumL1Gas({ fetchImpl, sleep: noSleep, workers: 4 })(txs), /does not match/);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(calls <= 8, `${calls} calls`);
});

test("retries of one block go round the nodes, whatever the other workers do", async () => {
  const byBlock = {};
  const fetchImpl = async (url, init) => {
    const n = Number(JSON.parse(init.body).params[0]);
    (byBlock[n] ??= []).push(url);
    return byBlock[n].length < 3 ? { ok: false, status: 429, json: async () => ({}) } : ok([receipt(0, 50_000, 1)]);
  };
  const txs = Array.from({ length: 6 }, (_, i) => ({ block: i, index: 0, gas: 50_000 }));
  await makeArbitrumL1Gas({ fetchImpl, sleep: noSleep, workers: 4 })(txs);
  for (const urls of Object.values(byBlock)) { assert.notEqual(urls[0], urls[1]); assert.notEqual(urls[1], urls[2]); }
});

// Issue #29: the Tenderly gateway now needs a key and answers 429 to every call; arb1 alone then
// hits its own limit and the day fails.
test("the node that needs a key is not used; four free nodes share the calls", () => {
  assert.ok(!ARBITRUM_RPCS.some((u) => u.includes("tenderly")));
  assert.deepEqual([...ARBITRUM_RPCS].sort(), ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com", "https://arbitrum.drpc.org", "https://arbitrum.meowrpc.com"]);
});

test("a node that refuses every call (429) does not fail the day, and is rested instead of asked again and again", async () => {
  const urls = ["https://a", "https://b", "https://c"];
  const asked = { "https://a": 0, "https://b": 0, "https://c": 0 };
  let t = 0;
  const fetchImpl = async (url) => {
    asked[url]++;
    return url === "https://a" ? { ok: false, status: 429, headers: new Headers(), json: async () => ({}) } : ok([receipt(0, 50_000, 7)]);
  };
  const txs = Array.from({ length: 40 }, (_, i) => ({ block: 1000 + i, index: 0, gas: 50_000 }));
  const m = await makeArbitrumL1Gas({ urls, fetchImpl, sleep: async (ms) => { t += ms; }, now: () => t, workers: 4 })(txs);
  assert.equal(m.size, 40, "every block read");
  assert.ok(asked["https://a"] <= 4, `the refusing node was asked ${asked["https://a"]} times`);
});

test("a 429 waits longer than other failures, and as long as the node's Retry-After says", async () => {
  const waits = [];
  let n = 0, t = 0;
  const refuse = (after) => ({ ok: false, status: 429, headers: new Headers(after ? { "retry-after": String(after) } : {}), json: async () => ({}) });
  const fetchImpl = async () => (++n === 1 ? refuse(7) : n === 2 ? refuse() : n === 3 ? { ok: false, status: 502, headers: new Headers(), json: async () => ({}) } : ok([receipt(0, 50_000, 1)]));
  await makeArbitrumL1Gas({ urls: ["https://a"], fetchImpl, sleep: async (ms) => { waits.push(ms); t += ms; }, now: () => t })([{ block: 1, index: 0, gas: 50_000 }]);
  assert.equal(waits[0], 7000, "Retry-After of 7 s");
  assert.ok(waits[1] >= 2000, `a 429 without Retry-After waits at least 2 s, not ${waits[1]}`);
  assert.ok(waits[2] < waits[1], "a plain failure waits less than a 429");
});

test("a Retry-After longer than 30 s is cut to 30 s: the reading deadline is shared", async () => {
  const waits = [];
  let n = 0;
  const fetchImpl = async () => (++n === 1 ? { ok: false, status: 429, headers: new Headers({ "retry-after": "600" }), json: async () => ({}) } : ok([receipt(0, 50_000, 1)]));
  await makeArbitrumL1Gas({ urls: ["https://a"], fetchImpl, sleep: async (ms) => { waits.push(ms); }, now: () => 0 })([{ block: 1, index: 0, gas: 50_000 }]);
  assert.deepEqual(waits, [30_000]);
});

test("when every node refuses, the block is still an error after the last try, never a guess", async () => {
  let t = 0;
  const fetchImpl = async () => ({ ok: false, status: 429, headers: new Headers(), json: async () => ({}) });
  await assert.rejects(makeArbitrumL1Gas({ urls: ["https://a", "https://b"], fetchImpl, sleep: async (ms) => { t += ms; }, now: () => t, tries: 5 })([{ block: 9, index: 0, gas: 1 }]), /receipts of block 9 could not be read: HTTP 429/);
});
