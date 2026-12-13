// Incidents reader: the incidents each chain lists on its own status page, for the last
// INCIDENT_DAYS days. Incidents have no band: each chain writes its own page.
//
//   STATUS_PAGES[chain] → { page, feed, kind: "statuspage" | "instatus", ... }
//                       or { none: true, checked: [url] }: no official status page found
//   parseIncidents(cfg, text, day) → { page, incidents: [{ day, title, link }], since? }
//     incidents: newest first, those that started in the INCIDENT_DAYS days up to `day`.
//     since: the day of the oldest incident in the feed, when that is inside the window: the
//       feed lists only its latest incidents, so older ones in the window may be missing.
//     Left out: planned maintenance, and incidents only about test networks (or, on a page that
//       covers other chains too, only about those).
//     Titles are plain text (XML entities decoded); the page escapes them. A link is always
//     on the chain's own page.
//   Throws when the text is not the feed it should be: a failed read, never an empty list.

export const INCIDENT_DAYS = 90;

const TEST_NETS = /\b(sepolia|testnet|test net|devnet|goerli|holesky|hoodi)\b/i;

// Only official pages run by the chain's own team or foundation count. Checked 2026-12-13.
export const STATUS_PAGES = {
  // linked from base.org
  Base: { page: "https://status.base.org", feed: "https://status.base.org/api/v2/incidents.json", kind: "statuspage", ours: /\bmainnet\b/i },
  // Solana's status page, read in the go/no-go test
  Solana: { page: "https://status.solana.com", feed: "https://status.solana.com/api/v2/incidents.json", kind: "statuspage", ours: /\bmainnet\b/i },
  // No official status page found: the chain has no central team that runs one, or its team
  // does not publish one. Third-party trackers do not count.
  Ethereum: { none: true, checked: ["https://ethereum.org/en/", "https://ethereum.org/en/developers/docs/"] },
  "BNB Chain": { none: true, checked: ["https://www.bnbchain.org/en", "https://docs.bnbchain.org/"] },
  Tron: { none: true, checked: ["https://tron.network/", "https://developers.tron.network/"] },
  // linked from docs.arbitrum.io; the page also covers Arbitrum Nova (also a mainnet, but a
  // different chain), so only ARB1 / Arbitrum One counts as ours
  Arbitrum: { page: "https://status.arbitrum.io", feed: "https://status.arbitrum.io/history.atom", kind: "instatus", ours: /\bARB1\b|arbitrum one/i, others: /\bnova\b/i },
};

const dayOf = (t) => new Date(typeof t === "number" ? t : Date.parse(t)).toISOString().slice(0, 10);
const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const bad = (why) => { throw new Error(`the status page answer ${why}`); };
const okTime = (t) => typeof t === "string" && Number.isFinite(Date.parse(t));

function statuspage(cfg, text) {
  let d;
  try { d = JSON.parse(text); } catch { bad("is not JSON"); }
  if (!Array.isArray(d?.incidents)) bad("has no incident list");
  return d.incidents.map((i) => {
    if (typeof i?.id !== "string" || !i.id || typeof i.name !== "string" || !okTime(i.started_at ?? i.created_at)) bad(`has an incident without an id, title or start time: ${JSON.stringify(i).slice(0, 120)}`);
    return {
    start: i.started_at ?? i.created_at,
    title: i.name,
    link: `${cfg.page}/incidents/${encodeURIComponent(i.id)}`,
    planned: i.impact === "maintenance" || i.scheduled_for != null,
    names: [i.name, ...(i.components ?? []).map((c) => String(c?.name ?? ""))],
    };
  });
}

