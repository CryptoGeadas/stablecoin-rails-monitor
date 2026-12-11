// Tests for the SQD Portal client (portal.mjs), against a fake Portal. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPortal, PortalError } from "./portal.mjs";

const block = (number, extra = {}) => ({ header: { number, timestamp: 1_765_000_000 + number }, ...extra });
const lines = (blocks) => blocks.map((b) => JSON.stringify(b)).join("\n") + "\n";

// A fake Portal: answers each call with the next scripted response and records the requests.
// A fake clock: sleep() moves time forward, so spacing between requests can be checked.
function fake(responses, options = {}) {
  const calls = [];
  let t = 0, pumping = false;
  const now = () => t;
  // sleepers wake in time order, one at a time, so parallel streams see one shared clock
  const timers = [];
  const sleep = (ms) => new Promise((resolve) => { timers.push({ wake: t + ms, resolve }); if (!pumping) { pumping = true; setImmediate(pump); } });
  async function pump() {
    while (timers.length) {
      timers.sort((a, b) => a.wake - b.wake);
      const x = timers.shift();
      t = Math.max(t, x.wake);
      x.resolve();
      await new Promise((r) => setImmediate(r));
    }
    pumping = false;
  }
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, at: t, body: init.body ? JSON.parse(init.body) : null });
    const r = responses.shift();
    if (!r) throw new Error("no more scripted responses");
    if (r.throws) throw new Error(r.throws);
    const body = r.raw ?? (r.blocks ? lines(r.blocks) : JSON.stringify(r.json ?? ""));
    return new Response(r.status === 204 ? null : body, { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  return { portal: createPortal({ fetchImpl, sleep, now, ...options }), calls };
}
const busy = (retryAfter) => ({ status: 529, headers: retryAfter ? { "retry-after": String(retryAfter) } : {}, json: { error: { type: "rate_limit_error", code: "overloaded", message: "busy" } } });
const Q = { type: "evm", fields: { block: { number: true } } };

test("streams a range to its end, asking again from the block after the last one received", async () => {
  const { portal, calls } = fake([{ blocks: [block(100), block(120)] }, { blocks: [block(150), block(200)] }]);
  const got = await portal.stream("ethereum-mainnet", Q, 100, 200);
  assert.deepEqual(got.map((b) => b.header.number), [100, 120, 150, 200]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.fromBlock, 100);
  assert.equal(calls[1].body.fromBlock, 121);
  assert.equal(calls[1].body.toBlock, 200);
  assert.match(calls[0].url, /\/datasets\/ethereum-mainnet\/stream$/);
});

test("a stream that stops before the end of the range is an error, never a short result", async () => {
  const { portal } = fake([{ blocks: [block(100), block(150)] }, { status: 204 }]);
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), (e) => e instanceof PortalError && /stopped at block 150/.test(e.message));
});

test("an empty answer before the end of the range is an error", async () => {
  const { portal } = fake([{ raw: "" }]);
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), PortalError);
});

test("a cut-off last line is an error, not the end of the data", async () => {
  const { portal } = fake([{ raw: lines([block(100)]) + '{"header":{"numb' }]);
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), PortalError);
});

test("blocks out of order or past the range are an error", async () => {
  const { portal } = fake([{ blocks: [block(120), block(110)] }]);
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), PortalError);
  const b = fake([{ blocks: [block(100), block(201)] }]);
  await assert.rejects(b.portal.stream("ethereum-mainnet", Q, 100, 200), PortalError);
});

test("an overloaded answer is retried after the Retry-After the Portal asks for", async () => {
  const { portal, calls } = fake([busy(7), { blocks: [block(100), block(200)] }]);
  const got = await portal.stream("ethereum-mainnet", Q, 100, 200);
  assert.equal(got.length, 2);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].at - calls[0].at >= 7000, `waited ${calls[1].at - calls[0].at} ms`);
  assert.deepEqual(calls[1].body, calls[0].body, "the same request is repeated");
});

