import { test } from "node:test";
import assert from "node:assert/strict";
import { makePriceOf } from "./prices.mjs";

const answer = (coins) => new Response(JSON.stringify({ coins }), { status: 200 });

test("reads the coin's DefiLlama price at noon UTC of the day, once per coin and day", async () => {
  const urls = [];
  const priceOf = makePriceOf({ fetchImpl: async (u) => (urls.push(u), answer({ "coingecko:ethereum": { price: 3123.4 } })), sleep: async () => {} });
  assert.equal(await priceOf("coingecko:ethereum", "2026-12-08"), 3123.4);
  assert.equal(await priceOf("coingecko:ethereum", "2026-12-08"), 3123.4);
  assert.equal(urls.length, 1);
  assert.equal(urls[0], `https://coins.llama.fi/prices/historical/${Date.parse("2026-12-08T12:00:00Z") / 1000}/coingecko:ethereum`);
});

test("a missing price is an error, after retrying a failed answer", async () => {
  let n = 0;
  const priceOf = makePriceOf({ fetchImpl: async () => (++n < 3 ? new Response("busy", { status: 502 }) : answer({})), sleep: async () => {} });
  await assert.rejects(priceOf("coingecko:ethereum", "2026-12-08"), /no price/);
  assert.equal(n, 3);
});
