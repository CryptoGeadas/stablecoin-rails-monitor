// Check 2: outage minutes from block headers, 2026-12-01 .. 2026-12-08 (UTC), plus the Base halt day 2025-08-05.
// Timestamp chains: count every gap between blocks longer than 60 s.
// OP Stack (Base): timestamps never gap, so also count runs of "empty" blocks (only the system deposit) longer than 60 s.
import { blockAt, stream, day, stats } from "./lib.mjs";
const FROM = process.env.FROM || "2026-12-01T00:00:00Z", TO = process.env.TO || "2026-12-08T00:00:00Z";
const chains = [
  ["ethereum-mainnet", "evm"], ["tron-mainnet", "tron"], ["binance-mainnet", "evm"],
  ["solana-mainnet", "solana"], ["arbitrum-one", "evm"], ["base-mainnet", "evm"],
];
const EMPTY_GAS = 200000; // a Base block with only the L1-info deposit uses well under this
const toSec = (t) => (t > 1e12 ? Math.floor(t / 1000) : t);

async function scan(ds, type, fromIso, toIso, opStack) {
  const t0 = Date.now(), b0 = stats.bytes;
  const a = await blockAt(ds, day(fromIso)), b = (await blockAt(ds, day(toIso))) - 1;
  let prev = null, n = 0, gaps = [], emptyStart = null, emptyRuns = [];
  const fields = { block: { number: true, timestamp: true, ...(opStack ? { gasUsed: true } : {}) } };
  await stream(ds, { type, includeAllBlocks: true, fields }, a, b, (blk) => {
    n++;
    const ts = toSec(blk.header.timestamp);
    if (prev && ts - prev.ts > 60) gaps.push({ at: new Date(prev.ts * 1000).toISOString(), secs: ts - prev.ts, block: blk.header.number });
    if (opStack) {
      const empty = Number(BigInt(blk.header.gasUsed ?? 0)) < EMPTY_GAS;
      if (empty && emptyStart == null) emptyStart = ts;
      if (!empty && emptyStart != null) { if (ts - emptyStart > 60) emptyRuns.push({ at: new Date(emptyStart * 1000).toISOString(), secs: ts - emptyStart }); emptyStart = null; }
    }
    prev = { ts };
  });
  const gapMin = gaps.reduce((s, g) => s + g.secs, 0) / 60, emptyMin = emptyRuns.reduce((s, g) => s + g.secs, 0) / 60;
  console.log(`${ds.padEnd(17)} ${fromIso.slice(0, 10)}..${toIso.slice(0, 10)} blocks ${n} (expected ${b - a + 1}) | gaps>60s: ${gaps.length} = ${gapMin.toFixed(1)} min ${JSON.stringify(gaps.slice(0, 5))}` + (opStack ? ` | empty runs>60s: ${emptyRuns.length} = ${emptyMin.toFixed(1)} min ${JSON.stringify(emptyRuns.slice(0, 5))}` : "") + ` | ${Math.round((Date.now() - t0) / 1000)}s, ${((stats.bytes - b0) / 1e6).toFixed(0)} MB`);
}

const only = process.argv[2];
if (!only || only === "base-halt") await scan("base-mainnet", "evm", "2025-08-05T00:00:00Z", "2025-08-06T00:00:00Z", true).catch((e) => console.log("base halt FAIL", e.message));
if (only !== "base-halt") for (const [ds, type] of chains) {
  if (only && only !== ds) continue;
  await scan(ds, type, FROM, TO, ds === "base-mainnet").catch((e) => console.log(ds, "FAIL", e.message.slice(0, 200)));
}
console.log(`total requests ${stats.requests}, retries ${stats.retries}, data ${(stats.bytes / 1e6).toFixed(0)} MB`);