test("429, 503 and a dropped connection are retried too", async () => {
  const { portal } = fake([{ status: 429, headers: { "retry-after": "1" }, json: {} }, { status: 503, json: { error: { code: "no_workers" } } }, { throws: "socket hang up" }, { blocks: [block(100), block(200)] }]);
  assert.equal((await portal.stream("ethereum-mainnet", Q, 100, 200)).length, 2);
});

test("a request error the Portal cannot fix by waiting stops at once", async () => {
  const { portal, calls } = fake([{ status: 400, json: { error: { code: "invalid_request", message: "bad field" } } }]);
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), (e) => e instanceof PortalError && e.status === 400 && /bad field/.test(e.message));
  assert.equal(calls.length, 1);
});

test("gives up after the last retry with an error", async () => {
  const { portal, calls } = fake(Array.from({ length: 4 }, () => busy(1)), { maxRetries: 3 });
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), (e) => e instanceof PortalError && e.status === 529);
  assert.equal(calls.length, 4, "one try and three retries");
});

test("waits the longer of the Retry-After and 2 s times the try, never more than 60 s", async () => {
  const { portal, calls } = fake([busy(), busy(1), busy(5), busy(600), { blocks: [block(100), block(200)] }]);
  await portal.stream("ethereum-mainnet", Q, 100, 200);
  const gaps = calls.slice(1).map((c, i) => c.at - calls[i].at);
  assert.deepEqual(gaps, [2000, 4000, 6000, 60_000]);
});

test("stays patient on a busy day: 20 overloaded answers in a row are still retried", async () => {
  const { portal, calls } = fake([...Array.from({ length: 20 }, () => busy(1)), { blocks: [block(100), block(200)] }]);
  assert.equal((await portal.stream("ethereum-mainnet", Q, 100, 200)).length, 2);
  assert.equal(calls.length, 21);
  const { portal: p2 } = fake(Array.from({ length: 21 }, () => busy(1)));
  await assert.rejects(p2.stream("ethereum-mainnet", Q, 100, 200), (e) => e instanceof PortalError && e.status === 529);
});

test("never waits past the job's deadline: it stops with an out-of-time error instead", async () => {
  const { portal, calls } = fake([busy(30), busy(30), { blocks: [block(100), block(200)] }], { deadline: 40_000 });
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), (e) => e instanceof PortalError && e.code === "out_of_time" && /deadline/.test(e.message));
  assert.equal(calls.length, 2, "the second wait would end after the deadline, so no third request");
  const { portal: late, calls: none } = fake([{ blocks: [block(100), block(200)] }], { deadline: -1 });
  await assert.rejects(late.blockAt("ethereum-mainnet", 1), (e) => e.code === "out_of_time");
  assert.equal(none.length, 0, "no request starts after the deadline");
});

test("a retry in the middle of a range asks again from where the read had got to", async () => {
  const { portal, calls } = fake([{ blocks: [block(100), block(150)] }, busy(2), { blocks: [block(200)] }]);
  assert.equal((await portal.stream("ethereum-mainnet", Q, 100, 200)).length, 3);
  assert.deepEqual(calls.map((c) => c.body.fromBlock), [100, 151, 151]);
});

test("sends no key: no authorization header on any request", async () => {
  const seen = [];
  const portal = createPortal({ fetchImpl: async (u, init = {}) => (seen.push(init.headers ?? {}), new Response(lines([block(100), block(200)]))), sleep: async () => {} });
  await portal.stream("ethereum-mainnet", Q, 100, 200);
  for (const h of seen) assert.deepEqual(Object.keys(h).filter((k) => /auth|key/i.test(k)), []);
});

