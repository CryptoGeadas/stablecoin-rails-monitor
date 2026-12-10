// Check 4: CCTP V2 settlement time on the 12 routes between Ethereum, Arbitrum, Solana and Base, for 2026-12-08 (UTC).
// Burns from SQD (EVM: TokenMessengerV2 DepositForBurn logs; Solana: TokenMessengerMinterV2 instructions),
// message details from Circle Iris v2, arrival time from the destination chain's public RPC.
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { blockAt, stream, q, day, get, UA, JSONH, sleep, stats } from "./lib.mjs";
process.on("unhandledRejection", (e) => console.log("UNHANDLED", e?.stack || e));
process.on("exit", (c) => console.log("process exit", c));
const DAY = process.env.DAY || "2026-12-08", PER_SOURCE = 200, t0 = Date.now();
const TM2 = "0x28b5a0e9c621a5badaa536219b3a228c8168cf5d";
const SOL_TMM2 = "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe"; // candidate TokenMessengerMinterV2 program id (checked below)
const NAME = { 0: "Ethereum", 3: "Arbitrum", 5: "Solana", 6: "Base" };
const SRC = [[0, "ethereum-mainnet"], [3, "arbitrum-one"], [6, "base-mainnet"], [5, "solana-mainnet"]];
const RPC = { 0: ["https://ethereum-rpc.publicnode.com", "https://eth.llamarpc.com"], 3: ["https://arb1.arbitrum.io/rpc"], 6: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"], 5: ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"] };
// node cctp-day.mjs <domain> collects one source and saves it; node cctp-day.mjs report prints the table.
// node cctp-day.mjs <domain> <windows> <seconds> reads short windows spread over the day instead of the whole day.
const MODE = process.argv[2], WINDOWS = Number(process.argv[3] || 0), SECS = Number(process.argv[4] || 0);
const file = (d) => `${process.env.OUT || ""}cctp-rows-${d}.json`;
const disc = (n) => "0x" + createHash("sha256").update("global:" + n).digest("hex").slice(0, 16);
const SOL_BURN = [disc("deposit_for_burn"), disc("deposit_for_burn_with_hook")];
const toSec = (t) => (t > 1e12 ? Math.floor(t / 1000) : t);

async function rpc(urls, method, params) {
  for (const u of urls) {
    try {
      const r = await get(u, { method: "POST", headers: JSONH, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }, 4);
      const j = await r.json();
      if (j.result) return j.result;
    } catch {}
  }
  return null;
}
async function arrival(dest, hash) {
  if (dest === 5) { const t = await rpc(RPC[5], "getTransaction", [hash, { encoding: "json", maxSupportedTransactionVersion: 0 }]); return t?.blockTime ?? null; }
  if (!RPC[dest]) return null;
  const rc = await rpc(RPC[dest], "eth_getTransactionReceipt", [hash]); if (!rc) return null;
  const b = await rpc(RPC[dest], "eth_getBlockByNumber", [rc.blockNumber, false]); return b ? parseInt(b.timestamp, 16) : null;
}

