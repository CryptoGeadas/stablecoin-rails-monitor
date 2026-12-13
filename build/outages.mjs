// Outage finder (pure) and the speed reader that feeds it, for chains whose every block header
// can be read in a day: Ethereum, Tron, BNB Chain and Arbitrum.
//
//   findOutages(blocks, dayStart, dayEnd) → { blocks, blockSeconds, outages: [{ start, seconds, inDay }] }
//     blocks: [{ number, time }] in order, time in unix seconds. They must run from the last
//     block before dayStart to the first block at or after dayEnd, with no block missing.
//     Anything else is an error: an incomplete read is "not read", never a day without outages.
//     An outage is a gap of more than OUTAGE_SECONDS between two blocks. start = the time of the
//     block before the gap (ISO, UTC), seconds = the whole gap, inDay = its part inside the day.
//     A gap that crosses midnight UTC is listed on both days with the same start, each with its
//     own part, so it counts once and its minutes are split between the two days.
//     blocks = the blocks inside the day; blockSeconds = the average time between them (null
//     with fewer than 2).
//   makeOutageCounter(dayStart, dayEnd): the same, a block at a time (add(block), result()), so
//     a whole day of BNB Chain or Arbitrum blocks never has to sit in memory.
//
//   makeSpeedReader({ dataset, type, chunk?, parallel? }).readSpeed({ day, portal }) → findOutages' result
//     Reads every block header of the day (number and timestamp only) from the SQD Portal, in
//     ranges of `chunk` blocks, `parallel` ranges at a time (issue #13: read one by one, a busy
//     Portal's waits add up; BNB Chain's headers took 17 minutes on 2026-12-11). A failed range
//     stops the others in flight. The ranges are counted in block order,
//     and only `parallel` ranges are held in memory at once. Tron's timestamps are in ms; the
//     others in s.

export const OUTAGE_SECONDS = 60;
const DAY_S = 86_400;
const iso = (t) => new Date(Math.round(t * 1000)).toISOString().replace(/\.000Z$/, "Z");
const r3 = (x) => Math.round(x * 1000) / 1000;

export function makeOutageCounter(dayStart, dayEnd) {
  let prev = null, first = null, inFirst = null, inLast = null, inCount = 0, done = false;
  const outages = [];
  return {
    add({ number, time }) {
      if (!Number.isInteger(number) || !Number.isFinite(time)) throw new Error(`a block with no usable number or time (${number}, ${time})`);
      if (done) throw new Error(`block ${number} comes after the first block of the next day`);
      if (prev === null) {
        if (!(time < dayStart)) throw new Error(`the read does not start before the day (first block ${number} at ${iso(time)})`);
        first = number;
      } else {
        if (number !== prev.number + 1) throw new Error(`block ${prev.number + 1} is missing (next block read: ${number})`);
        if (time < prev.time) throw new Error(`block ${number} goes back in time (${iso(time)} after ${iso(prev.time)})`);
        const gap = time - prev.time;
        if (gap > OUTAGE_SECONDS) {
          const inDay = Math.min(time, dayEnd) - Math.max(prev.time, dayStart);
          if (inDay > 0) outages.push({ start: iso(prev.time), seconds: r3(gap), inDay: r3(inDay) });
        }
      }
      if (time >= dayStart && time < dayEnd) {
        if (inFirst === null) inFirst = time;
        inLast = time;
        inCount++;
      }
      if (time >= dayEnd) done = true;
      prev = { number, time };
    },
    result() {
      if (prev === null) throw new Error("no block was read");
      if (!done) throw new Error(`the read does not reach the end of the day (last block ${prev.number} at ${iso(prev.time)})`);
      // null when it cannot be measured: fewer than 2 blocks, or all of them in the same second
      return { blocks: inCount, blockSeconds: inCount >= 2 && inLast > inFirst ? r3((inLast - inFirst) / (inCount - 1)) : null, outages };
    },
  };
}

export function findOutages(blocks, dayStart, dayEnd) {
  const c = makeOutageCounter(dayStart, dayEnd);
  for (const b of blocks) c.add(b);
  return c.result();
}


export function makeSpeedReader({ dataset, type, chunk = 20_000, parallel = 4 }) {
  if (!(Number.isInteger(parallel) && parallel >= 1)) throw new Error(`the number of ranges read at a time must be at least 1, not ${parallel}`);
  return {
    async readSpeed({ day, portal }) {
      const d0 = Date.parse(`${day}T00:00:00Z`) / 1000, d1 = d0 + DAY_S;
      const a = await portal.blockAt(dataset, d0), b = await portal.blockAt(dataset, d1);
      if (!(a >= 1) || !(b >= a)) throw new Error(`${dataset}: the Portal's blocks for ${day} do not grow with time (${a}, ${b})`);
      const query = { type, includeAllBlocks: true, fields: { block: { number: true, timestamp: true } } };
      const c = makeOutageCounter(d0, d1);
      const toSeconds = type === "tron" ? (ts) => ts / 1000 : (ts) => ts; // Tron's timestamps are in ms
      // from the last block before the day to the first block at or after its end
      const ranges = [];
      for (let from = a - 1; from <= b; from += chunk) ranges.push([from, Math.min(b, from + chunk - 1)]);
      for (let i = 0; i < ranges.length; i += parallel) {
        const halt = new AbortController();
        const read = await Promise.all(ranges.slice(i, i + parallel).map(([from, to]) => portal.stream(dataset, query, from, to, { stop: halt.signal }).catch((e) => { halt.abort(); throw e; })));
        for (const blocks of read) for (const x of blocks) c.add({ number: x.header.number, time: toSeconds(Number(x.header.timestamp)) });
      }
      return c.result();
    },
  };
}
