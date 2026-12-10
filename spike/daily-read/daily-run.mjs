// Temporary timing spike for issue #3: the full daily read (fees, outages, CCTP), all parts in parallel,
// sharing one Portal limit (one request every 530 ms = at most 19 requests in any 10 s window).
// Usage: node daily-run.mjs <YYYY-MM-DD>. Prints totals only and writes totals.json. Part logs stay on the runner.
import http from "node:http"; import { spawn } from "node:child_process"; import { mkdirSync, openSync, readFileSync, writeFileSync, existsSync } from "node:fs";
const DAY = process.argv[2], NEXT = new Date(Date.parse(DAY) + 86400000).toISOString().slice(0, 10), OUT = `daily-${DAY}/`, t0 = Date.now();
const GAP_MS = 530;
mkdirSync(OUT, { recursive: true });
let slot = 0; const grants = [];
const srv = http.createServer((q, r) => { const at = Math.max(Date.now(), slot); slot = at + GAP_MS; grants.push(at); setTimeout(() => r.end("ok"), at - Date.now()); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const env = { ...process.env, SLOT_PORT: String(srv.address().port), DAY, OUT, FROM: DAY + "T00:00:00Z", TO: NEXT + "T00:00:00Z" };
const mins = (t = Date.now()) => +((t - t0) / 60000).toFixed(2);
// Hide anything that looks like an address or a transaction hash before printing.
const clean = (s) => s.replace(/0x[0-9a-fA-F]{20,}/g, "<hex>").replace(/\b[1-9A-HJ-NP-Za-km-z]{32,}\b/g, "<id>");
const parts = [];
const job = (name, args) => new Promise((res) => {
  const log = `${OUT}${name}.log`, statsFile = `${OUT}${name}.stats.json`, fd = openSync(log, "w"), start = Date.now();
  spawn(process.execPath, args, { env: { ...env, STATS_FILE: statsFile }, stdio: ["ignore", fd, fd] }).on("exit", (code) => {
    const text = readFileSync(log, "utf8"), st = existsSync(statsFile) ? JSON.parse(readFileSync(statsFile, "utf8")) : {};
    const failed = code !== 0 || / FAIL /.test(text);
    parts.push({ part: name, exit: code, failed, minutes: mins(Date.now()) - mins(start), portalRequests: st.portalRequests ?? null, portalRetries: st.portalRetries ?? null, otherRequests: st.requests != null ? st.requests - st.portalRequests : null, otherRetries: st.retries != null ? st.retries - st.portalRetries : null });
    console.log(name.padEnd(26), failed ? "FAILED" : "ok    ", "done at", mins().toFixed(1), "min");
    if (failed) console.log(clean(text.split("\n").slice(-6).join("\n")));
    res();
  });
});
await Promise.all([
  job("fees", ["fees-daily.mjs", DAY, "24"]),
  ...["ethereum-mainnet", "tron-mainnet", "arbitrum-one", "binance-mainnet"].map((d) => job("outages-" + d, ["outages.mjs", d])),
  job("outages-base", ["outages-sampled.mjs", "base", DAY, NEXT]), job("outages-solana", ["outages-sampled.mjs", "solana", DAY, NEXT]),
  job("cctp-ethereum", ["cctp-day.mjs", "0"]), job("cctp-arbitrum", ["cctp-day.mjs", "3"]),
  job("cctp-solana", ["cctp-day.mjs", "5", "24", "180"]), job("cctp-base", ["cctp-day.mjs", "6", "24", "300"]),
]);
srv.close();
// Busiest 10 s window of Portal requests, measured at the shared slot.
let peak = 0; for (let i = 0, j = 0; i < grants.length; i++) { while (grants[i] - grants[j] >= 10000) j++; peak = Math.max(peak, i - j + 1); }
const totalMin = mins(), sum = (k) => parts.reduce((s, p) => s + (p[k] || 0), 0);
const feesFile = `fees-daily-${DAY}-24.json`, fees = existsSync(feesFile) ? JSON.parse(readFileSync(feesFile, "utf8")) : {};
const totals = {
  day: DAY, startedAt: new Date(t0).toISOString(), totalMinutes: totalMin, failedParts: parts.filter((p) => p.failed).length,
  portal: { requests: grants.length, retries: sum("portalRetries"), slotGapMs: GAP_MS, peakRequestsIn10s: peak, averagePer10s: +((grants.length / (totalMin * 60)) * 10).toFixed(2) },
  otherRequests: sum("otherRequests"), otherRetries: sum("otherRetries"),
  parts: parts.map((p) => ({ ...p, minutes: +p.minutes.toFixed(2) })),
  feeMedians: Object.fromEntries(Object.entries(fees).map(([k, v]) => [k, { n: v.n, median: v.median, p90: v.p90 }])),
};
writeFileSync("totals.json", JSON.stringify(totals, null, 1));
console.log(`\nDAILY READ ${DAY}: ${totalMin.toFixed(1)} min, ${totals.failedParts} failed parts`);
console.log(`Portal: ${grants.length} requests (${totals.portal.retries} retries), slot gap ${GAP_MS} ms, busiest 10 s = ${peak} requests, average ${totals.portal.averagePer10s} per 10 s`);
console.log(`Other hosts (RPC, prices, Iris): ${totals.otherRequests} requests, ${totals.otherRetries} retries`);
console.log("\npart                       minutes  portal req  portal retries  other req  other retries");
for (const p of totals.parts) console.log(p.part.padEnd(26), String(p.minutes).padStart(7), String(p.portalRequests).padStart(11), String(p.portalRetries).padStart(15), String(p.otherRequests).padStart(10), String(p.otherRetries).padStart(14));
console.log("\nfee medians (USD):"); for (const [k, v] of Object.entries(totals.feeMedians)) console.log(k.padEnd(15), v.median);
process.exit(totals.failedParts ? 1 : 0);
