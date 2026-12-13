// Shared by the block-sampled readers (EVM chains, Tron): reads a day's samples from the Portal.
//
//   readSamples({ portal, dataset, query, starts, seconds, chain, day, parallel? = SAMPLE_PARALLEL })
//     → { first, last, samples: [blocks of each sample, in order] }
//   Each sample runs from the first block at or after its start to the block before the first
//   one at or after start + seconds, found on the Portal's timestamps endpoint. A sample with no
//   block in it (a halt) reads nothing. first/last: the first block of the first and last sample.
//
// Samples are read `parallel` at a time. On a busy day the public Portal makes each request wait
// and retry; read one by one, those waits add up for each chain on its own (BNB Chain took 28
// minutes for its fees on 2026-12-09). Read a few at a time, one sample's wait no longer holds up
// the others. The client's shared limit still keeps every chain together under 20 requests in 10 s.
// Any failed read fails the whole day: the other reads in flight stop (they would only take the
// shared limit from the other chains) and their results are not used.

export const SAMPLE_PARALLEL = 4;

// fn over items, at most `limit` at a time; results in the items' order. Stops starting new
// items after the first error, and rejects with it.
export async function mapLimit(items, limit, fn) {
  if (!(Number.isInteger(limit) && limit >= 1)) throw new Error(`the number of reads at a time must be at least 1, not ${limit}`);
  const out = new Array(items.length);
  let next = 0, failed = false;
  async function worker() {
    while (next < items.length && !failed) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { failed = true; throw e; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function readSamples({ portal, dataset, query, starts, seconds, chain, day, parallel = SAMPLE_PARALLEL }) {
  const halt = new AbortController(), stop = halt.signal;
  // the first failed read stops the others in flight
  const each = (fn) => async (x) => { try { return await fn(x); } catch (e) { halt.abort(); throw e; } };
  const ranges = await mapLimit(starts, parallel, each(async (s) => [await portal.blockAt(dataset, s, { stop }), await portal.blockAt(dataset, s + seconds, { stop })]));
  // block numbers must grow with time: anything else is a broken timestamps answer
  let prev = -Infinity;
  for (const [from, end] of ranges) {
    if (!(from >= prev) || !(end >= from)) throw new Error(`${chain}: the Portal's blocks for ${day} do not grow with time (${prev}, ${from}, ${end})`);
    prev = from;
  }
  const samples = await mapLimit(ranges, parallel, each(async ([from, end]) => (end === from ? [] : portal.stream(dataset, query, from, end - 1, { stop }))));
  return { first: ranges[0]?.[0], last: prev, samples };
}