const rows = [], perSource = {};
if (MODE === "report") for (const [d] of SRC) { if (!existsSync(file(d))) { console.log(NAME[d], "NO DATA"); continue; } const f = JSON.parse(readFileSync(file(d))); rows.push(...f.rows); perSource[NAME[d]] = f.info; }
for (const [dom, ds] of SRC) {
  if (String(dom) !== MODE) continue;
  let noMessage = 0, irisErrors = 0;
  try {
    const a = await blockAt(ds, day(DAY + "T00:00:00Z")), b = (await blockAt(ds, day(DAY + "T00:00:00Z") + 86400)) - 1;
    const burns = [], t1 = Date.now();
    const len = Math.round((SECS * (b - a + 1)) / 86400);
    const ranges = WINDOWS ? Array.from({ length: WINDOWS }, (_, i) => { const x = a + Math.floor(((b - a + 1) * i) / WINDOWS); return [x, x + len - 1]; }) : [[a, b]];
    if (dom === 5) {
      for (const [x, y] of ranges) await stream(ds, { type: "solana", fields: { block: { number: true, timestamp: true }, transaction: { transactionIndex: true, signatures: true, err: true }, instruction: { transactionIndex: true, programId: true } },
        instructions: [{ programId: [SOL_TMM2], d8: SOL_BURN, isCommitted: true, transaction: true }] }, x, y, (blk) => {
        for (const t of blk.transactions || []) if (!t.err) burns.push({ tx: t.signatures[0], ts: toSec(blk.header.timestamp) });
      });
    } else {
      for (const [x, y] of ranges) await stream(ds, { type: "evm", fields: { block: { number: true, timestamp: true }, log: { topics: true, transactionHash: true } }, logs: [{ address: [TM2] }] }, x, y, (blk) => {
        for (const g of blk.logs || []) if (g.topics.length === 4) burns.push({ tx: g.transactionHash, ts: toSec(blk.header.timestamp) });
      });
    }
    const uniq = [...new Map(burns.map((x) => [x.tx, x])).values()];
    const step = Math.max(1, Math.floor(uniq.length / PER_SOURCE));
    const sample = uniq.filter((_, i) => i % step === 0).slice(0, PER_SOURCE);
    perSource[NAME[dom]] = { txsOnDay: uniq.length, sampled: sample.length };
    console.log(`${NAME[dom]}: ${uniq.length} transactions with CCTP V2 activity ${WINDOWS ? `in ${WINDOWS} windows of ${SECS}s` : "in the full day"} on ${DAY} (read in ${Math.round((Date.now() - t1) / 1000)}s), sampling ${sample.length}`);
    for (const s of sample) {
      try {
        const r = await get(`https://iris-api.circle.com/v2/messages/${dom}?transactionHash=${s.tx}`, { headers: UA }, 4);
        if (r.status === 404) { noMessage++; continue; }
        const j = await r.json();
        for (const m of j.messages || []) {
          const d = m.decodedMessage || {}, body = d.decodedMessageBody || {};
          rows.push({ src: dom, ts: s.ts, dest: Number(d.destinationDomain), status: m.status, fast: Number(d.finalityThresholdExecuted) <= 1000, amount: Number(body.amount) / 1e6, fee: Number(body.feeExecuted ?? 0) / 1e6, mintTx: m.destinationMintTxHash || null, delay: m.delayReason || null });
        }
      } catch (e) { irisErrors++; console.log("iris error", e.message.slice(0, 80)); }
      await sleep(120);
    }
    for (const r of rows) if (NAME[r.dest] && r.dest !== r.src && r.status === "complete" && r.mintTx) { const t = await arrival(r.dest, r.mintTx); if (t) r.secs = t - r.ts; }
    Object.assign(perSource[NAME[dom]], { noMessage, irisErrors, secs: Math.round((Date.now() - t0) / 1000), requests: stats.requests, retries: stats.retries });
    writeFileSync(WINDOWS && dom !== 5 && !process.env.OUT ? `cctp-rows-${dom}-sampled.json` : file(dom), JSON.stringify({ info: perSource[NAME[dom]], rows }));
    console.log("saved", JSON.stringify(perSource[NAME[dom]]));
  } catch (e) { console.log(NAME[dom], "FAIL", e.message.slice(0, 200)); }
}

const ours = rows.filter((r) => NAME[r.dest] && r.dest !== r.src);
console.log(`\nmessages: ${rows.length}; to the other 3 rails: ${ours.length}; to other chains: ${rows.length - ours.length}; not complete: ${rows.filter((r) => r.status !== "complete").length}; delayed: ${rows.filter((r) => r.delay).length}`);
if (MODE !== "report") process.exit(rows.length ? 0 : 1);
console.log("route               speed     sent  timed  median    slowest(p90)  median fee");
for (const s of [0, 3, 5, 6]) for (const d of [0, 3, 5, 6]) {
  if (s === d) continue;
  for (const fast of [true, false]) {
    const g = ours.filter((r) => r.src === s && r.dest === d && r.fast === fast), t = g.filter((r) => r.secs != null).map((r) => r.secs);
    const fmt = (x) => (x == null ? "-" : x < 120 ? `${x}s` : `${(x / 60).toFixed(1)}m`);
    const fee = g.filter((r) => r.amount > 0).map((r) => (r.fee / r.amount) * 100);
    console.log(`${NAME[s]} -> ${NAME[d]}`.padEnd(20), (fast ? "fast" : "standard").padEnd(9), String(g.length).padStart(4), String(t.length).padStart(6), fmt(q(t, 0.5)).padStart(8), (t.length >= 20 ? fmt(q(t, 0.9)) : "n<20").padStart(13), fee.length ? `${q(fee, 0.5).toFixed(4)}%` : "-");
  }
}
console.log(`\nper source: ${JSON.stringify(perSource)}\nrun time ${Math.round((Date.now() - t0) / 1000)}s, SQD/HTTP requests ${stats.requests}, retries ${stats.retries}, data ${(stats.bytes / 1e6).toFixed(1)} MB`);
