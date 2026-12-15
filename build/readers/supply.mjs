// Supply reader: USDT and USDC per chain and day, from DefiLlama's free stablecoins API (no key).
//   makeSupplyReader({ fetchImpl?, sleep?, tries?, timeoutMs? }).readSupply({ day }) → rows
//     (raillist.mjs) for `day` and the CHANGE_DAYS days before it, oldest first
// One answer per coin holds every day, so a day that an earlier run missed comes with it. An
// older day that the answer does not have gives no row. The read fails as a whole when a coin
// cannot be read or has no figure for `day`: never a 0, never half a row.
// Only chains with KEEP_USD or more on one of the days are kept, so the file stays small.

import { CHANGE_DAYS, COINS } from "../raillist.mjs";

const IDS = { USDT: 1, USDC: 2 }; // DefiLlama's ids
export const KEEP_USD = 100_000_000;
// DefiLlama's chain names that differ from the page's
const NAMES = { BSC: "BNB Chain", "Hyperliquid L1": "Hyperliquid" };

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dayOf = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);

export function makeSupplyReader({ fetchImpl = fetch, sleep = realSleep, tries = 3, timeoutMs = 45_000 } = {}) {
  async function load(coin) {
    let last;
    for (let i = 0; i < tries; i++) {
      if (i) await sleep(3000 * i);
      try {
        const res = await fetchImpl(`https://stablecoins.llama.fi/stablecoin/${IDS[coin]}`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const a = await res.json();
        if (a?.symbol !== coin || !Array.isArray(a.tokens) || !a.chainBalances) throw new Error("the answer is not this coin's supply");
        return a;
      } catch (e) { last = e.message; }
    }
    throw new Error(`no ${coin} supply from DefiLlama: ${last}`);
  }
  // [{ date, circulating: { peggedUSD } }] → Map(day → whole dollars), for the days wanted
  function daily(tokens, want) {
    const out = new Map();
    for (const t of tokens ?? []) {
      const day = Number.isFinite(Number(t.date)) ? dayOf(Number(t.date)) : null, usd = Math.round(t.circulating?.peggedUSD);
      if (want.has(day) && usd > 0) out.set(day, usd); // 0 or no figure: not given, never a supply of 0
    }
    return out;
  }
  return {
    async readSupply({ day }) {
      const end = Date.parse(`${day}T00:00:00Z`) / 1000;
      const days = Array.from({ length: CHANGE_DAYS + 1 }, (_, i) => dayOf(end - (CHANGE_DAYS - i) * 86_400)), want = new Set(days);
      const coins = Object.fromEntries(await Promise.all(COINS.map(async (coin) => {
        const a = await load(coin);
        const total = daily(a.tokens, want);
        if (!total.has(day)) throw new Error(`no ${coin} supply from DefiLlama for ${day}`);
        const chains = Object.entries(a.chainBalances).map(([name, c]) => [NAMES[name] ?? name, daily(c?.tokens, want)])
          .filter(([, m]) => Math.max(0, ...m.values()) >= KEEP_USD);
        return [coin, { total, chains }];
      })));
      return days.filter((d) => COINS.every((c) => coins[c].total.has(d))).map((d) => ({
        day: d,
        coins: Object.fromEntries(COINS.map((c) => [c, { total: coins[c].total.get(d), chains: Object.fromEntries(coins[c].chains.filter(([, m]) => m.has(d)).map(([n, m]) => [n, m.get(d)])) }])),
      }));
    },
  };
}
