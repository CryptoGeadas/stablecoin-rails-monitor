// CCTP reader: one source chain's USDC transfers to the other USDC chains for one UTC day.
//
//   makeCctpReader({ source, dataset, windows = 1, windowSeconds = 86400 }) →
//     { source, readCctpDay({ day, portal, net, log }) → row }
//   row (history.mjs, cctp rows) = { day, source, windows, seconds, burns: { routes, other }, chosen,
//     notTimed: { notArrived, notReadable }, routes: { [to]: { fast: line, standard: line, details, delays } } }
//     line = { sent, times: [seconds], fees: [fee / amount] }
//     details = the chosen transfers Circle gave details for, timed or not; delays = { [reason]: count }
//       of those, with the reason as Circle gives it
//
// How:
//   1. The Portal: the DepositForBurn logs of Circle's TokenMessengerV2, nothing else, for the
//      whole day (windows = 1) or for `windows` windows of windowSeconds spread evenly over the
//      day (Base and Solana: a full-day read is too slow). Few, large requests. On Solana: the two
//      burn instructions of Circle's program for USDC (plain and with a hook), also when another
//      program calls them. Arrivals are other instructions, so they are never asked for.
//   2. Each burn says its destination. Burns to another of our 4 USDC chains are on a route;
//      the others are only counted (burns.other). `sent` counts every burn on a route by the
//      speed the sender asked for.
//   3. Up to PER_SOURCE transactions with a burn on a route are chosen, spread over the day.
//      Circle's public API (Iris, no key) gives each transfer's speed used, fee and arrival
//      transaction. The arrival time comes from the destination chain's public RPC.
//   4. A transfer is timed only when it arrived and its arrival was read. One that has not
//      arrived (not attested, or never received) is counted in notTimed.notArrived; one whose
//      details or arrival could not be read, in notTimed.notReadable. Neither is ever a zero.
//   A Portal failure fails the part. So does a day with no burn at all (a broken read), and a day
//   where under half the chosen transfers were timed (Circle or an RPC is down, or Circle's
//   answer changed): a later slot then reads the part again. The day has ended hours before, so
//   nearly every transfer has arrived. A bug (an error that is not a failed request or a bad
//   answer) is never counted as an unreadable transfer: it fails the part.
//
//   createCctpNet({ fetchImpl, sleep, now, deadline }) → { messages(domain, tx), arrivalTime(chain, hash), capacity() }
//     messages → Circle's answer, or null when Circle has no message for the transaction (404)
//     arrivalTime → unix seconds of the block holding the mint, or null when the chain does not
//       know the transaction
//     capacity → { day, usdc, at }: how much USDC Circle can still send as fast transfers now, with
//       the UTC day and the time it was read. An answer with no figure, or with one that Circle
//       last updated over a day ago, throws: it is never a 0.
//     Busy answers (429, 5xx) and dropped connections are retried a few times; any other error,
//     or the last failed try, throws. Each host has its own pace, well under its public limit.
//     deadline: no request starts after it and no wait runs past it.

import { DEPOSIT_FOR_BURN, TOKEN_MESSENGER_V2, SOLANA_TOKEN_MESSENGER_V2, SOLANA_BURNS, SOLANA_USDC, DOMAIN_OF, CHAINS, PER_SOURCE, decodeBurn, decodeSolanaBurn, chooseSpread, parseMessages } from "../cctp.mjs";
import { MAX_SKIPPED_SLOTS } from "./solana.mjs";

const DAY_S = 86_400;
export const MIN_TIMED_SHARE = 0.5; // fewer than this share of chosen transfers timed fails the part
const CONCURRENCY = 6;

const emptyLine = () => ({ sent: 0, times: [], fees: [] });
// totals only in the log too: anything that looks like an address or a hash is taken out (as in alert.mjs)
const tidy = (s) => String(s).replace(/0x[0-9a-fA-F]{32,}|\b[1-9A-HJ-NP-Za-km-z]{32,}\b/g, "[left out]");

const MAX_REASON = 100; // characters of a delay reason kept

