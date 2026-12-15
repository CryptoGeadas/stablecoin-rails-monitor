// Data commit guard: checks the history and the page data on file before they are committed.
// A job stopped part-way must never commit a broken file.
//   node build/check-data.mjs → exits 1 with the reason when a file does not pass
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { readFile } from "node:fs/promises";
import { readHistory, readChainHistory, readCctpHistory, readSupplyHistory, readCapacityHistory } from "./history.mjs";
import { buildPageData } from "./publish.mjs";
import { RAILS } from "./rails.mjs";
import { readIncidentsFile } from "./incidents.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const history = await readHistory(join(ROOT, "history", "rails.jsonl")); // a cut-off line throws
const chainHistory = await readChainHistory(join(ROOT, "history", "chains.jsonl"));
const incidents = await readIncidentsFile(join(ROOT, "history", "incidents.json")); // a broken file throws
const cctpHistory = await readCctpHistory(join(ROOT, "history", "cctp.jsonl"));
const supplyHistory = await readSupplyHistory(join(ROOT, "history", "supply.jsonl"));
const capacityHistory = await readCapacityHistory(join(ROOT, "history", "capacity.jsonl"));
const built = buildPageData({ rails: RAILS, history, chainHistory, incidents, cctpHistory, supplyHistory, capacityHistory, now: Date.now() }); // every row is checked
const ids = (d) => d.rails.map((r) => r.id).join(", "); // the rails on the list, by the supply on file
const latest = JSON.parse(await readFile(join(ROOT, "site", "data", "latest.json"), "utf8")); // a cut-off file throws
if (!Array.isArray(latest.rails) || ids(latest) !== ids(built)) throw new Error(`site/data/latest.json has the rails ${Array.isArray(latest.rails) ? ids(latest) : "(none)"}, not ${ids(built)}`);
console.log(`Data checked: ${history.length} history rows, ${chainHistory.length} chain rows, ${cctpHistory.length} CCTP rows, ${supplyHistory.length} supply days, ${capacityHistory.length} fast capacity days, ${latest.rails.length} rails on the page`);
