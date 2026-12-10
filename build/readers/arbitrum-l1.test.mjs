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