// how the transfers that leave a chain are asked for and read: query, burnsOf(block) → decoded burns
const evmBurns = (source) => ({
  query: {
    type: "evm",
    fields: { block: { number: true, timestamp: true }, log: { topics: true, data: true, transactionHash: true, logIndex: true } },
    logs: [{ address: [TOKEN_MESSENGER_V2], topic0: [DEPOSIT_FOR_BURN] }],
  },
  burnsOf: (blk) => (blk.logs ?? []).map((g) => decodeBurn(g, blk.header.timestamp, source)),
});
const solanaBurns = () => ({
  query: {
    type: "solana",
    fields: { block: { number: true, timestamp: true }, transaction: { transactionIndex: true, signatures: true, err: true }, instruction: { transactionIndex: true, data: true } },
    instructions: [{ programId: [SOLANA_TOKEN_MESSENGER_V2], d8: [SOLANA_BURNS.plain, SOLANA_BURNS.hook], a10: [SOLANA_USDC], isCommitted: true, transaction: true }],
  },
  options: { maxMissingTail: MAX_SKIPPED_SLOTS },
  burnsOf(blk) {
    const txs = new Map((blk.transactions ?? []).map((t) => [t.transactionIndex, t])), ts = blk.header.timestamp;
    return (blk.instructions ?? []).flatMap((i) => {
      const t = txs.get(i.transactionIndex), sig = t?.signatures?.[0];
      if (!sig || t.err === undefined || !Number.isFinite(ts)) throw new Error(`Solana CCTP: a burn in slot ${blk.header.number} came with no transaction, signature, result or time`);
      return t.err === null ? [decodeSolanaBurn(i.data, sig, ts)] : [];
    });
  },
});

export function makeCctpReader({ source, dataset, windows = 1, windowSeconds = DAY_S, perSource = PER_SOURCE }) {
  const domain = DOMAIN_OF[source];
  const { query, burnsOf, options } = source === "Solana" ? solanaBurns() : evmBurns(source);

  async function readCctpDay({ day, portal, net, log = console }) {
    const d0 = Date.parse(`${day}T00:00:00Z`) / 1000;
    const a = await portal.blockAt(dataset, d0);
    const b = (await portal.blockAt(dataset, d0 + DAY_S)) - 1;
    if (!(b >= a)) throw new Error(`${source} CCTP: no block in ${day} (${a} to ${b})`);
    const n = b - a + 1;
    const len = Math.max(1, Math.round((windowSeconds * n) / DAY_S));
    const ranges = windows === 1 ? [[a, b]] : Array.from({ length: windows }, (_, i) => { const x = a + Math.floor((n * i) / windows); return [x, Math.min(b, x + len - 1)]; });

    const routes = Object.fromEntries(CHAINS.filter((c) => c !== source).map((c) => [c, { fast: emptyLine(), standard: emptyLine(), details: 0, delays: {} }]));
    let other = 0, onRoutes = 0;
    const txs = new Map(); // tx → { ts, burns } for transactions with a burn on a route, in block order
    for (const [x, y] of ranges) {
      for (const blk of await portal.stream(dataset, query, x, y, options)) {
        for (const burn of burnsOf(blk)) {
          if (!burn.dest) { other++; continue; }
          onRoutes++;
          routes[burn.dest][burn.fast ? "fast" : "standard"].sent++;
          const t = txs.get(burn.tx) ?? { tx: burn.tx, ts: burn.ts, burns: 0 };
          t.burns++;
          txs.set(burn.tx, t);
        }
      }
    }
    if (onRoutes + other === 0) throw new Error(`${source} CCTP: no CCTP transfer at all in the blocks read for ${day}: a broken read, not a quiet day`);

    const chosen = chooseSpread([...txs.values()], perSource);
    const notTimed = { notArrived: 0, notReadable: 0 };
    const why = new Map(); // reason → count, for the log only
    // a failed request or a bad answer is an unreadable transfer; anything else is a bug and stops the part
    const expected = (e) => e instanceof NetError || e instanceof SyntaxError || e?.code === "bad_answer";
    let stop = null;
    const unreadable = (n, reason) => { if (n > 0) { notTimed.notReadable += n; const w = tidy(reason); why.set(w, (why.get(w) ?? 0) + n); } };
    async function one(t) {
      let messages;
      try {
        const answer = await net.messages(domain, t.tx);
        if (!answer) { unreadable(t.burns, "Circle has no message for it"); return; }
        messages = parseMessages(answer, source);
      } catch (e) {
        if (e?.code === "out_of_time" || !expected(e)) throw e;
        unreadable(t.burns, e.message.replace(/ \(.*\)$/, ""));
        return;
      }
      // a burn with no message in Circle's answer could not be read
      unreadable(t.burns - messages.length, "fewer messages in Circle's answer than transfers");
      for (const m of messages.slice(0, t.burns)) {
        const r = routes[m.dest];
        r.details++;
        if (m.delay !== null) { const reason = tidy(m.delay).slice(0, MAX_REASON); r.delays[reason] = (r.delays[reason] ?? 0) + 1; }
        if (m.status !== "complete" || !m.mintTx) { notTimed.notArrived++; continue; }
        if (m.fast === null) { unreadable(1, "Circle's details do not say which speed was used"); continue; }
        let at;
        try { at = await net.arrivalTime(m.dest, m.mintTx, t.ts); }
        catch (e) { if (e?.code === "out_of_time" || !expected(e)) throw e; unreadable(1, e.message.replace(/ \(.*\)$/, "")); continue; }
        if (at == null) { unreadable(1, `the arrival is not found on ${m.dest}`); continue; }
        if (!(at - t.ts >= 0)) { unreadable(1, `an arrival on ${m.dest} before the transfer left`); continue; }
        const secs = at - t.ts;
        const line = routes[m.dest][m.fast ? "fast" : "standard"];
        line.times.push(secs);
        if (m.feeRate !== null) line.fees.push(m.feeRate);
      }
    }
    const queue = [...chosen];
    // after one worker stops (deadline or bug), the others send no new request
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length && !stop) { try { await one(queue.shift()); } catch (e) { stop ??= e; } }
    }));
    if (stop) throw stop;

    const chosenBurns = chosen.reduce((s, t) => s + t.burns, 0);
    const timedNow = Object.values(routes).reduce((s, r) => s + r.fast.times.length + r.standard.times.length, 0);
    if (chosenBurns > 0 && timedNow < MIN_TIMED_SHARE * chosenBurns) throw new Error(`${source} CCTP: only ${timedNow} of ${chosenBurns} chosen transfers could be timed: ${notTimed.notArrived} not arrived, ${notTimed.notReadable} not readable${why.size ? ` (${[...why].map(([w, n]) => `${n}: ${w}`).join("; ")})` : ""}`);
    // sorted: the history keeps the times and fees of the day, not the order of the transfers
    for (const r of Object.values(routes)) for (const l of [r.fast, r.standard]) { l.times.sort((p, q) => p - q); l.fees.sort((p, q) => p - q); }
    const timed = timedNow;
    log.log?.(`${source} CCTP: ${onRoutes} transfers on our routes and ${other} to other chains in ${windows === 1 ? "the whole day" : `${windows} windows of ${Math.round(windowSeconds / 60)} min`}; ${chosenBurns} chosen, ${timed} timed, ${notTimed.notArrived} not arrived, ${notTimed.notReadable} not readable${why.size ? ` (${[...why].map(([w, n]) => `${n}: ${w}`).join("; ")})` : ""}`);
    return { day, source, windows, seconds: windows === 1 ? DAY_S : windows * windowSeconds, burns: { routes: onRoutes, other }, chosen: chosenBurns, notTimed, routes };
  }

  return { source, readCctpDay };
}

