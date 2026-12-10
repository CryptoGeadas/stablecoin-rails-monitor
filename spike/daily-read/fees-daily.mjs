// Check 5: fees for one day the way the daily job would read them. Usage: node fees-daily.mjs <YYYY-MM-DD> [samples per day]
// 6 chains in parallel, both tokens of a chain in one query, sample blocks placed evenly by block number (2 lookups per chain).
import { blockAt, stream, q, big, day, get, UA, stats } from "./lib.mjs";
import { writeFileSync } from "node:fs";
process.on("exit", (c) => console.log("process exit", c));
const DAY = process.argv[2], N = Number(process.argv[3] || 24), t0 = Date.now(), D0 = day(DAY + "T00:00:00Z");
const px = (await (await get(`https://coins.llama.fi/prices/historical/${D0 + 43200}/coingecko:ethereum,coingecko:binancecoin,coingecko:tron,coingecko:solana`, { headers: UA })).json()).coins;
const ETH = px["coingecko:ethereum"].price, BNB = px["coingecko:binancecoin"].price, TRX = px["coingecko:tron"].price, SOL = px["coingecko:solana"].price;
const out = {}, usd = (x) => (x == null ? "n/a" : "$" + x.toFixed(x < 0.01 ? 5 : 3));
function report(rail, ex, nw, extra = "") {
  out[rail] = { n: ex.length + nw.length, median: q(ex, 0.5), p90: q(ex, 0.9), newMedian: q(nw, 0.5), newShare: nw.length / (ex.length + nw.length) };
  console.log(rail.padEnd(15), `n=${ex.length + nw.length}`.padEnd(9), `median ${usd(q(ex, 0.5))} p90 ${usd(q(ex, 0.9))} new wallet ${usd(q(nw, 0.5))} (${Math.round(out[rail].newShare * 100)}%) ${extra} | ${Math.round((Date.now() - t0) / 1000)}s`);
}
async function sampled(ds, secs, query, onBlock) {
  const a = await blockAt(ds, D0), b = await blockAt(ds, D0 + 86400), len = Math.max(1, Math.round((secs * (b - a)) / 86400));
  for (let i = 0; i < N; i++) { const s = a + Math.floor(((b - a) * i) / N); await stream(ds, query, s, s + len - 1, onBlock); }
}
async function evm(ds, price, l1, rails) {
  const rows = Object.fromEntries(Object.keys(rails).map((k) => [k, []]));
  await sampled(ds, 300, { type: "evm", fields: { block: { number: true }, transaction: { to: true, gasUsed: true, effectiveGasPrice: true, status: true, ...(l1 ? { l1Fee: true } : {}) } }, transactions: [{ to: Object.keys(rails), sighash: ["0xa9059cbb"] }] }, (blk) => {
    for (const t of blk.transactions || []) if (big(t.status) === 1) rows[t.to].push({ gas: big(t.gasUsed), usd: ((big(t.gasUsed) * big(t.effectiveGasPrice) + (l1 ? big(t.l1Fee) : 0)) / 1e18) * price });
  });
  for (const [k, name] of Object.entries(rails)) { const g0 = q(rows[k].map((r) => r.gas), 0.05); report(name, rows[k].filter((r) => r.gas < g0 + 15000).map((r) => r.usd), rows[k].filter((r) => r.gas >= g0 + 15000).map((r) => r.usd)); }
}
async function tron() {
  const ok = [];
  await sampled("tron-mainnet", 300, { type: "tron", fields: { block: { number: true }, transaction: { energyFee: true, energyUsage: true, energyUsageTotal: true, originEnergyUsage: true, result: true } }, triggerSmartContractTransactions: [{ contract: ["41a614f803b6fd780986a42c78ec9c7f77e6ded13c"], sighash: ["a9059cbb"] }] }, (b) => { for (const t of b.transactions || []) if (!t.result || t.result === "SUCCESS") ok.push(t); });
  const burned = ok.filter((t) => big(t.energyFee) > 0), price = q(burned.map((t) => big(t.energyFee) / Math.max(1, big(t.energyUsageTotal) - big(t.energyUsage) - big(t.originEnergyUsage))), 0.5);
  const list = (t) => ((big(t.energyUsageTotal) * price + 345000) / 1e6) * TRX;
  report("Tron USDT", ok.filter((t) => big(t.energyUsageTotal) < 100000).map(list), ok.filter((t) => big(t.energyUsageTotal) >= 100000).map(list), `staked or rented ${Math.round((1 - burned.length / ok.length) * 100)}%, ${price} sun`);
}
const TOK = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", SYS = "11111111111111111111111111111111";
const OK = new Set([TOK, ATA, SYS, "ComputeBudget111111111111111111111111111111", "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"]);
async function solana() {
  const M = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "Solana USDC", Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "Solana USDT" }, rows = { "Solana USDC": [], "Solana USDT": [] };
  let ataPresent = 0;
  await sampled("solana-mainnet", 30, { type: "solana", fields: { block: { number: true }, transaction: { transactionIndex: true, fee: true, err: true }, instruction: { transactionIndex: true, programId: true, instructionAddress: true, accounts: true, data: true } }, instructions: [{ programId: [TOK], d1: ["0x0c"], a1: Object.keys(M), isCommitted: true, transaction: true, transactionInstructions: true }] }, (blk) => {
    const by = new Map(); for (const i of blk.instructions || []) { if (!by.has(i.transactionIndex)) by.set(i.transactionIndex, []); by.get(i.transactionIndex).push(i); }
    for (const t of blk.transactions || []) {
      const all = by.get(t.transactionIndex) || [], top = all.filter((i) => i.instructionAddress.length === 1);
      if (t.err || !top.length || !top.every((i) => OK.has(i.programId))) continue;
      const rail = M[top.find((i) => i.programId === TOK && M[i.accounts?.[1]])?.accounts[1]]; if (!rail) continue;
      // The account is really new only if the ATA program called the System program inside this transaction.
      const atas = new Set(top.filter((i) => i.programId === ATA).map((i) => i.instructionAddress[0])); if (atas.size) ataPresent++;
      const made = all.filter((i) => i.programId === SYS && i.instructionAddress.length > 1 && atas.has(i.instructionAddress[0])).length;
      rows[rail].push({ usd: ((Number(t.fee) + (made ? 2039280 : 0)) / 1e9) * SOL, isNew: made > 0 });
    }
  });
  for (const r in rows) report(r, rows[r].filter((x) => !x.isNew).map((x) => x.usd), rows[r].filter((x) => x.isNew).map((x) => x.usd), `(create instruction present in ${ataPresent} txs, both coins)`);
}
const job = (n, f) => f().catch((e) => { console.log(n, "FAIL", e.message.slice(0, 200)); process.exitCode = 1; });
await Promise.all([
  job("Ethereum", () => evm("ethereum-mainnet", ETH, false, { "0xdac17f958d2ee523a2206206994597c13d831ec7": "Ethereum USDT", "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "Ethereum USDC" })),
  job("BNB", () => evm("binance-mainnet", BNB, false, { "0x55d398326f99059ff775485246999027b3197955": "BNB USDT" })),
  job("Base", () => evm("base-mainnet", ETH, true, { "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "Base USDC" })),
  job("Arbitrum", () => evm("arbitrum-one", ETH, false, { "0xaf88d065e77c8cc2239327c5edb3a432268e5831": "Arbitrum USDC" })),
  job("Tron", tron), job("Solana", solana),
]);
console.log(`RESULT ${DAY} samples ${N}: ${Object.keys(out).length} rails, ${Math.round((Date.now() - t0) / 1000)}s, requests ${stats.requests}, retries ${stats.retries}, ${(stats.bytes / 1e6).toFixed(0)} MB`);
writeFileSync(`fees-daily-${DAY}-${N}.json`, JSON.stringify(out, null, 1));
