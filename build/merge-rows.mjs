// Data commit helper: when main moved while the daily job ran, the workflow resets to the latest
// main and runs this instead of a text merge of the history. It adds the rows this run added
// (the rows of its history that are new or changed since the run started) to the history as it
// is now on main, and rebuilds the page data from it. The same for the chain rows (speed and
// outages, history/chains.jsonl) when their two files are given, and for the incidents file
// (history/incidents.json) when the run's copy is given: each chain keeps its later read. And
// the same for the CCTP rows (history/cctp.jsonl), the supply rows (history/supply.jsonl) and the
// fast capacity rows (history/capacity.jsonl) when their two files are given.
//   node build/merge-rows.mjs <rails the run started from> <rails it ended with> [<chains it started from> <chains it ended with> [<incidents it ended with> [<cctp it started from> <cctp it ended with> [<supply it started from> <supply it ended with> [<capacity it started from> <capacity it ended with>]]]]]
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { readFile } from "node:fs/promises";
import { parseHistory, addedRows, addedChainRows, addedCctpRows, addedSupplyRows, addedCapacityRows } from "./history.mjs";
import { saveRows, incidentsPathOf } from "./job.mjs";
import { readIncidentsFile, mergeIncidents } from "./incidents.mjs";
import { RAILS } from "./rails.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [basePath, oursPath, chainsBasePath, chainsOursPath, incidentsOursPath, cctpBasePath, cctpOursPath, supplyBasePath, supplyOursPath, capacityBasePath, capacityOursPath] = process.argv.slice(2);
if (!basePath || !oursPath || !chainsBasePath !== !chainsOursPath || (incidentsOursPath && !chainsOursPath) || !cctpBasePath !== !cctpOursPath || (cctpBasePath && !incidentsOursPath) || !supplyBasePath !== !supplyOursPath || (supplyBasePath && !cctpOursPath) || !capacityBasePath !== !capacityOursPath || (capacityBasePath && !supplyOursPath)) throw new Error("usage: node build/merge-rows.mjs <base.jsonl> <ours.jsonl> [<chains-base.jsonl> <chains-ours.jsonl> [<incidents-ours.json> [<cctp-base.jsonl> <cctp-ours.jsonl> [<supply-base.jsonl> <supply-ours.jsonl> [<capacity-base.jsonl> <capacity-ours.jsonl>]]]]]");
// every file named must be there: a missing one would quietly add nothing, or everything
const rows = addedRows(parseHistory(await readFile(basePath, "utf8")), parseHistory(await readFile(oursPath, "utf8")));
const chainRows = chainsBasePath ? addedChainRows(parseHistory(await readFile(chainsBasePath, "utf8")), parseHistory(await readFile(chainsOursPath, "utf8"))) : [];
const cctpRows = cctpBasePath ? addedCctpRows(parseHistory(await readFile(cctpBasePath, "utf8")), parseHistory(await readFile(cctpOursPath, "utf8"))) : [];
const supplyRows = supplyBasePath ? addedSupplyRows(parseHistory(await readFile(supplyBasePath, "utf8")), parseHistory(await readFile(supplyOursPath, "utf8"))) : [];
const capacityRows = capacityBasePath ? addedCapacityRows(parseHistory(await readFile(capacityBasePath, "utf8")), parseHistory(await readFile(capacityOursPath, "utf8"))) : [];
const historyPath = join(ROOT, "history", "rails.jsonl");
// the run's incidents file must be there when named (an empty file = the run had none yet)
const incidents = incidentsOursPath ? mergeIncidents(await readIncidentsFile(incidentsPathOf(historyPath)), (await readFile(incidentsOursPath, "utf8")).trim() ? await readIncidentsFile(incidentsOursPath) : {}) : undefined;
await saveRows({ rows, chainRows, cctpRows, supplyRows, capacityRows, rails: RAILS, historyPath, latestPath: join(ROOT, "site", "data", "latest.json"), ...(incidents ? { incidents, writeIncidents: true } : {}) });
console.log(`Added the ${rows.length} rail rows, ${chainRows.length} chain rows, ${cctpRows.length} CCTP rows, ${supplyRows.length} supply days and ${capacityRows.length} fast capacity days of this run to the latest history: ${[...new Set([...rows.map((r) => `${r.day} ${r.rail}`), ...chainRows.map((r) => `${r.day} ${r.chain}`), ...cctpRows.map((r) => `${r.day} ${r.source} CCTP`), ...supplyRows.map((r) => `${r.day} supply`), ...capacityRows.map((r) => `${r.day} fast capacity`)])].join(", ") || "none"}`);
