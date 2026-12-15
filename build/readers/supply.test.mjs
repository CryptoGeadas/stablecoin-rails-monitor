import { test } from "node:test";
import assert from "node:assert/strict";
import { makeSupplyReader } from "./supply.mjs";
import { checkSupplyRow } from "../raillist.mjs";

const sec = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;
const shift = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const DAY = "2026-12-14";
// DefiLlama's answer for one coin, cut to what the reader uses: daily figures per chain and in all
const answer = (symbol, chains, total, days = 35) => {
  const list = Array.from({ length: days }, (_, i) => shift(DAY, i - days + 2)); // up to the day after DAY, still moving
  const tokens = (x) => list.map((d) => ({ date: sec(d), circulating: { peggedUSD: x } }));
  return { symbol, tokens: tokens(total), chainBalances: Object.fromEntries(Object.entries(chains).map(([c, x]) => [c, { tokens: tokens(x) }])) };
};
const USDT = answer("USDT", { Tron: 90.6e9, BSC: 9.2e9, Tiny: 5e6 }, 172e9);
const USDC = answer("USDC", { Ethereum: 43.9e9, "Hyperliquid L1": 5.6e9 }, 69e9);
const web = (usdt = USDT, usdc = USDC) => {
  const asked = [];
  return { asked, fetchImpl: async (url) => { asked.push(url); const a = url.endsWith("/1") ? usdt : usdc; return a instanceof Response ? a.clone() : new Response(JSON.stringify(a)); } };
};
const quick = { sleep: async () => {} };

test("supply is read per coin and chain for the day and the 30 days before it, with our chain names", async () => {
  const w = web();
  const rows = await makeSupplyReader({ ...quick, fetchImpl: w.fetchImpl }).readSupply({ day: DAY });
  assert.equal(rows.length, 31);
  assert.deepEqual([rows[0].day, rows.at(-1).day], ["2026-11-14", DAY], "never the day that is still moving");
  assert.deepEqual(rows.at(-1).coins, {
    USDT: { total: 172e9, chains: { "BNB Chain": 9.2e9, Tron: 90.6e9 } },
    USDC: { total: 69e9, chains: { Ethereum: 43.9e9, Hyperliquid: 5.6e9 } },
  });
  for (const r of rows) assert.equal(checkSupplyRow(r), null);
  assert.equal(w.asked.length, 2);
});

test("a chain with no figure, or a figure of 0, is left out of the day, never stored as 0", async () => {
  const u = structuredClone(USDC);
  u.chainBalances.Ethereum.tokens.find((t) => t.date === sec(DAY)).circulating.peggedUSD = 0;
  u.chainBalances["Hyperliquid L1"].tokens = u.chainBalances["Hyperliquid L1"].tokens.filter((t) => t.date !== sec(DAY));
  const rows = await makeSupplyReader({ ...quick, ...web(USDT, u) }).readSupply({ day: DAY });
  assert.deepEqual(rows.at(-1).coins.USDC.chains, {});
  assert.equal(Object.keys(rows.at(-2).coins.USDC.chains).length, 2);
});

test("an answer without the day, for another coin, or an error is a failed read, never an empty one", async () => {
  const late = structuredClone(USDT);
  late.tokens = late.tokens.filter((t) => t.date < sec(DAY));
  const read = (u) => makeSupplyReader({ ...quick, ...web(u) }).readSupply({ day: DAY });
  await assert.rejects(read(late), /USDT.*2026-12-14/);
  await assert.rejects(read({ ...USDT, symbol: "DAI" }), /USDT/);
  await assert.rejects(read({ error: "x" }), /USDT/);
  await assert.rejects(read(new Response("busy", { status: 503 })), /HTTP 503/);
});

test("a first failure is tried again", async () => {
  let n = 0;
  const w = web();
  const rows = await makeSupplyReader({ ...quick, fetchImpl: async (u, o) => { if (n++ === 0) throw new Error("reset"); return w.fetchImpl(u, o); } }).readSupply({ day: DAY });
  assert.equal(rows.length, 31);
});
