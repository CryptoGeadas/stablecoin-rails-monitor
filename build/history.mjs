// History store: one row per rail per day, kept in the repo as JSON lines (history/rails.jsonl).
// All history is kept. Writing the same day twice gives the same file.
//
//   parseHistory(text) → rows;  serializeHistory(rows) → text
//   mergeDay(rows, dayRows) → rows with dayRows in place of any row of the same day and rail,
//     sorted by day, then rail
//   readHistory(path) / writeHistory(path, rows): the same, on a file (a missing file is empty)
//
// Row: { day: "YYYY-MM-DD", rail, median, high, transfers, newWallet, newTransfers }
//   median/high null: too few transfers. newWallet/newTransfers null: the chain does not measure
//   new wallets (newTransfers null) or had too few transfers to new wallets (newTransfers a count).
//   stakedShare (burn-price rails, Tron): share of transfers that used staked or rented energy;
//   null elsewhere, or with too few transfers.

import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";

const KEYS = ["day", "rail", "median", "high", "transfers", "newWallet", "newTransfers", "stakedShare"];
const key = (r) => `${r.day} ${r.rail}`;

export function parseHistory(text) {
  return text.split("\n").map((l, i) => [l.trim(), i + 1]).filter(([l]) => l).map(([l, n]) => {
    try { return JSON.parse(l); } catch { throw new Error(`history: line ${n} is not valid JSON`); }
  });
}

export function serializeHistory(rows) {
  return rows.map((r) => JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, r[k] ?? null])))).join("\n") + (rows.length ? "\n" : "");
}

export function mergeDay(rows, dayRows) {
  const map = new Map(rows.map((r) => [key(r), r]));
  for (const r of dayRows) map.set(key(r), r);
  return [...map.values()].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

export async function readHistory(path) {
  try { return parseHistory(await readFile(path, "utf8")); }
  catch (e) { if (e.code === "ENOENT") return []; throw e; }
}

export async function writeHistory(path, rows) {
  await mkdir(dirname(path), { recursive: true });
  // a new file put in place in one step: a job stopped part-way never leaves a cut-off history
  await writeFile(`${path}.tmp`, serializeHistory(rows));
  await rename(`${path}.tmp`, path);
}

// The rows of `ours` that are not in `base` as they are (new, or changed): what a run added to
// the history it started from. The data commit adds these again to a main branch that moved.
export function addedRows(base, ours) {
  const seen = new Set(serializeHistory(base).split("\n"));
  return ours.filter((r) => !seen.has(serializeHistory([r]).trim()));
}
