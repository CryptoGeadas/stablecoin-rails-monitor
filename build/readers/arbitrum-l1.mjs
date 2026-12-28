// The L1 part of the gas used by Arbitrum transactions, from public Arbitrum nodes (no key).
//
//   const l1Gas = makeArbitrumL1Gas({ urls?, fetchImpl?, sleep?, now?, workers? = 4, tries? = 12 })
//   await l1Gas([{ block, index, gas }]) → Map("block:index" → L1 gas)
//
// On Arbitrum, gasUsed holds an L2 part and an L1 part (gasUsedForL1, the cost of posting the
// transaction to Ethereum, in L2 gas). The SQD Portal does not have the L1 part, so it is read
// from each block's receipts (eth_getBlockReceipts), one call per block, a few blocks at a time.
// A failed answer is tried again on the next node after a short wait. A node that refuses
// (HTTP 429, too many calls) rests for as long as its Retry-After says (2 s more for each try when
// it says nothing, at most 30 s): the other workers skip it while another node is free, and a try
// waits out the rest only when every node is resting. A block whose receipts never come, or a
// receipt that does not match the transfer, is an error: the reader then fails the day instead
// of guessing.
//
// Free nodes that answer eth_getBlockReceipts with gasUsedForL1 (checked 2026-12-28). The Tenderly
// gateway was dropped then: it now answers every call with 429 and asks for an access key.
export const ARBITRUM_RPCS = [
  "https://arb1.arbitrum.io/rpc",
  "https://arbitrum-one-rpc.publicnode.com",
  "https://arbitrum.drpc.org",
  "https://arbitrum.meowrpc.com",
];
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_REST_MS = 30_000, REFUSED_STEP_MS = 2_000, FAILED_STEP_MS = 500;

// how long a node that answered 429 rests: its Retry-After in seconds, or 2 s more for each try
function restFor(res, i) {
  const after = Number(res.headers?.get?.("retry-after"));
  return Math.min(MAX_REST_MS, Number.isFinite(after) && after > 0 ? after * 1000 : REFUSED_STEP_MS * (i + 1));
}

export function makeArbitrumL1Gas({ urls = ARBITRUM_RPCS, fetchImpl = fetch, sleep = realSleep, now = Date.now, workers = 4, tries = 12 } = {}) {
  let calls = 0;
  const restUntil = new Map(); // node → the time it may be asked again, after a 429
  const resting = (u) => restUntil.get(u) > now();
  // the node at `at` round the list, or the next one that is not resting; if all rest, the one free
  // first, other than the node just tried when there is another
  function pick(at, tried) {
    const order = urls.map((_, k) => urls[(at + k) % urls.length]);
    const free = order.find((u) => !resting(u));
    if (free) return free;
    const others = order.length > 1 ? order.filter((u) => u !== tried) : order;
    return others.reduce((a, b) => (restUntil.get(b) < restUntil.get(a) ? b : a));
  }
  async function receipts(block) {
    let last = "", url = null;
    const first = calls++; // spreads blocks over the nodes; each retry moves to the next node
    for (let i = 0; i < tries; i++) {
      url = pick(first + i, url);
      const rest = (restUntil.get(url) ?? 0) - now();
      if (rest > 0) await sleep(rest); // every node is resting: wait until this one is free
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockReceipts", params: ["0x" + block.toString(16)] }),
          signal: AbortSignal.timeout(20_000),
        });
        if (res.status === 429) {
          restUntil.set(url, now() + restFor(res, i));
          throw new Error("HTTP 429");
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = await res.json();
        if (Array.isArray(j?.result)) return j.result;
        throw new Error(j?.error ? `RPC error ${j.error.code}: ${j.error.message}` : "no result");
      } catch (e) {
        last = `${e.message} (${url})`;
      }
      // a refused node rests (above); a plain failure waits a little before the next node
      if (i < tries - 1 && !resting(url)) await sleep(FAILED_STEP_MS * (i + 1));
    }
    throw new Error(`Arbitrum: the receipts of block ${block} could not be read: ${last}`);
  }

  return async function l1Gas(txs) {
    const byBlock = new Map();
    for (const t of txs) {
      if (!byBlock.has(t.block)) byBlock.set(t.block, []);
      byBlock.get(t.block).push(t);
    }
    const blocks = [...byBlock.keys()], out = new Map();
    let i = 0, failed = false;
    // one failed block stops every worker: the day has failed, so no more calls to the nodes
    async function worker() {
      try { while (i < blocks.length && !failed) await readBlock(blocks[i++]); } catch (e) { failed = true; throw e; }
    }
    async function readBlock(block) {
      const list = await receipts(block);
      for (const t of byBlock.get(block)) {
        const r = list.find((x) => Number(x?.transactionIndex) === t.index);
        if (!r) throw new Error(`Arbitrum: no receipt for transaction ${t.index} in block ${block}`);
        if (Number(r.gasUsed) !== t.gas) throw new Error(`Arbitrum: the receipt of transaction ${t.index} in block ${block} does not match the Portal (gas ${Number(r.gasUsed)}, not ${t.gas})`);
        if (r.gasUsedForL1 == null) throw new Error(`Arbitrum: the receipt of transaction ${t.index} in block ${block} has no gasUsedForL1`);
        out.set(`${block}:${t.index}`, Number(r.gasUsedForL1));
      }
    }
    await Promise.all(Array.from({ length: Math.min(workers, blocks.length) }, worker));
    return out;
  };
}
