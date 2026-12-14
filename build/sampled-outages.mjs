// Speed and outages for the chains whose every block header cannot be read in a day: Base and
// Solana. A few headers are sampled over the day, and only a stretch that looks wrong is read in
// full. The result has the same shape as outages.mjs: { blocks, blockSeconds, outages }, with
// outages [{ start, seconds, inDay }], split at midnight UTC in the same way.
// Any missing sample, or a close read that is not complete, is an error: the day is not read,
// never a day without outages.
//
// Base: block times show no gap after a halt (the blocks of the halt are made afterwards, with
// the times they should have had, and hold nothing). So an outage is a run of empty blocks
// (under EMPTY_GAS gas) that lasts more than 60 seconds: from the time of its first empty block
// to the time of the first block after it that is not empty.
//   makeBaseSpeedReader({ dataset, rpc }).readSpeed({ day, portal, deadline? })
//     • the day's first block and the first block of the next day come from the Portal
//     • one header every BASE_SAMPLE_SECONDS, read from Base's public RPC (rpc, see makeBaseRpc),
//       from one sample before the day to the first sample at or after its end
//     • two or more empty samples in a row: the stretch from the sample before them to the sample
//       after them is read in full from the Portal. A run of more than 60 s always holds at least
//       two samples; a single empty block or sample is never an outage. When the first or last
//       sample is empty, more samples are read outward until one is not, and the stretch is read
//       in full even for one empty sample there (it may be the edge of a run across midnight).
//     • blocks = the blocks inside the day; blockSeconds = the average time between them, from
//       the first and last sample inside the day
//
// Solana: halts stop the slots, so they show as a gap in block times, as on the other chains.
//   makeSolanaSpeedReader({ dataset }).readSpeed({ day, portal })
//     • one header every SOLANA_STEP slots, from one step before the day's first slot to the
//       first slot at or after its end (a sample is the first block in its first 41 slots: a slot
//       can be skipped)
//     • a step that took more than SOLANA_SLOW_SECONDS longer than its neighbours (the median time
//       per slot of up to 4 steps on each side, times its slots) is read in full; there, a gap of
//       more than 60 s between two blocks is an outage, as in outages.mjs. Every block of a close
//       read is checked by its height, so a block left out of an answer is an error.
//     • blocks = the blocks inside the day, from the block heights; blockSeconds = their average
//       time apart.
//
//   makeBaseRpc({ url?, fetchImpl?, sleep?, now?, perSecond? = BASE_RPC_PER_SECOND, batch?, tries? })
//     .headers(numbers, { deadline? }) → Map(number → { number, time, gasUsed })
//     Batched eth_getBlockByNumber calls. Every call in a batch counts as one request: at most
//     perSecond calls start in any second. The CCTP reader also asks Base's public RPC for
//     arrival times, at up to 10 a second (readers/cctp.mjs), so together they stay under the 25 a
//     second the RPC allowed in the test. Busy answers and missing results are asked again, up to
//     `tries` times; then the read fails.

import { OUTAGE_SECONDS } from "./outages.mjs";
import { mapLimit } from "./readers/samples.mjs";

export const EMPTY_GAS = 200_000; // a Base block with only its system deposit uses well under this
export const BASE_SAMPLE_SECONDS = 30;
export const BASE_RPC_URL = "https://mainnet.base.org";
export const BASE_RPC_PER_SECOND = 10;
export const SOLANA_STEP = 5_000;
export const SOLANA_SLOW_SECONDS = 40;
export const SOLANA_SAMPLE_SLOTS = 40; // a sample is the first block in its slot and the 40 after it
const NEIGHBOURS = 4;
const MAX_EXTRA_SAMPLES = 2_880; // a day of 30 s samples: an empty run longer than that is not read
const DAY_S = 86_400;
const RETRY = new Set([429, 500, 502, 503, 504]);
const MAX_WAIT_MS = 60_000;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (t) => new Date(Math.round(t * 1000)).toISOString().replace(/\.000Z$/, "Z");
const r3 = (x) => Math.round(x * 1000) / 1000;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// an outage from `from` to `to` (unix s) on the day [d0, d1): its part inside the day, or null
function outage(from, to, d0, d1) {
  if (!(to - from > OUTAGE_SECONDS)) return null;
  const inDay = Math.min(to, d1) - Math.max(from, d0);
  return inDay > 0 ? { start: iso(from), seconds: r3(to - from), inDay: r3(inDay) } : null;
}
const byStart = (list) => [...new Map(list.map((o) => [o.start, o])).values()].sort((a, b) => (a.start < b.start ? -1 : 1));

