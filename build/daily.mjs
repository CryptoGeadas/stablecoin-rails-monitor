// Daily job: read the previous full UTC day (or the day given), add it to the history and
// write the page's data file. Only the chains with a rail still missing for the day are read,
// so the second slot (11:17 UTC) and runs started by hand fill in what an earlier run missed.
//   node build/daily.mjs [YYYY-MM-DD]
// Environment (all optional):
//   READ_MINUTES  the reading deadline, in minutes from the start (default 40). A chain still
//                 reading then stops with an out-of-time error; the chains already read are kept.
//   STATUS_PATH   where to write this run's report for the alert step (alert.mjs), also when
//                 the run stops with an error
//   FAIL_CHAIN    a chain name to fail on purpose, to test the alert issue. Nothing is written
//                 for that chain (its status page and CCTP reads fail too); the others run as usual.
//   ACCEPT_JUMP   rail ids, separated by commas, whose very large jump the owner has checked and
//                 accepts (a real change in fees). Every other check still applies.
// A failed chain or a refused row keeps that rail's earlier days; the job still writes
// everything else, then exits 1 so the failure shows in GitHub Actions.
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { writeFile } from "node:fs/promises";
import { createPortal } from "./portal.mjs";
import { makePriceOf } from "./prices.mjs";
import { runDaily, previousDay } from "./job.mjs";
import { READERS, RAILS, CCTP_READERS } from "./rails.mjs";
import { createCctpNet } from "./readers/cctp.mjs";
import { makeSupplyReader } from "./readers/supply.mjs";
import { STATUS_PAGES } from "./incidents.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { READ_MINUTES = "40", STATUS_PATH, FAIL_CHAIN, ACCEPT_JUMP = "" } = process.env;
const day = process.argv[2] || previousDay(Date.now());
const t0 = Date.now();
const report = async (status) => { if (STATUS_PATH) await writeFile(STATUS_PATH, JSON.stringify({ day, ...status, seconds: Math.round((Date.now() - t0) / 1000) }) + "\n"); };

async function main() {
  const minutes = Number(READ_MINUTES);
  if (!(minutes > 0)) throw new Error(`READ_MINUTES must be a number above 0, not "${READ_MINUTES}"`);
  if (FAIL_CHAIN && !READERS.some((r) => r.chain === FAIL_CHAIN)) throw new Error(`FAIL_CHAIN: no chain named "${FAIL_CHAIN}"`);
  const acceptJump = ACCEPT_JUMP.split(",").map((x) => x.trim()).filter(Boolean);
  const unknown = acceptJump.filter((id) => !RAILS.some((r) => r.id === id));
  if (unknown.length) throw new Error(`ACCEPT_JUMP: no rail named ${unknown.join(", ")}`);
  const forced = async () => { throw new Error("failure forced by hand to test the alert issue (FAIL_CHAIN)"); };
  const failFeed = STATUS_PAGES[FAIL_CHAIN]?.feed;
  const fetchImpl = (url, opts) => (failFeed && url === failFeed ? forced() : fetch(url, opts));
  const readers = READERS.map((r) => (r.chain === FAIL_CHAIN ? { ...r, only: undefined, readDay: forced, ...(r.readSpeed ? { readSpeed: forced } : {}) } : r));
  const cctp = CCTP_READERS.map((r) => (r.source === FAIL_CHAIN ? { ...r, readCctpDay: forced } : r));
  const deadline = t0 + minutes * 60_000;
  const net = createCctpNet({ deadline });
  console.log(`Day ${day} · chains ${readers.map((r) => r.chain).join(", ")} · reading deadline ${minutes} min${FAIL_CHAIN ? ` · forced failure: ${FAIL_CHAIN}` : ""}${acceptJump.length ? ` · jump accepted: ${acceptJump.join(", ")}` : ""}`);

  const r = await runDaily({
    day, readers, rails: RAILS, portal: createPortal({ deadline }), priceOf: makePriceOf(),
    cctp, net, capacity: net.capacity, supply: makeSupplyReader(),
    historyPath: join(ROOT, "history", "rails.jsonl"), latestPath: join(ROOT, "site", "data", "latest.json"), acceptJump,
    statusPages: STATUS_PAGES, fetchImpl, deadline,
  });
  const took = Math.round((Date.now() - t0) / 1000);
  await report({ nothingToDo: r.nothingToDo, read: r.read, failed: r.failed, refused: r.refused, gaps: r.gaps });
  if (r.nothingToDo) console.log(`Nothing to do for ${day} (${took} s)`);
  else console.log(`Read ${[...r.read, ...r.incidentsRead.map((c) => `${c} incidents`), ...r.cctpRead.map((c) => `${c} CCTP`), ...(r.supplyRows.length ? [`supply (${r.supplyRows.length} days)`] : []), ...(r.capacityRows.length ? ["Circle's fast capacity"] : [])].join(", ")}: wrote ${r.rows.length} rail rows, ${r.chainRows.length} chain rows and ${r.cctpRows.length} CCTP rows for ${day} and the page data (data day ${r.data.dataDay}) in ${took} s`);
  for (const g of r.gaps) console.error(`::warning::${g.day}: still no data for ${g.rails.join(", ")}`);
  if (r.failed.length || r.refused.length) {
    console.error(`::error::${day}: ${[...r.failed.map((f) => `${f.chain}${f.part ? ` ${f.part}` : ""} not read (${f.reason})`), ...r.refused.map((x) => `${x.rail} not written (${x.reason})`)].join("; ")}`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (e) {
  // any stop before the end still leaves its reason for the alert issue
  console.error(`::error::${e.message}`);
  await report({ error: e.message }).catch((w) => console.error(`the report could not be written: ${w.message}`));
  process.exitCode = 1;
}
