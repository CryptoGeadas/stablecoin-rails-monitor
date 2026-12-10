// Coin prices in USD from DefiLlama (coins.llama.fi, free, no key), at noon UTC of the day.
//   const priceOf = makePriceOf({ fetchImpl?, sleep? });  await priceOf("coingecko:ethereum", "2026-12-08") → 3123.4
// A missing or unusable price is an error, never a zero.

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makePriceOf({ fetchImpl = fetch, sleep = realSleep, tries = 4 } = {}) {
  const cache = new Map();
  async function load(coin, day) {
    const noon = Date.parse(`${day}T12:00:00Z`) / 1000;
    const url = `https://coins.llama.fi/prices/historical/${noon}/${coin}`;
    let last = "";
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
        if (res.ok) {
          const price = (await res.json())?.coins?.[coin]?.price;
          if (Number.isFinite(price) && price > 0) return price;
          throw new Error(`no price for ${coin} on ${day}`);
        }
        last = `HTTP ${res.status}`;
      } catch (e) {
        if (/no price/.test(e.message)) throw e;
        last = e.message;
      }
      if (i < tries - 1) await sleep(3000 * (i + 1));
    }
    throw new Error(`no price for ${coin} on ${day}: ${last}`);
  }
  return (coin, day) => {
    const k = `${coin} ${day}`;
    if (!cache.has(k)) cache.set(k, load(coin, day).catch((e) => { cache.delete(k); throw e; }));
    return cache.get(k);
  };
}