// ── Base ──

// Pure: the outages in a full read of Base blocks [{ number, time, gasUsed }], consecutive. The
// read must start and end on a block that is not empty, so every run in it is whole.
export function emptyRuns(blocks, d0, d1) {
  if (!blocks.length) throw new Error("no block was read");
  const out = [];
  let start = null, prev = null;
  for (const b of blocks) {
    if (!Number.isInteger(b.number) || !Number.isFinite(b.time) || !Number.isFinite(b.gasUsed)) throw new Error(`a block with no usable number, time or gas used (${b.number})`);
    if (prev && b.number !== prev.number + 1) throw new Error(`block ${prev.number + 1} is missing (next block read: ${b.number})`);
    if (prev && b.time < prev.time) throw new Error(`block ${b.number} goes back in time`);
    if (b.gasUsed < EMPTY_GAS) {
      if (!prev) throw new Error(`the close read starts on an empty block (${b.number})`);
      start ??= b.time;
    } else if (start !== null) {
      const o = outage(start, b.time, d0, d1);
      if (o) out.push(o);
      start = null;
    }
    prev = b;
  }
  if (start !== null) throw new Error(`the close read ends on an empty block (${prev.number})`);
  return out;
}

export function makeBaseRpc({ url = BASE_RPC_URL, fetchImpl = fetch, sleep = realSleep, now = Date.now, perSecond = BASE_RPC_PER_SECOND, batch = 10, tries = 8 } = {}) {
  if (!(batch >= 1 && batch <= perSecond)) throw new Error(`a batch of ${batch} calls does not fit in ${perSecond} a second`);
  const gap = 1000 / perSecond;
  let next = 0;
  const late = () => new Error("Base RPC: the job's deadline was reached before the samples were read");
  // n calls: the next request may start n gaps later
  async function pace(n, deadline) {
    const at = Math.max(now(), next);
    next = at + n * gap;
    if (at > deadline) throw late();
    if (at > now()) await sleep(at - now());
  }
  async function wait(ms, deadline) { if (now() + ms > deadline) throw late(); await sleep(ms); }

  async function headers(numbers, { deadline = Infinity } = {}) {
    const out = new Map();
    for (let i = 0; i < numbers.length; i += batch) {
      const part = numbers.slice(i, i + batch);
      let last = "";
      for (let t = 1; ; t++) {
        const todo = part.filter((n) => !out.has(n));
        if (!todo.length) break;
        if (t > tries) throw new Error(`Base RPC: no header for block ${todo[0]} after ${tries} tries (${last})`);
        await pace(todo.length, deadline);
        let res, j = null;
        try {
          res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(todo.map((n) => ({ jsonrpc: "2.0", id: n, method: "eth_getBlockByNumber", params: ["0x" + n.toString(16), false] }))), signal: AbortSignal.timeout(30_000) });
          if (res.ok) j = await res.json();
          else { await res.body?.cancel?.().catch(() => {}); if (!RETRY.has(res.status)) throw new Error(`Base RPC: HTTP ${res.status}`); last = `HTTP ${res.status}`; }
        } catch (e) {
          if (/^Base RPC/.test(e.message)) throw e;
          last = e.message;
        }
        for (const x of Array.isArray(j) ? j : []) {
          const b = x?.result;
          if (!b || !todo.includes(x.id)) continue;
          const number = parseInt(b.number, 16), time = parseInt(b.timestamp, 16), gasUsed = parseInt(b.gasUsed, 16);
          if (number !== x.id || !Number.isFinite(time) || !Number.isFinite(gasUsed)) throw new Error(`Base RPC: a broken header for block ${x.id}`);
          out.set(number, { number, time, gasUsed });
        }
        if (j && !Array.isArray(j)) last = j?.error?.message ?? "not a batch answer";
        else if (Array.isArray(j) && part.some((n) => !out.has(n))) last = "results missing";
        if (t < tries && part.some((n) => !out.has(n))) await wait(Math.min(MAX_WAIT_MS, Number(res?.headers?.get?.("retry-after")) * 1000 || 1000 * t), deadline);
      }
    }
    return out;
  }
  return { headers };
}

