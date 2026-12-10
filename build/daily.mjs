// Daily job: read the previous full UTC day (or the day given), add it to the history and
// write the page's data file.
//   node build/daily.mjs [YYYY-MM-DD]
// A failed chain keeps its earlier days; the job still writes everything else, then exits 1
// so the failure shows in GitHub Actions.
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { createPortal } from "./portal.mjs";
import { makePriceOf } from "./prices.mjs";
import { runDaily, previousDay } from "./job.mjs";
import { READERS, RAILS } from "./rails.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const day = process.argv[2] || previousDay(Date.now());
const t0 = Date.now();
console.log(`Reading ${day} on ${READERS.map((r) => r.chain).join(", ")}`);

const { rows, failed, data } = await runDaily({
  day, readers: READERS, rails: RAILS, portal: createPortal(), priceOf: makePriceOf(),
  historyPath: join(ROOT, "history", "rails.jsonl"), latestPath: join(ROOT, "site", "data", "latest.json"),
});
console.log(`Wrote ${rows.length} rows for ${day} and the page data (data day ${data.dataDay}) in ${Math.round((Date.now() - t0) / 1000)} s`);
if (failed.length) {
  console.error(`::error::${failed.length} chain(s) failed for ${day}: ${failed.map((f) => `${f.chain} (${f.reason})`).join("; ")}`);
  process.exitCode = 1;
}
