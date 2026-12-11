// Data commit helper: when main moved while the daily job ran, the workflow resets to the latest
// main and runs this instead of a text merge of the history. It adds the rows this run added
// (the rows of its history that are new or changed since the run started) to the history as it
// is now on main, and rebuilds the page data from it.
//   node build/merge-rows.mjs <history the run started from> <history the run ended with>
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { readFile } from "node:fs/promises";
import { parseHistory, addedRows } from "./history.mjs";
import { saveRows } from "./job.mjs";
import { RAILS } from "./rails.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [basePath, oursPath] = process.argv.slice(2);
if (!basePath || !oursPath) throw new Error("usage: node build/merge-rows.mjs <base.jsonl> <ours.jsonl>");
// both files must be there: a missing one would quietly add nothing, or everything
const rows = addedRows(parseHistory(await readFile(basePath, "utf8")), parseHistory(await readFile(oursPath, "utf8")));
await saveRows({ rows, rails: RAILS, historyPath: join(ROOT, "history", "rails.jsonl"), latestPath: join(ROOT, "site", "data", "latest.json") });
console.log(`Added the ${rows.length} rows of this run to the latest history: ${[...new Set(rows.map((r) => `${r.day} ${r.rail}`))].join(", ") || "none"}`);