export function makeBaseSpeedReader({ dataset = "base-mainnet", rpc = makeBaseRpc() } = {}) {
  const fields = { block: { number: true, timestamp: true, gasUsed: true } };
  return {
    async readSpeed({ day, portal, deadline = Infinity }) {
      const d0 = Date.parse(`${day}T00:00:00Z`) / 1000, d1 = d0 + DAY_S;
      const a = await portal.blockAt(dataset, d0), b = await portal.blockAt(dataset, d1);
      if (!(a >= 1) || !(b > a + 1)) throw new Error(`Base: the Portal's blocks for ${day} do not grow with time (${a}, ${b})`);
      const step = Math.max(1, Math.floor(BASE_SAMPLE_SECONDS / (DAY_S / (b - a))));
      const nums = [];
      for (let n = a - step; ; n += step) { nums.push(n); if (n >= b) break; }
      const got = await rpc.headers(nums, { deadline });
      const s = nums.map((n) => { const h = got.get(n); if (!h) throw new Error(`Base: no header for block ${n}`); return h; });
      // block numbers come from the Portal and times from the RPC: they must agree
      if (!(s[0].time < d0) || !(s[1].time >= d0) || !(s.at(-1).time >= d1) || !(s.at(-2).time < d1)) throw new Error(`Base: the samples for ${day} do not match the day's first and last block`);
      for (let i = 1; i < s.length; i++) if (s[i].time < s[i - 1].time) throw new Error(`Base: block ${s[i].number} goes back in time`);

      // more samples outward from an empty end, until one is not empty
      async function outward(from, dir) {
        for (let k = 1, n = from + dir * step; k <= MAX_EXTRA_SAMPLES; k++, n += dir * step) {
          const h = (await rpc.headers([n], { deadline })).get(n);
          if (!h) throw new Error(`Base: no header for block ${n}`);
          if (h.gasUsed >= EMPTY_GAS) return n;
        }
        throw new Error(`Base: empty blocks for more than a day from block ${from}`);
      }
      const ranges = [];
      for (let i = 0; i < s.length; i++) {
        if (s[i].gasUsed >= EMPTY_GAS) continue;
        let k = i;
        while (k + 1 < s.length && s[k + 1].gasUsed < EMPTY_GAS) k++;
        // two or more empty samples; or one at either end, which may be the edge of a run across midnight
        if (k > i || i === 0 || k === s.length - 1) ranges.push([i > 0 ? s[i - 1].number : await outward(s[0].number, -1), k + 1 < s.length ? s[k + 1].number : await outward(s.at(-1).number, 1)]);
        i = k;
      }
      const outages = [];
      for (const [from, to] of ranges) {
        const read = await portal.stream(dataset, { type: "evm", includeAllBlocks: true, fields }, from, to);
        const blocks = read.map((x) => ({ number: x.header.number, time: Number(x.header.timestamp), gasUsed: Number(x.header.gasUsed) }));
        if (blocks[0]?.number !== from || blocks.at(-1)?.number !== to) throw new Error(`Base: the close read of blocks ${from}-${to} is not complete`);
        outages.push(...emptyRuns(blocks, d0, d1));
      }
      const first = s[1], last = s.at(-2);
      return { blocks: b - a, blockSeconds: last.number > first.number && last.time > first.time ? r3((last.time - first.time) / (last.number - first.number)) : null, outages: byStart(outages) };
    },
  };
}

// ── Solana ──

