// Data commit guard: checks the history and the page data on file before they are committed.
// A job stopped part-way must never commit a broken file.
//   node build/check-data.mjs → exits 1 with the reason when a file does not pass
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { readFile } from "node:fs/promises";
import { readHistory, readChainHistory, readCctpHistory } from "./history.mjs";
import { buildPageData } from "./publish.mjs";
import { RAILS } from "./rails.mjs";
import { readIncidentsFile } from "./incidents.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const history = await readHistory(join(ROOT, "history", "rails.jsonl")); // a cut-off line throws
const chainHistory = await readChainHistory(join(ROOT, "history", "chains.jsonl"));
const incidents = await readIncidentsFile(join(ROOT, "history", "incidents.json")); // a broken file throws
const cctpHistory = await readCctpHistory(join(ROOT, "history", "cctp.jsonl"));
buildPageData({ rails: RAILS, history, chainHistory, incidents, cctpHistory, now: Date.now() }); // every row is checked
const latest = JSON.parse(await readFile(join(ROOT, "site", "data", "latest.json"), "utf8")); // a cut-off file throws
if (!Array.isArray(latest.rails) || latest.rails.length !== RAILS.length) throw new Error(`site/data/latest.json has ${latest.rails?.length} rails, not ${RAILS.length}`);
console.log(`Data checked: ${history.length} history rows, ${chainHistory.length} chain rows, ${cctpHistory.length} CCTP rows, ${latest.rails.length} rails on the page`);
