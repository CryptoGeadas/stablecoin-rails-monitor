// SQD Portal client (portal.sqd.dev, free and public, no key).
//
//   const portal = createPortal({ fetchImpl?, sleep?, now?, maxRetries? = 12, minGapMs? = 550 })
//   portal.stream(dataset, query, fromBlock, toBlock, { maxMissingTail? = 0 }) → every block of the range
//     the Portal sends, in order. maxMissingTail is for chains that skip slots (Solana): the range
//     may then end up to that many blocks before toBlock, after at least one block, when the Portal
//     has nothing more (those slots were skipped). Every other early stop is still an error.
//   portal.blockAt(dataset, unixSeconds) → the first block at or after that time
//
// Rules:
//   • One response is one batch, not the whole range: ask again from the last block + 1.
//     The Portal always sends the first and last block of a range, so a read that is complete
//     ends exactly on toBlock. Anything else (204, an empty answer, a cut-off line, blocks out
//     of order) is an error, never a short result.
//   • Overloaded and unavailable answers (429, 502, 503, 504, 529) and dropped connections are
//     retried after the Retry-After the Portal asks for (else a growing wait), up to maxRetries.
//     Any other error stops at once.
//   • All calls of one client share one limit: one request every minGapMs, so under 20 in 10 s.

const BASE = "https://portal.sqd.dev/datasets";
const RETRY = new Set([429, 502, 503, 504, 529]);
const MAX_WAIT_S = 120;
const TIMEOUT_MS = 120_000;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class PortalError extends Error {
  constructor(status, code, message) {
    super(`SQD Portal ${status} ${code}: ${message}`);
    this.status = status;
    this.code = code;
  }
}

export function createPortal({ fetchImpl = fetch, sleep = realSleep, now = Date.now, maxRetries = 12, minGapMs = 550 } = {}) {
  let nextSlot = 0;
  async function slot() {
    const at = Math.max(now(), nextSlot);
    nextSlot = at + minGapMs;
    if (at > now()) await sleep(at - now());
  }

  async function call(url, init = {}) {
    for (let tries = 0; ; tries++) {
      await slot();
      let res;
      try {
        res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (e) {
        if (tries >= maxRetries) throw new PortalError(0, "network_error", `${e.message} (${url})`);
        await sleep(2000 * (tries + 1));
        continue;
      }
      if (res.ok || res.status === 204) return res;
      let code = `http_${res.status}`, message = "";
      try { const j = await res.json(); code = j?.error?.code ?? code; message = j?.error?.message ?? ""; } catch { /* not the error envelope */ }
      if (!RETRY.has(res.status) || tries >= maxRetries) throw new PortalError(res.status, code, `${message || res.statusText || "no message"} (${url})`);
      const ra = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(ra) && ra > 0 ? 1000 * Math.min(ra, MAX_WAIT_S) : 2000 * (tries + 1));
    }
  }

  async function stream(dataset, query, fromBlock, toBlock, { maxMissingTail = 0 } = {}) {
    const out = [];
    let from = fromBlock;
    while (from <= toBlock) {
      const res = await call(`${BASE}/${dataset}/stream`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...query, fromBlock: from, toBlock }),
      });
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

  async function blockAt(dataset, unixSeconds) {
    const res = await call(`${BASE}/${dataset}/timestamps/${Math.floor(unixSeconds)}/block`);
    const n = (await res.json().catch(() => null))?.block_number;
    if (!Number.isInteger(n)) throw new PortalError(res.status, "bad_block", `no block at ${unixSeconds} on ${dataset}`);
    return n;
  }

  return { stream, blockAt };
}
