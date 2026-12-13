// SQD Portal client (portal.sqd.dev, free and public, no key).
//
//   const portal = createPortal({ fetchImpl?, sleep?, now?, maxRetries? = 20, minGapMs? = 550, deadline? })
//   portal.stream(dataset, query, fromBlock, toBlock, { maxMissingTail? = 0, stop? }) → every block of the range
//     the Portal sends, in order. maxMissingTail is for chains that skip slots (Solana): the range
//     may then end up to that many blocks before toBlock, after at least one block, when the Portal
//     has nothing more (those slots were skipped). Every other early stop is still an error.
//   portal.blockAt(dataset, unixSeconds, { stop? }) → the first block at or after that time
//   stop: an AbortSignal. Once it is aborted (another read of the same chain failed), the call
//     makes no new request and no new retry: it throws a "stopped" error.
//
// Rules:
//   • One response is one batch, not the whole range: ask again from the last block + 1.
//     The Portal always sends the first and last block of a range, so a read that is complete
//     ends exactly on toBlock. Anything else (204, an empty answer, a cut-off line, blocks out
//     of order) is an error, never a short result.
//   • Overloaded and unavailable answers (429, 502, 503, 504, 529) and dropped connections are
//     retried up to maxRetries times. Retry n waits the longer of the Retry-After the Portal asks
//     for and 2 s x n, never more than 60 s. On a busy day the public Portal can refuse most
//     requests for a while; this much patience got a clean run in the #3 timing test.
//     Any other error stops at once.
//   • deadline (ms, on the now() clock): the job's time limit. No request starts after it and no
//     wait runs past it: the call stops with an "out_of_time" error instead, so the job can still
//     save what the other chains read before its own time limit.
//   • All calls of one client share one limit: one request every minGapMs, so under 20 in 10 s.

const BASE = "https://portal.sqd.dev/datasets";
const RETRY = new Set([429, 502, 503, 504, 529]);
const MAX_WAIT_MS = 60_000;
const TIMEOUT_MS = 120_000;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class PortalError extends Error {
  constructor(status, code, message) {
    super(`SQD Portal ${status} ${code}: ${message}`);
    this.status = status;
    this.code = code;
  }
}

export function createPortal({ fetchImpl = fetch, sleep = realSleep, now = Date.now, maxRetries = 20, minGapMs = 550, deadline = Infinity } = {}) {
  let nextSlot = 0;
  async function slot() {
    const at = Math.max(now(), nextSlot);
    nextSlot = at + minGapMs;
    if (at > now()) await sleep(at - now());
  }

  const outOfTime = (url) => new PortalError(0, "out_of_time", `the job's deadline was reached before this read finished (${url})`);
  // waits ms, unless that would end after the deadline
  async function wait(ms, url) {
    if (now() + ms > deadline) throw outOfTime(url);
    await sleep(ms);
  }
  const stopped = (url) => new PortalError(0, "stopped", `another read of this chain failed, so this one stopped (${url})`);
  const check = (url, stop) => { if (stop?.aborted) throw stopped(url); if (now() > deadline) throw outOfTime(url); };

  async function call(url, init = {}, stop) {
    for (let tries = 0; ; tries++) {
      check(url, stop);
      await slot();
      check(url, stop); // the shared limit may have waited past the deadline, or another read failed
      let res;
      try {
        res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(Math.max(1, Math.min(TIMEOUT_MS, deadline - now()))) });
      } catch (e) {
        if (tries >= maxRetries) throw new PortalError(0, "network_error", `${e.message} (${url})`);
        await wait(2000 * (tries + 1), url);
        continue;
      }
      if (res.ok || res.status === 204) return res;
      let code = `http_${res.status}`, message = "";
      try { const j = await res.json(); code = j?.error?.code ?? code; message = j?.error?.message ?? ""; } catch { /* not the error envelope */ }
      if (!RETRY.has(res.status) || tries >= maxRetries) throw new PortalError(res.status, code, `${message || res.statusText || "no message"} (${url})`);
      const ra = Number(res.headers.get("retry-after"));
      await wait(Math.min(MAX_WAIT_MS, Math.max(Number.isFinite(ra) && ra > 0 ? 1000 * ra : 0, 2000 * (tries + 1))), url);
    }
  }

  async function stream(dataset, query, fromBlock, toBlock, { maxMissingTail = 0, stop } = {}) {
    const out = [];
    let from = fromBlock;
    while (from <= toBlock) {
      const res = await call(`${BASE}/${dataset}/stream`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...query, fromBlock: from, toBlock }),
      }, stop);
      const stopped = () => new PortalError(res.status, "stopped_early", `${dataset} stopped at block ${from - 1}, before ${toBlock}`);
      const skippedTail = () => out.length > 0 && from > fromBlock && toBlock - (from - 1) <= maxMissingTail;
      if (res.status === 204) { if (skippedTail()) break; throw stopped(); }
      let text;
      try { text = await res.text(); } catch (e) { throw new PortalError(0, "network_error", `${dataset} ${from}-${toBlock}: the answer was cut off (${e.message})`); }
      const rows = text.split("\n").filter(Boolean);
      if (!rows.length) { if (skippedTail()) break; throw stopped(); }
      let prev = from - 1;
      for (const row of rows) {
        let b;
        try { b = JSON.parse(row); } catch { throw new PortalError(200, "bad_line", `${dataset}: a line after block ${prev} is cut off`); }
        const n = b?.header?.number;
        if (!Number.isInteger(n) || n <= prev || n > toBlock) throw new PortalError(200, "bad_block", `${dataset}: block ${n} after ${prev} (range ${fromBlock}-${toBlock})`);
        prev = n;
        out.push(b);
      }
      from = prev + 1;
    }
    return out;
  }

  async function blockAt(dataset, unixSeconds, { stop } = {}) {
    const res = await call(`${BASE}/${dataset}/timestamps/${Math.floor(unixSeconds)}/block`, {}, stop);
    const n = (await res.json().catch(() => null))?.block_number;
    if (!Number.isInteger(n)) throw new PortalError(res.status, "bad_block", `no block at ${unixSeconds} on ${dataset}`);
    return n;
  }

  return { stream, blockAt };
}
