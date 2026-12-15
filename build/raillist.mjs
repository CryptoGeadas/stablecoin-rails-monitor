// Rail list and supply (pure). The list follows one public rule, worked out from the supply
// history (history/supply.jsonl) and never edited by hand:
//   • a USDT or USDC rail joins with at least JOIN_USD of supply (DefiLlama);
//   • it leaves after EXIT_DAYS days in a row below that. So a rail is on the list when any of
//     its last EXIT_DAYS daily figures is at or over the line. Its history is kept.
//   A day whose supply was not read is not a day below: the list stays as it was.
//
//   railList({ rails, supplyHistory }) → the rails on the list, in page order
//     rails = every rail that has a reader (rails.mjs RAILS). waiting: true = not on the list
//     until its supply reaches the line; the others start on it and need EXIT_DAYS figures below
//     the line to leave. With no supply read yet, the list is the rails that start on it.
//     A rail over the line without a reader comes after them, largest first:
//     { id, chain, coin, noReader: reason }.
//   supplyOf(rail, supplyHistory, dataDay) →
//     { day, usd, change: { share, days } | { notMeasured } }, for the latest day read, or
//     { notMeasured: reason, last?: { day, usd } } when the data day's supply is not read. Never 0.
//   checkSupplyRow(row) → null when the row may be written, else the reason it may not
//   Row: { day, coins: { USDT: { total, chains: { [chain]: usd } }, USDC: the same } }: the supply
//     on all chains, and on each large chain. A chain with no figure that day is left out.

export const JOIN_USD = 2_000_000_000;
export const EXIT_DAYS = 30;
export const CHANGE_DAYS = 30;
export const COINS = ["USDT", "USDC"];

// why a chain has no reader, where there is more to say than "not yet"
const NO_READER = { Hyperliquid: "Hyperliquid is a trading venue, and this page cannot read transfers on it." };

const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const byDay = (a, b) => (a.day < b.day ? -1 : 1);
const figure = (row, { chain, coin }) => row?.coins[coin].chains[chain];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

export function railList({ rails, supplyHistory = [] }) {
  if (!supplyHistory.length) return rails.filter((r) => !r.waiting);
  const days = [...supplyHistory].sort(byDay);
  const figures = (rail) => days.map((d) => figure(d, rail)).filter((x) => x !== undefined);
  const over = (f) => f.slice(-EXIT_DAYS).some((x) => x >= JOIN_USD);
  const listed = rails.filter((r) => { const f = figures(r); return over(f) || (!r.waiting && f.length < EXIT_DAYS); });
  const others = [];
  for (const coin of COINS) {
    for (const chain of new Set(days.flatMap((d) => Object.keys(d.coins[coin].chains)))) {
      if (rails.some((r) => r.chain === chain && r.coin === coin)) continue;
      const f = figures({ chain, coin });
      if (!over(f)) continue;
      const onChain = rails.find((r) => r.chain === chain); // the chain is read, this coin is not
      const why = NO_READER[chain] ?? (onChain ? `This page has no reader for ${coin} on ${chain} yet.` : `This page has no reader for ${chain} yet.`);
      others.push({ usd: f.at(-1), rail: { id: `${coin.toLowerCase()}-${slug(chain)}`, chain, coin, noReader: why, ...(onChain?.outages ? { outages: true } : {}) } });
    }
  }
  return [...listed, ...others.sort((a, b) => b.usd - a.usd).map((x) => x.rail)];
}

// A rail on the list with no figure on the last day read (a chain that DefiLlama renamed or lost):
// no figure is not a figure below the line, so it stays until someone looks. → a reason, or null
export function missingSupply({ rails, supplyHistory }) {
  const row = latestRow(supplyHistory);
  const gone = row ? railList({ rails, supplyHistory }).filter((r) => figure(row, r) === undefined) : [];
  return gone.length ? `DefiLlama has no supply for ${gone.map((r) => `${r.coin} on ${r.chain}`).join(", ")} on ${row.day}; it stays on the list until it has a figure again` : null;
}

// May a newer read of a day take the place of the one on file? Not when it has lost a rail over
// the line: that is a missing figure, not a correction.
export const mayReplace = (old, row) => !old || COINS.every((c) => Object.entries(old.coins[c].chains).every(([chain, usd]) => usd < JOIN_USD || row.coins[c].chains[chain] !== undefined));

const latestRow = (supplyHistory) => supplyHistory.reduce((m, r) => (!m || r.day > m.day ? r : m), null);

export function supplyOf(rail, supplyHistory, dataDay) {
  const row = latestRow(supplyHistory);
  if (!row) return { notMeasured: "Supply has not been read yet." };
  const usd = figure(row, rail);
  if (dataDay && row.day < dataDay) {
    return { notMeasured: "The supply for the last day could not be read.", ...(usd !== undefined ? { last: { day: row.day, usd } } : {}) };
  }
  if (usd === undefined) return { notMeasured: "DefiLlama has no figure for this rail on the last day." };
  const from = shift(row.day, -CHANGE_DAYS), then = figure(supplyHistory.find((r) => r.day === from), rail);
  return { day: row.day, usd, change: then === undefined ? { notMeasured: `No supply figure for ${from}.` } : { share: (usd - then) / then, days: CHANGE_DAYS } };
}

// The share of all USDT and USDC that the measured rails hold (rails = the page's rails, each
// with its cost and supply). → { day, rails, usd, total, share } or { notMeasured: reason }
export function holdOf(rails, supplyHistory) {
  const measured = rails.filter((r) => !r.cost.notMeasured);
  if (!measured.length) return { notMeasured: "No rail is measured yet." };
  const gone = measured.find((r) => r.supply.notMeasured);
  if (gone) return { notMeasured: gone.supply.notMeasured };
  const row = latestRow(supplyHistory);
  const usd = measured.reduce((s, r) => s + r.supply.usd, 0), total = COINS.reduce((s, c) => s + row.coins[c].total, 0);
  return { day: row.day, rails: measured.length, usd, total, share: usd / total };
}

export function checkSupplyRow(r) {
  const t = Date.parse(`${r?.day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r?.day ?? "") || !Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== r.day) return `bad day: ${r?.day}`;
  for (const coin of COINS) {
    const c = r.coins?.[coin];
    if (!(Number.isFinite(c?.total) && c.total > 0)) return `impossible value: ${coin} supply on all chains ${c?.total}`;
    if (!c.chains || typeof c.chains !== "object" || Array.isArray(c.chains)) return `no ${coin} supply per chain`;
    let sum = 0;
    for (const [chain, usd] of Object.entries(c.chains)) {
      if (!(Number.isFinite(usd) && usd > 0)) return `impossible value: ${coin} supply on ${chain} ${usd}`;
      sum += usd;
    }
    if (sum > c.total * 1.01) return `impossible value: ${coin} supply on the chains (${sum}) is more than on all chains (${c.total})`;
  }
  return null;
}