test("keeps under 20 requests in 10 seconds, also across parallel streams", async () => {
  const responses = Array.from({ length: 30 }, (_, i) => ({ blocks: [block(i * 10), block(i * 10 + 9)] }));
  const { portal, calls } = fake(responses);
  await Promise.all(Array.from({ length: 30 }, (_, i) => portal.stream("ethereum-mainnet", Q, i * 10, i * 10 + 9)));
  const at = calls.map((c) => c.at).sort((a, b) => a - b);
  for (let i = 19; i < at.length; i++) assert.ok(at[i] - at[i - 19] >= 10_000, `20 requests within ${at[i] - at[i - 19]} ms`);
});

test("blockAt returns the first block at or after a time", async () => {
  const { portal, calls } = fake([{ json: { block_number: 23_950_000 } }]);
  assert.equal(await portal.blockAt("ethereum-mainnet", 1_765_238_400), 23_950_000);
  assert.match(calls[0].url, /\/datasets\/ethereum-mainnet\/timestamps\/1765238400\/block$/);
  const bad = fake([{ json: { nope: 1 } }]);
  await assert.rejects(bad.portal.blockAt("ethereum-mainnet", 1), PortalError);
});

test("on a chain that skips slots, a range may end a few missing slots early, but no more", async () => {
  // Solana: slots 196..200 were skipped, so the Portal has nothing after 195
  let { portal } = fake([{ blocks: [block(100), block(195)] }, { raw: "" }]);
  assert.deepEqual((await portal.stream("solana-mainnet", Q, 100, 200, { maxMissingTail: 10 })).map((b) => b.header.number), [100, 195]);
  ({ portal } = fake([{ blocks: [block(100), block(195)] }, { status: 204 }]));
  assert.equal((await portal.stream("solana-mainnet", Q, 100, 200, { maxMissingTail: 10 })).length, 2);
  // a longer gap is a broken read, not skipped slots
  ({ portal } = fake([{ blocks: [block(100), block(150)] }, { raw: "" }]));
  await assert.rejects(portal.stream("solana-mainnet", Q, 100, 200, { maxMissingTail: 10 }), /stopped at block 150/);
  // nothing at all is never a complete range
  ({ portal } = fake([{ raw: "" }]));
  await assert.rejects(portal.stream("solana-mainnet", Q, 195, 200, { maxMissingTail: 10 }), PortalError);
});

test("the missing tail limit is exact, and without it every chain stays strict", async () => {
  let { portal } = fake([{ blocks: [block(100), block(190)] }, { raw: "" }]);
  assert.equal((await portal.stream("solana-mainnet", Q, 100, 200, { maxMissingTail: 10 })).length, 2, "10 missing: allowed");
  ({ portal } = fake([{ blocks: [block(100), block(189)] }, { raw: "" }]));
  await assert.rejects(portal.stream("solana-mainnet", Q, 100, 200, { maxMissingTail: 10 }), /stopped at block 189/, "11 missing: refused");
  ({ portal } = fake([{ blocks: [block(100), block(199)] }, { raw: "" }]));
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), /stopped at block 199/, "default: 1 missing is refused");
});

test("a dropped connection near the deadline also stops with out-of-time instead of waiting past it", async () => {
  const { portal, calls } = fake([{ throws: "socket hang up" }, { blocks: [block(100), block(200)] }], { deadline: 1000 });
  await assert.rejects(portal.stream("ethereum-mainnet", Q, 100, 200), (e) => e.code === "out_of_time");
  assert.equal(calls.length, 1);
});

test("a request held back by the shared limit past the deadline is not sent", async () => {
  // two parallel reads: the second waits 550 ms for its turn, which ends after the deadline
  const { portal, calls } = fake([{ json: { block_number: 7 } }, { json: { block_number: 8 } }], { deadline: 300 });
  const [a, b] = await Promise.allSettled([portal.blockAt("ethereum-mainnet", 1), portal.blockAt("ethereum-mainnet", 2)]);
  assert.equal(a.value, 7);
  assert.equal(b.reason.code, "out_of_time");
  assert.equal(calls.length, 1);
});