// Pure: which steps between samples [{ number, time }] to read in full. A step is slow when it
// took more than SOLANA_SLOW_SECONDS longer than its slots at the neighbours' median pace.
export function slowSteps(samples) {
  const pace = samples.slice(1).map((x, i) => (x.time - samples[i].time) / (x.number - samples[i].number));
  return pace.flatMap((p, i) => {
    const near = median(pace.slice(Math.max(0, i - NEIGHBOURS), i + NEIGHBOURS + 1));
    const slots = samples[i + 1].number - samples[i].number;
    return (p - near) * slots > SOLANA_SLOW_SECONDS ? [i] : [];
  });
}

export function makeSolanaSpeedReader({ dataset = "solana-mainnet", parallel = 4 } = {}) {
  const query = { type: "solana", includeAllBlocks: true, fields: { block: { number: true, timestamp: true, height: true } } };
  const header = (x) => ({ number: x.header.number, time: Number(x.header.timestamp), height: x.header.height });
  return {
    async readSpeed({ day, portal }) {
      const d0 = Date.parse(`${day}T00:00:00Z`) / 1000, d1 = d0 + DAY_S;
      const a = await portal.blockAt(dataset, d0), b = await portal.blockAt(dataset, d1);
      if (!(a > SOLANA_STEP) || !(b > a)) throw new Error(`Solana: the Portal's slots for ${day} do not grow with time (${a}, ${b})`);
      const nums = [];
      for (let n = a - SOLANA_STEP; n < b; n += SOLANA_STEP) nums.push(n);
      // a sample whose slots reach b would read b itself: the step before b is then a bit longer
      if (b - nums.at(-1) <= SOLANA_SAMPLE_SLOTS) nums.pop();
      nums.push(b);
      const halt = new AbortController(), stop = halt.signal;
      const s = await mapLimit(nums, parallel, async (n) => {
        try {
          const [first] = await portal.stream(dataset, query, n, n + SOLANA_SAMPLE_SLOTS, { maxMissingTail: SOLANA_SAMPLE_SLOTS, stop });
          if (!first) throw new Error(`Solana: no block in slots ${n}-${n + SOLANA_SAMPLE_SLOTS}`);
          return header(first);
        } catch (e) { halt.abort(); throw e; }
      });
      for (const x of s) if (!Number.isInteger(x.height) || !Number.isFinite(x.time)) throw new Error(`Solana: slot ${x.number} has no usable height or time`);
      for (let i = 1; i < s.length; i++) if (!(s[i].number > s[i - 1].number && s[i].height > s[i - 1].height && s[i].time >= s[i - 1].time)) throw new Error(`Solana: the samples at slots ${s[i - 1].number} and ${s[i].number} are out of order`);
      const sa = s[1], sb = s.at(-1);
      if (sa.number !== a || sb.number !== b || !(s[0].time < d0) || !(sa.time >= d0) || !(sb.time >= d1)) throw new Error(`Solana: the samples for ${day} do not match the day's first and last slot`);

      const outages = [];
      for (const i of slowSteps(s)) {
        const from = s[i].number, to = s[i + 1].number;
        const blocks = (await portal.stream(dataset, query, from, to)).map(header);
        if (blocks[0]?.number !== from || blocks.at(-1)?.number !== to) throw new Error(`Solana: the close read of slots ${from}-${to} is not complete`);
        for (let j = 1; j < blocks.length; j++) {
          const p = blocks[j - 1], x = blocks[j];
          if (x.height !== p.height + 1) throw new Error(`Solana: the block after slot ${p.number} is missing from the close read`);
          if (x.time < p.time) throw new Error(`Solana: slot ${x.number} goes back in time`);
          const o = outage(p.time, x.time, d0, d1);
          if (o) outages.push(o);
        }
        if (blocks.at(-1).height !== s[i + 1].height) throw new Error(`Solana: the close read of slots ${from}-${to} does not match its samples`);
      }
      const blocks = sb.height - sa.height;
      return { blocks, blockSeconds: blocks >= 2 && sb.time > sa.time ? r3((sb.time - sa.time) / blocks) : null, outages: byStart(outages) };
    },
  };
}
