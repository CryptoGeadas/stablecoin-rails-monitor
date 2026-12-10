// The L1 part of the gas used by Arbitrum transactions, from public Arbitrum nodes (no key).
//
//   const l1Gas = makeArbitrumL1Gas({ urls?, fetchImpl?, sleep?, workers? = 4, tries? = 8 })
//   await l1Gas([{ block, index, gas }]) → Map("block:index" → L1 gas)
//
// On Arbitrum, gasUsed holds an L2 part and an L1 part (gasUsedForL1, the cost of posting the
// transaction to Ethereum, in L2 gas). The SQD Portal does not have the L1 part, so it is read
// from each block's receipts (eth_getBlockReceipts), one call per block, a few blocks at a time.
// A failed or refused answer is tried again on the next node after a short wait. A block whose
// receipts never come, or a receipt that does not match the transfer, is an error: the reader
// then fails the day instead of guessing.

export const ARBITRUM_RPCS = ["https://arbitrum.gateway.tenderly.co", "https://arb1.arbitrum.io/rpc"];
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeArbitrumL1Gas({ urls = ARBITRUM_RPCS, fetchImpl = fetch, sleep = realSleep, workers = 4, tries = 8 } = {}) {
  let calls = 0;
  async function receipts(block) {
    let last = "";
    const first = calls++; // spreads blocks over the nodes; each retry moves to the next node
    for (let i = 0; i < tries; i++) {
      const url = urls[(first + i) % urls.length];
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockReceipts", params: ["0x" + block.toString(16)] }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = await res.json();
        if (Array.isArray(j?.result)) return j.result;
        throw new Error(j?.error ? `RPC error ${j.error.code}: ${j.error.message}` : "no result");
      } catch (e) {
        last = `${e.message} (${url})`;
      }
      if (i < tries - 1) await sleep(500 * (i + 1));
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