// ── the network side ──
const IRIS = "https://iris-api.circle.com/v2/messages";
const CAPACITY = "https://iris-api.circle.com/v2/fastBurn/USDC/allowance";
const MAX_CAPACITY_AGE_MS = 86_400_000;
// public RPCs, no key, tried in order: the next one only when a request to the first fails or
// the first does not know the transaction (Solana's first one keeps only the last days).
// gap = ms between two requests to the same host
export const RPCS = {
  Ethereum: [{ url: "https://ethereum-rpc.publicnode.com", gap: 100 }],
  Arbitrum: [{ url: "https://arb1.arbitrum.io/rpc", gap: 100 }],
  Base: [{ url: "https://mainnet.base.org", gap: 100 }], // about 25 requests a second allowed
  // Solana's own public RPC refused about a third of the lookups (429) on 2026-12-13, even at 2 a second
  // it allows 10 lookups in 10 s, so it gets one every 1.2 s
  Solana: [{ url: "https://solana-rpc.publicnode.com", gap: 200 }, { url: "https://api.mainnet-beta.solana.com", gap: 1200 }],
};
const IRIS_GAP = 200; // Circle allows 35 a second; 5 is plenty
const TRIES = 5;
const MAX_WAIT_MS = 60_000;
const TIMEOUT_MS = 30_000;
const RETRY = new Set([429, 500, 502, 503, 504]);
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class NetError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function createCctpNet({ fetchImpl = fetch, sleep = realSleep, now = Date.now, deadline = Infinity } = {}) {
  const next = new Map();
  async function pace(host, gap) {
    const at = Math.max(now(), next.get(host) ?? 0);
    next.set(host, at + gap);
    if (at > now()) await sleep(at - now());
  }
  const late = (what) => new NetError("out_of_time", `the job's deadline was reached before ${what} was read`);
  async function wait(ms, what) { if (now() + ms > deadline) throw late(what); await sleep(ms); }

  // → the Response for an answer that is not busy; throws after the last try
  async function call(name, url, gap, init, what) {
    for (let tries = 1; ; tries++) {
      if (now() > deadline) throw late(what);
      await pace(name, gap);
      if (now() > deadline) throw late(what);
      let res;
      try {
        res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(Math.max(1, Math.min(TIMEOUT_MS, deadline - now()))) });
      } catch (e) {
        if (tries >= TRIES) throw new NetError("network_error", `${name}: ${e.message} (${what})`);
        await wait(2000 * tries, what);
        continue;
      }
      if (!RETRY.has(res.status)) return res;
      await res.body?.cancel?.().catch(() => {});
      if (tries >= TRIES) throw new NetError(`http_${res.status}`, `${name}: HTTP ${res.status} after ${TRIES} tries (${what})`);
      const ra = Number(res.headers.get("retry-after"));
      await wait(Math.min(MAX_WAIT_MS, Math.max(Number.isFinite(ra) && ra > 0 ? 1000 * ra : 0, 2000 * tries)), what);
    }
  }

  // the answer's JSON; a body cut off, too slow or not JSON is a failed request, never a bug
  async function json(res, name, what) {
    try { return await res.json(); }
    catch (e) { throw now() > deadline ? late(what) : new NetError("bad_answer", `${name}: the answer could not be read (${e.name})`); }
  }
  const drop = async (res) => { await res.body?.cancel?.().catch(() => {}); };

  async function messages(domain, tx) {
    const res = await call("Circle", `${IRIS}/${domain}?transactionHash=${encodeURIComponent(tx)}`, IRIS_GAP, { headers: { accept: "application/json" } }, "a transfer's details");
    if (res.status === 404) { await drop(res); return null; }
    if (!res.ok) { await drop(res); throw new NetError(`http_${res.status}`, `Circle: HTTP ${res.status} for a transfer's details`); }
    return json(res, "Circle", "a transfer's details");
  }

  async function capacity() {
    const what = "the fast capacity";
    const res = await call("Circle", CAPACITY, IRIS_GAP, { headers: { accept: "application/json" } }, what);
    if (!res.ok) { await drop(res); throw new NetError(`http_${res.status}`, `Circle: HTTP ${res.status} for ${what}`); }
    const j = await json(res, "Circle", what), updated = Date.parse(j?.lastUpdated), at = now();
    if (typeof j?.allowance !== "number" || !Number.isFinite(j.allowance) || j.allowance < 0) throw new NetError("bad_answer", `Circle: an answer with no usable figure for ${what}`);
    if (!Number.isFinite(updated) || Math.abs(at - updated) > MAX_CAPACITY_AGE_MS) throw new NetError("bad_answer", `Circle: ${what} has no update time, or one that is over a day old`);
    const iso = new Date(at).toISOString();
    return { day: iso.slice(0, 10), usdc: j.allowance, at: iso };
  }

  async function rpc(chain, method, params) {
    const list = RPCS[chain];
    if (!list?.length) throw new NetError("no_rpc", `no public RPC for ${chain}`);
    for (let i = 0; ; i++) {
      try {
        const r = await rpcAt(chain, list[i], method, params);
        if (r !== null || i === list.length - 1) return r;
      }
      catch (e) { if (!(e instanceof NetError) || e.code === "out_of_time" || e.code === "rpc_error" || i === list.length - 1) throw e; }
    }
  }
  async function rpcAt(chain, r, method, params) {
    const res = await call(`${chain} RPC ${new URL(r.url).host}`, r.url, r.gap, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }, `an arrival on ${chain}`);
    if (!res.ok) { await drop(res); throw new NetError(`http_${res.status}`, `${chain} RPC: HTTP ${res.status}`); }
    const j = await json(res, `${chain} RPC`, `an arrival on ${chain}`);
    if (j?.error) throw new NetError("rpc_error", `${chain} RPC: ${j.error.message ?? JSON.stringify(j.error)}`);
    if (!j || !("result" in j)) throw new NetError("bad_answer", `${chain} RPC: an answer with no result`);
    return j.result;
  }

  async function arrivalTime(chain, hash) {
    if (chain === "Solana") {
      const t = await rpc(chain, "getTransaction", [hash, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]);
      return t ? (Number.isFinite(t.blockTime) ? t.blockTime : null) : null;
    }
    const rc = await rpc(chain, "eth_getTransactionReceipt", [hash]);
    if (!rc?.blockNumber) return null;
    const b = await rpc(chain, "eth_getBlockByNumber", [rc.blockNumber, false]);
    return b?.timestamp ? parseInt(b.timestamp, 16) : null;
  }

  return { messages, arrivalTime, capacity };
}
