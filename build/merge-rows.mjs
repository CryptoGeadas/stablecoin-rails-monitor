// Data commit helper: when main moved while the daily job ran, the workflow resets to the latest
// main and runs this instead of a text merge of the history. It adds the rows this run added
// (the rows of its history that are new or changed since the run started) to the history as it
// is now on main, and rebuilds the page data from it. The same for the chain rows (speed and
// outages, history/chains.jsonl) when their two files are given.
//   node build/merge-rows.mjs <rails the run started from> <rails it ended with> [<chains it started from> <chains it ended with>]
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { readFile } from "node:fs/promises";
import { parseHistory, addedRows, addedChainRows } from "./history.mjs";
import { saveRows } from "./job.mjs";
import { RAILS } from "./rails.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [basePath, oursPath, chainsBasePath, chainsOursPath] = process.argv.slice(2);
if (!basePath || !oursPath || !chainsBasePath !== !chainsOursPath) throw new Error("usage: node build/merge-rows.mjs <base.jsonl> <ours.jsonl> [<chains-base.jsonl> <chains-ours.jsonl>]");
// every file named must be there: a missing one would quietly add nothing, or everything
const rows = addedRows(parseHistory(await readFile(basePath, "utf8")), parseHistory(await readFile(oursPath, "utf8")));
const chainRows = chainsBasePath ? addedChainRows(parseHistory(await readFile(chainsBasePath, "utf8")), parseHistory(await readFile(chainsOursPath, "utf8"))) : [];
await saveRows({ rows, chainRows, rails: RAILS, historyPath: join(ROOT, "history", "rails.jsonl"), latestPath: join(ROOT, "site", "data", "latest.json") });
console.log(`Added the ${rows.length} rail rows and ${chainRows.length} chain rows of this run to the latest history: ${[...new Set([...rows.map((r) => `${r.day} ${r.rail}`), ...chainRows.map((r) => `${r.day} ${r.chain}`)])].join(", ") || "none"}`);