// XML text to plain text: entities decoded once, CDATA unwrapped; markup in it stays as text
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const xmlText = (s) => s.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== "#") return ENT[e.toLowerCase()] ?? m;
  const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`)); return m ? xmlText(m[1]) : null; };

// Instatus Atom feed (history.atom): one entry per incident or maintenance
function instatus(cfg, text) {
  if (!/<feed[\s>]/.test(text)) bad("is not an Atom feed");
  const entries = [...text.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/g)];
  // an entry tag the parser does not know (a prefix, say) is a failed read, never an empty list
  if (entries.length !== (text.match(/<(?:[\w-]+:)?entry[\s>]/g) ?? []).length) bad("has entries that could not be read");
  return entries.map(([, e]) => {
    const id = tag(e, "id") ?? "", title = tag(e, "title"), start = tag(e, "published");
    if (!/[:/](Incident|Maintenance)\//.test(id) || title === null || !okTime(start)) bad(`has an entry without a type, title or start time: ${e.slice(0, 120)}`);
    // the alternate link, whatever the order of its attributes
    const link = [...e.matchAll(/<link\s[^>]*>/g)].map(([l]) => l).find((l) => /\srel="alternate"/.test(l)) ?? "";
    const href = xmlText(link.match(/\shref="([^"]*)"/)?.[1] ?? "");
    const components = (tag(e, "content") ?? "").match(/Affected Components:<\/strong>([^<]*)/)?.[1] ?? "";
    return { start, title, link: href, planned: /[:/]Maintenance\//.test(id), names: [title, ...components.split(",").map((c) => c.trim()).filter(Boolean)] };
  });
}

// left out: something names a test network (or, on a page that covers other chains, one of
// those) and nothing names the chain's own network
const notOurs = (cfg, n) => TEST_NETS.test(n) || (cfg.others?.test(n) ?? false);
const testOnly = (cfg, names) => names.some((n) => notOurs(cfg, n)) && !names.some((n) => cfg.ours.test(n));
// a link is always on the chain's own page; anything else becomes the page itself
const ownLink = (cfg, link) => (link.startsWith(`${cfg.page}/`) && /^[A-Za-z0-9/_-]+$/.test(link.slice(cfg.page.length + 1)) ? link : cfg.page);
const READ = { statuspage, instatus };

export function parseIncidents(cfg, text, day) {
  const all = READ[cfg.kind](cfg, text);
  const from = shift(day, -(INCIDENT_DAYS - 1));
  const incidents = all
    .filter((i) => !i.planned && !testOnly(cfg, i.names))
    .map((i) => ({ day: dayOf(i.start), title: i.title.trim(), link: ownLink(cfg, i.link), start: Date.parse(i.start) }))
    .filter((i) => i.day >= from && i.day <= day)
    .sort((a, b) => b.start - a.start)
    .map(({ day, title, link }) => ({ day, title, link }));
  const upTo = all.filter((i) => dayOf(i.start) <= day); // a newer entry says nothing about the window
  const oldest = upTo.length ? dayOf(Math.min(...upTo.map((i) => Date.parse(i.start)))) : null;
  const since = oldest && oldest > from ? oldest : undefined;
  return { page: cfg.page, incidents, ...(since ? { since } : {}) };
}

// Reads a chain's feed, with a short timeout and one more try, and parses it.
//   readStatusPage(cfg, day, { fetchImpl, timeoutMs, wait }) → parseIncidents(...)
// Throws with the reason when it cannot: the caller shows "could not be read", never a clean record.
export const FEED_TIMEOUT_MS = 15_000;
export async function readStatusPage(cfg, day, { fetchImpl = fetch, timeoutMs = FEED_TIMEOUT_MS, wait = 2_000 } = {}) {
  if (cfg.none) throw new Error("this chain has no status page to read");
  let last;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1 && wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetchImpl(cfg.feed, { headers: { "user-agent": "stablecoin-rails-monitor" }, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      return parseIncidents(cfg, text, day); // a wrong answer is not tried again: it would be the same
    } catch (e) {
      if (e.name === "TimeoutError") last = new Error(`timed out after ${timeoutMs / 1000} s`);
      else if (/^the status page answer/.test(e.message)) throw e;
      else last = e;
    }
  }
  throw new Error(`${cfg.feed}: ${last.message}`);
}

// ── the incidents file (history/incidents.json): the last read of each chain's feed ──
//   { [chain]: { day?, page, incidents?, since?, failed?: { day, reason } } }
//   day/incidents/since: the last good read (for the day the job built); failed: a read after
//   it that did not work. A failed read keeps the last good list, shown apart from a fresh one.
//
//   recordRead(store, chain, day, result) / recordFailure(store, chain, day, reason) → new store
//   needsRead(store, chain, day) → true until the chain has a good read for `day` or later, so
//     the second slot reads a feed again only when the first slot's read failed; never for a
//     day before a later read or failure (a run by hand for an old day leaves it alone)
//   checkIncidents(store) → throws on a broken file
//   incidentsOf(chain, store) → the page's view (see publish.mjs)
//   mergeIncidents(base, ours) → per chain, the later of the two; on the same day a good read
//     wins over a failure, else ours
//   readIncidentsFile(path) → the store; entries of a chain whose status page in STATUS_PAGES
//     changed (gone, none, or a new page) are dropped with a warning, so the chain is read again
//     and the rest of the job is not stopped. A broken file still throws.

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (d) => typeof d === "string" && DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));

export const recordRead = (store, chain, day, { page, incidents, since }) => ({ ...store, [chain]: { day, page, incidents, ...(since ? { since } : {}) } });
export function recordFailure(store, chain, day, reason) {
  const { failed, ...last } = store[chain] ?? { page: STATUS_PAGES[chain]?.page };
  return { ...store, [chain]: { ...last, failed: { day, reason: String(reason) } } };
}
export const needsRead = (store, chain, day) => !(store[chain]?.day >= day) && !(store[chain]?.failed?.day > day);

export function checkIncidents(store) {
  const fail = (chain, why) => { throw new Error(`incidents file (${chain}): ${why}`); };
  if (!store || typeof store !== "object" || Array.isArray(store)) throw new Error("incidents file: not an object");
  for (const [chain, e] of Object.entries(store)) {
    const cfg = STATUS_PAGES[chain];
    if (!cfg || cfg.none) fail(chain, "not a chain with a status page");
    if (e.page !== cfg.page) fail(chain, `page ${e.page} is not ${cfg.page}`);
    if (e.day === undefined && !e.failed) fail(chain, "neither a read nor a failure");
    if (e.day !== undefined) {
      if (!isDay(e.day)) fail(chain, `bad day ${e.day}`);
      if (!Array.isArray(e.incidents)) fail(chain, "no incident list");
      for (const i of e.incidents) {
        if (!isDay(i?.day) || typeof i.title !== "string" || typeof i.link !== "string" || ownLink(cfg, i.link) !== i.link) fail(chain, `bad incident ${JSON.stringify(i)}`);
      }
      if (e.since !== undefined && !isDay(e.since)) fail(chain, `bad since ${e.since}`);
    }
    if (e.failed && (!isDay(e.failed.day) || typeof e.failed.reason !== "string" || !e.failed.reason)) fail(chain, `bad failure ${JSON.stringify(e.failed)}`);
  }
  return store;
}

export function incidentsOf(chain, store) {
  const cfg = STATUS_PAGES[chain];
  if (!cfg) return { notMeasured: "Status pages for this chain are not checked yet." };
  if (cfg.none) return { noPage: true, checked: cfg.checked };
  const e = store[chain];
  if (!e) return { page: cfg.page, notYet: true };
  const good = e.day !== undefined ? { day: e.day, list: e.incidents.map(({ day, title, link }) => ({ day, title, link })), ...(e.since ? { since: e.since } : {}) } : null;
  if (e.failed) return { page: cfg.page, notRead: e.failed.reason, failedDay: e.failed.day, ...(good ? { last: good } : {}) };
  return { page: cfg.page, ...good };
}

// "day:1" for a good read, "day:0" for a failure on that day: a good read wins a same-day tie
const rank = (e) => [e?.day && `${e.day}:1`, e?.failed?.day && `${e.failed.day}:0`].filter(Boolean).sort().at(-1) ?? "";
export function mergeIncidents(base, ours) {
  const out = { ...base };
  for (const [chain, e] of Object.entries(ours)) if (!out[chain] || rank(e) >= rank(out[chain])) out[chain] = e;
  return out;
}

// the file itself: a missing file is empty; written in one step, like the history
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
export async function readIncidentsFile(path, log = console) {
  let text;
  try { text = await readFile(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return {}; throw e; }
  try {
    const store = JSON.parse(text);
    if (store && typeof store === "object" && !Array.isArray(store)) {
      for (const [chain, e] of Object.entries(store)) {
        const cfg = STATUS_PAGES[chain];
        if (!cfg || cfg.none || e?.page !== cfg.page) {
          log.warn?.(`::warning::${path}: ${chain}: its status page changed (${e?.page} is not ${cfg?.page ?? "listed"}); its incidents are read again`);
          delete store[chain];
        }
      }
    }
    return checkIncidents(store);
  } catch (e) { throw new Error(`${path}: ${e.message}`); }
}
export async function writeIncidentsFile(path, store) {
  checkIncidents(store);
  const sorted = Object.fromEntries(Object.keys(store).sort().map((k) => [k, store[k]]));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify(sorted, null, 1) + "\n");
  await rename(`${path}.tmp`, path);
}
