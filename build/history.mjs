// History store: one row per rail per day, kept in the repo as JSON lines (history/rails.jsonl).
// All history is kept. Writing the same day twice gives the same file.
//
//   parseHistory(text) → rows;  serializeHistory(rows) → text
//   mergeDay(rows, dayRows) → rows with dayRows in place of any row of the same day and rail,
//     sorted by day, then rail
//   readHistory(path) / writeHistory(path, rows): the same, on a file (a missing file is empty)
//
// Chain rows (history/chains.jsonl): one row per chain per day, for speed and outages, read
// only on chains whose every block header is read (outages.mjs). The same functions with
// "Chain" in the name. A day that was not read completely has no row: it is "not read".
//   { day, chain, blocks, blockSeconds, outages: [{ start, seconds, inDay }] }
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

// ── chain rows ──────────────────────────────────────────────────────────────────────────
const CHAIN_KEYS = ["day", "chain", "blocks", "blockSeconds", "outages"];
const chainKey = (r) => `${r.day} ${r.chain}`;
export function serializeChainHistory(rows) {
  return rows.map((r) => JSON.stringify(Object.fromEntries(CHAIN_KEYS.map((k) => [k, k === "outages" ? (Array.isArray(r.outages) ? r.outages.map(({ start, seconds, inDay }) => ({ start, seconds, inDay })) : null) : r[k] ?? null])))).join("\n") + (rows.length ? "\n" : "");
}
export function mergeChainDay(rows, dayRows) {
  const map = new Map(rows.map((r) => [chainKey(r), r]));
  for (const r of dayRows) map.set(chainKey(r), r);
  return [...map.values()].sort((a, b) => (chainKey(a) < chainKey(b) ? -1 : chainKey(a) > chainKey(b) ? 1 : 0));
}
export const readChainHistory = readHistory; // JSON lines; a missing file is empty
export async function writeChainHistory(path, rows) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, serializeChainHistory(rows));
  await rename(`${path}.tmp`, path);
}
export function addedChainRows(base, ours) {
  const seen = new Set(serializeChainHistory(base).split("\n"));
  return ours.filter((r) => !seen.has(serializeChainHistory([r]).trim()));
}

// ── CCTP rows (history/cctp.jsonl) ──────────────────────────────────────────────────────
// One row per source chain per day (readers/cctp.mjs). Times and fees are kept per day, sorted,
// so the page can pool the last 7 days: totals only, no address and no transaction hash.
//   { day, source, windows, seconds, burns: { routes, other }, chosen, notTimed: { notArrived, notReadable },
//     routes: { [to]: { fast: { sent, times, fees }, standard: { sent, times, fees }, details, delays: { [reason]: count } } } }
// The first rows have no details and delays: the delay reasons were not kept yet.
const CCTP_KEYS = ["day", "source", "windows", "seconds", "burns", "chosen", "notTimed", "routes"];
const cctpKey = (r) => `${r.day} ${r.source}`;
const cctpDelays = (r) => (r.details === undefined ? {} : { details: r.details, delays: Object.fromEntries(Object.entries(r.delays ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))) });
const cctpLine = (l) => ({ sent: l?.sent ?? null, times: l?.times ?? null, fees: l?.fees ?? null });
export function serializeCctpHistory(rows) {
  return rows.map((r) => JSON.stringify(Object.fromEntries(CCTP_KEYS.map((k) => [k,
    k === "burns" ? { routes: r.burns?.routes ?? null, other: r.burns?.other ?? null }
      : k === "notTimed" ? { notArrived: r.notTimed?.notArrived ?? null, notReadable: r.notTimed?.notReadable ?? null }
        : k === "routes" ? Object.fromEntries(Object.keys(r.routes ?? {}).sort().map((to) => [to, { fast: cctpLine(r.routes[to].fast), standard: cctpLine(r.routes[to].standard), ...cctpDelays(r.routes[to]) }]))
          : r[k] ?? null])))).join("\n") + (rows.length ? "\n" : "");
}
export function mergeCctpDay(rows, dayRows) {
  const map = new Map(rows.map((r) => [cctpKey(r), r]));
  for (const r of dayRows) map.set(cctpKey(r), r);
  return [...map.values()].sort((a, b) => (cctpKey(a) < cctpKey(b) ? -1 : cctpKey(a) > cctpKey(b) ? 1 : 0));
}
export const readCctpHistory = readHistory; // JSON lines; a missing file is empty
export async function writeCctpHistory(path, rows) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, serializeCctpHistory(rows));
  await rename(`${path}.tmp`, path);
}
export function addedCctpRows(base, ours) {
  const seen = new Set(serializeCctpHistory(base).split("\n"));
  return ours.filter((r) => !seen.has(serializeCctpHistory([r]).trim()));
}

// ── supply rows (history/supply.jsonl) ──────────────────────────────────────────────────
// One row per day with the supply of both coins, per chain and in all (raillist.mjs).
export function serializeSupplyHistory(rows) {
  const coin = (c) => ({ total: c?.total ?? null, chains: Object.fromEntries(Object.keys(c?.chains ?? {}).sort().map((k) => [k, c.chains[k]])) });
  return rows.map((r) => JSON.stringify({ day: r.day, coins: { USDT: coin(r.coins?.USDT), USDC: coin(r.coins?.USDC) } })).join("\n") + (rows.length ? "\n" : "");
}
export function mergeSupplyDays(rows, dayRows) {
  const map = new Map(rows.map((r) => [r.day, r]));
  for (const r of dayRows) map.set(r.day, r);
  return [...map.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}
export const readSupplyHistory = readHistory; // JSON lines; a missing file is empty
export async function writeSupplyHistory(path, rows) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, serializeSupplyHistory(rows));
  await rename(`${path}.tmp`, path);
}
export function addedSupplyRows(base, ours) {
  const seen = new Set(serializeSupplyHistory(base).split("\n"));
  return ours.filter((r) => !seen.has(serializeSupplyHistory([r]).trim()));
}

// ── fast capacity rows (history/capacity.jsonl) ─────────────────────────────────────────
// One row per UTC day: { day, usdc, at } = how much USDC Circle could still send as fast CCTP
// transfers when it was read (at, on that day). A day that could not be read has no row.
export function serializeCapacityHistory(rows) {
  return rows.map(({ day, usdc, at }) => JSON.stringify({ day, usdc, at })).join("\n") + (rows.length ? "\n" : "");
}
export const mergeCapacityDays = mergeSupplyDays; // one row per day, sorted by day
export const readCapacityHistory = readHistory; // JSON lines; a missing file is empty
export async function writeCapacityHistory(path, rows) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, serializeCapacityHistory(rows));
  await rename(`${path}.tmp`, path);
}
export function addedCapacityRows(base, ours) {
  const seen = new Set(serializeCapacityHistory(base).split("\n"));
  return ours.filter((r) => !seen.has(serializeCapacityHistory([r]).trim()));
}
