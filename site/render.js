// Page rendering (pure: data in, HTML text out). app.js puts it on the page; the build's tests
// import it directly, so every rule here is checked without a browser.
import { EXAMPLE, monthlyCost, payoutResult, formProblem } from "./payout.js";
import { costChart } from "./chart.js";

export const LATE_MS = 36 * 3_600_000; // data is late 36 h after the end of its day

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const longDay = (day) => { const [y, m, d] = day.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
// $1.82 · $0.016 · $0.0012: enough digits to tell small fees apart. Near a band line, more
// digits, so the shown price never sits on the other side of the line from its band.
const LINES = [0.01, 1];
const side = (v) => LINES.map((l) => (v < l ? -1 : v > l ? 1 : 0)).join();
export function usd(x) {
  let d = x >= 1 ? 2 : x >= 0.01 ? 3 : x >= 0.0001 ? 4 : Math.max(4, 1 - Math.floor(Math.log10(x)));
  while (d < 8 && side(Number(x.toFixed(d))) !== side(x)) d++;
  return "$" + x.toFixed(d);
}
const count = (n) => n.toLocaleString("en-US");
// a monthly amount: $1,234.56 from $1 up; under $1 the digits of a fee
export const money = (x) => (x === 0 ? "$0" : x >= 1 ? "$" + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : usd(x));
// a share of the money sent: two digits that count, never 0% for a cost that is not 0
export function shareText(x) {
  const p = x * 100;
  if (p === 0) return "0%";
  return p < 0.001 ? "under 0.001%" : `${p.toLocaleString("en-US", { maximumSignificantDigits: 2 })}%`;
}
// payouts: whole numbers, or one decimal when the share splits a payout
const payouts = (n) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
// "est.": a new-wallet cost whose method is not proven yet, and anything using it
export const EST = `<span class="est" title="Estimate: the method for new wallets on this chain is not proven yet.">est.</span>`;

// ── chain and coin logos ──
// Local files only, listed here so the page never asks for a file that is not there (a test checks
// each one exists). Any other chain gets a tile with its first letter; any other coin, no logo.
export const CHAIN_LOGOS = {
  Ethereum: "ethereum", Base: "base", Arbitrum: "arbitrum", Solana: "solana",
  "BNB Chain": "bnb", Tron: "tron", Hyperliquid: "hyperliquid", Arc: "arc",
};
export const COIN_LOGOS = { USDT: "usdt", USDC: "usdc" };
export function coinLogo(coin) {
  const f = COIN_LOGOS[coin];
  return f ? `<img class="ci" src="assets/logos/coins/${f}.webp" alt="" width="14" height="14">` : "";
}
export function chainLogo(chain, cls = "lg") {
  const f = CHAIN_LOGOS[chain];
  if (f) return `<span class="${cls}" aria-hidden="true"><img src="assets/logos/chains/${f}.webp" alt="" width="20" height="20"></span>`;
  return `<span class="${cls} lt" aria-hidden="true">${esc(String(chain ?? "?").charAt(0).toUpperCase())}</span>`;
}
// A rail by name: its chain's logo and name, and its coin's logo in place of the word (#34). The
// coin's name stays for screen readers, search in the page and on hover; a coin without a logo
// shows its name.
const coinMark = (coin) => (COIN_LOGOS[coin] ? `<span class="coin" title="${esc(coin)}">${coinLogo(coin)}<span class="sr-only">${esc(coin)}</span></span>` : `<span class="coin">${esc(coin)}</span>`);
export const railLabel = (r, cls = "lg") => `<span class="rn">${chainLogo(r.chain, cls)}<span class="rt"><b>${esc(r.chain)}</b>${coinMark(r.coin)}</span></span>`;

// ── supply, the rail list and best tags ──
// $90.7B · $2.08B · $421M. A figure under $2 billion, the line for the rail list, never shows as $2.00B.
export function bigUsd(x) {
  if (x < 999.5e6) return `$${Math.round(x / 1e6)}M`;
  const d = x < 9.995e9 ? 2 : 1, b = x / 1e9;
  return `$${(b < 2 && Number(b.toFixed(d)) >= 2 ? 1.99 : b).toFixed(d)}B`;
}
function changeText(c) {
  if (c.notMeasured) return `${c.days ?? 30}-day change Not measured: ${c.notMeasured}`;
  const p = Math.abs(c.share) * 100;
  if (p < 0.05) return `under 0.1% in ${c.days} days`;
  return `${c.share > 0 ? "+" : "−"}${p.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% in ${c.days} days`;
}
// the 30-day change on the same line as the supply, in a closed row: "−1.7%", "under 0.1%"
function changeShort(c) {
  if (c.notMeasured) return `<small class="days">${c.days ?? 30}-day change Not measured</small>`;
  const p = Math.abs(c.share) * 100;
  if (p < 0.05) return `<span class="chg">under 0.1%</span>`;
  return `<span class="chg">${c.share > 0 ? "+" : "−"}${p.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</span>`;
}
function supplyCell(s, long = false) {
  if (!s) return notMeasured("Not in this data file.");
  if (s.notMeasured) return notMeasured(`${s.notMeasured}${s.last ? ` Last read: ${bigUsd(s.last.usd)} on ${longDay(s.last.day)}.` : ""}`);
  if (long) return `<b>${bigUsd(s.usd)}</b><small class="days">${esc(changeText(s.change))}</small>`;
  return `<span class="ce"><b>${bigUsd(s.usd)}</b>${changeShort(s.change)}</span>`;
}
// How much of all USDT and USDC the measured rails hold, in words (under the rule for the list).
export function holdText(data) {
  const h = data.hold;
  if (!h || h.notMeasured) return `Share of all USDT and USDC on the measured rails: Not measured. ${h?.notMeasured ?? "Not in this data file."}`;
  return `The ${h.rails} measured rail${h.rails === 1 ? " holds" : "s hold"} ${pct(h.share)} of all USDT and USDC: ${bigUsd(h.usd)} of ${bigUsd(h.total)} on ${longDay(h.day)}.`;
}
const TAGS = { cost: "Lowest", final: "Fastest", outages: "Fewest" };
const tag = (r, key) => (r.best?.includes(key) ? `<span class="tag">${TAGS[key]}</span>` : "");

// The date of the data for the top panel: late (amber) once the day ended over 36 h ago.
export function dataDate(data, now) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(data?.dataDay ?? "") ? Date.parse(`${data.dataDay}T00:00:00Z`) : NaN;
  if (!Number.isFinite(start)) return { text: "No data yet", late: false };
  const late = now - (start + 86_400_000) > LATE_MS;
  return { text: `Data for ${longDay(data.dataDay)}`, late };
}

export const notMeasured = (reason) => `<span class="nm-cell"><b>Not measured</b><small>${esc(reason)}</small></span>`;
// a band always carries its word, so it reads without colour. In the tables it is a button that
// shows the lines of its measure (bandTip, in the shared #band-tip box); the lines come from the
// data file (data.bands), which the build writes from the same values it gives the bands by.
export const BAND_MEASURES = {
  cost: { name: "Cost per transfer", lines: "cost" },
  final: { name: "Time until final", lines: "final" },
  outages: { name: "Outage minutes in 90 days", lines: "outages" },
  cctp: { name: "Time of a CCTP transfer", lines: "final", note: "CCTP times use the time-until-final lines." },
};
const BAND_ORDER = [["good", "Good"], ["middle", "Middle"], ["weak", "Weak"]];
export function bandChip(band, label, measure) {
  if (!measure) return `<span class="bd ${esc(band)}">${esc(label)}</span>`;
  const name = BAND_MEASURES[measure].name.toLowerCase();
  return `<button type="button" class="bd ${esc(band)}" data-band="${esc(measure)}" aria-expanded="false" aria-controls="band-tip" aria-label="${esc(label)}: show the band lines for ${esc(name)}">${esc(label)}</button>`;
}
// the lines of one measure, with the band of the cell that was opened marked
export function bandTip(bands, measure, band) {
  const m = BAND_MEASURES[measure];
  const lines = bands?.[m.lines];
  const body = !lines
    ? `<p class="bt-none">The band lines are not in this data file.</p>`
    : `<ul>${BAND_ORDER.map(([b, w]) => `<li class="${b}"${b === band ? ' aria-current="true"' : ""}>${bandChip(b, w)}<span>${esc(lines[b])}</span></li>`).join("")}</ul>${m.note ? `<p class="bt-note">${esc(m.note)}</p>` : ""}`;
  return `<p class="bt-h">${esc(m.name)}</p>${body}<a class="bt-more" href="methodology.html#bands">How the bands work</a>`;
}
// all band lines, for the methodology page
export function bandTable(bands) {
  const rows = Object.values(BAND_MEASURES).map((m) => {
    const lines = bands?.[m.lines];
    const cells = lines ? BAND_ORDER.map(([b]) => `<td>${esc(lines[b])}</td>`).join("") : `<td colspan="3">Not in this data file.</td>`;
    return `<tr><th scope="row">${esc(m.name)}</th>${cells}</tr>`;
  }).join("");
  return `<table class="band-table"><thead><tr><th scope="col">Measure</th>${BAND_ORDER.map(([b, w]) => `<th scope="col">${bandChip(b, w)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
}

// a share that is not 0 or 100 never shows as 0% or 100%
const pct = (x) => (x > 0 && x < 0.005 ? "under 1%" : x < 1 && x >= 0.995 ? "over 99%" : `${Math.round(x * 100)}%`);

// A rail whose last update failed keeps its last good figures and says how old they are. The
// note sits in the cost cell, so it shows on a phone too.
export const oldData = (r, dataDay) => (r.lastDay && dataDay && r.lastDay < dataDay ? `<small class="old">Data from ${longDay(r.lastDay)}</small>` : "");

// Only an exception is marked in the table (#34): a weak band shows its word, which opens the band
// lines; good and middle show none. The best value keeps its tag.
const weakChip = (band, label, measure) => (band === "weak" ? bandChip(band, label, measure) : "");
// A closed row is one line: the number, a weak band and the tag. A full price (Tron) has no band:
// most senders pay less (#30), so the cell says "Full price" and the share that paid less. A rail
// whose last update failed says how old its data is here, so it shows on a phone as well.
function costCell(r, dataDay) {
  const { cost } = r;
  if (cost.notMeasured) return notMeasured(cost.notMeasured) + oldData(r, dataDay);
  const fp = r.fullPrice ? `<small class="fp"><b>Full price</b> · ${paidLessShort(r)}</small>` : "";
  return `<span class="ce"><b>${usd(cost.usd)}</b>${weakChip(cost.band, cost.label, "cost")}${tag(r, "cost")}</span>${fp}${oldData(r, dataDay)}`;
}
// "92% of Tron transfers paid less with staked or rented energy"; unknown stays unknown
export function paidLess(r) {
  const f = r.fullPrice;
  if (!f) return "";
  return f.notMeasured ? "Senders with staked or rented energy pay less; the share that did was not measured" : `${pct(f.stakedShare)} of ${r.chain} transfers paid less with staked or rented energy`;
}
// the same in a few words for the row: "92% paid less"; the whole sentence for screen readers and on hover
function paidLessShort(r) {
  const full = paidLess(r), short = r.fullPrice.notMeasured ? "share paying less not measured" : `${pct(r.fullPrice.stakedShare)} paid less`;
  return `<span title="${esc(full)}" aria-hidden="true">${short}</span><span class="sr-only">: ${esc(full)}</span>`;
}

// The monthly cost bars share one ×10 scale (a log scale): from the power of 10 under the lowest
// cost to the one over the highest, so $2 and $11,000 both show. A line marks each power of 10.
export function costScale(values) {
  const v = values.filter((x) => Number.isFinite(x) && x > 0);
  if (!v.length) return null;
  const lo = Math.floor(Math.log10(Math.min(...v)));
  let hi = Math.ceil(Math.log10(Math.max(...v)));
  if (hi <= lo) hi = lo + 1;
  return { lo, hi };
}
export const barShare = (x, s) => (x > 0 ? Math.min(1, Math.max(0, (Math.log10(x) - s.lo) / (s.hi - s.lo))) : 0);
function costBar(m, s) {
  if (!s) return "";
  const ticks = Array.from({ length: s.hi - s.lo - 1 }, (_, i) => `<i style="left:${(((i + 1) / (s.hi - s.lo)) * 100).toFixed(2)}%"></i>`).join("");
  return `<span class="cb${m.est ? " est" : ""}" aria-hidden="true"><span style="width:${Math.max(2, barShare(m.usd, s) * 100).toFixed(1)}%"></span>${ticks}</span>`;
}

// The last 30 days of the daily cost per transfer as a small line, on the rail's own scale (its
// low to its high): the shape, not the level. A day without a figure is a gap, never 0.
export function trendCell(r, w = 30) {
  const d = Array.isArray(r.daily) ? r.daily.slice(-w) : [];
  const have = d.filter((x) => !x.gap);
  if (!have.length) return notMeasured(d.length ? `No day with a cost in the last ${d.length} days.` : "Not in this data file.");
  const lo = Math.min(...have.map((x) => x.usd)), hi = Math.max(...have.map((x) => x.usd));
  const at = (i) => `${(d.length === 1 ? 50 : (i / (d.length - 1)) * 100).toFixed(2)} ${(hi === lo ? 50 : 88 - ((d[i].usd - lo) / (hi - lo)) * 76).toFixed(2)}`;
  let line = "", dots = "", run = [];
  const end = () => { if (run.length === 1) dots += `M${at(run[0])}h0`; else if (run.length) line += `M${run.map(at).join("L")}`; run = []; };
  d.forEach((x, i) => { if (x.gap) end(); else run.push(i); });
  end();
  const last = d.findLastIndex((x) => !x.gap);
  const first = have[0], lastDay = have.at(-1), gaps = d.length - have.length;
  const said = have.length === 1
    ? `Daily cost per transfer, last ${d.length} days: only ${longDay(first.day)} has a figure, ${usd(first.usd)}.${gaps ? ` ${plural(gaps, "day")} without a figure.` : ""}`
    : `Daily cost per transfer, last ${d.length} days: ${usd(first.usd)} on ${longDay(first.day)}, ${usd(lastDay.usd)} on ${longDay(lastDay.day)}. Lowest ${usd(lo)}, highest ${usd(hi)}.${gaps ? ` ${plural(gaps, "day")} without a figure.` : ""}`;
  return `<svg class="tl" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="${esc(said)}"><path class="tl-l" d="${line}"/><path class="tl-d" d="${dots}"/><path class="tl-e" d="M${at(last)}h0"/></svg>`;
}

// On Tron, a short note in the monthly cost card: what the full price is, that the cost with staked
// or rented energy is not measured, and a link to the rest in the methodology (#31). The share that
// paid less is in the row; the card gives it only when the row cannot (no cost), or why it is unknown.
function fullPriceNote(r) {
  const f = r.fullPrice;
  const share = f.notMeasured ? ` ${esc(paidLess(r))}: ${esc(String(f.notMeasured).replace(/\.$/, ""))}.` : r.cost.notMeasured ? ` ${esc(paidLess(r))} (median of ${plural(f.days, "day")}).` : "";
  return `<p class="card-s fp-note"><b>Full price:</b> no staked or rented energy. The cost with it is not measured.${share} <a href="./methodology.html#tron">How?</a></p>`;
}
// how many days a 30-day median used
const medianDays = (x) => (x.days ? `<small class="days">median of ${x.days} day${x.days === 1 ? "" : "s"}</small>` : "");
const highCell = (high) => (high.notMeasured ? notMeasured(high.notMeasured) : `<b>${usd(high.usd)}</b>`);
// fee plus the rent for the receiver's new token account; no band (the bands are for the cost)
const newWalletCell = (nw) => (!nw || nw.notMeasured ? notMeasured(nw?.notMeasured ?? "Not in this data file.") : `<b>${usd(nw.usd)}</b>${nw.est ? ` ${EST}` : ""}`);
const transfersCell = (n, dataDay, noReader) => (n === null && noReader ? notMeasured("No reader for this rail.") : n === null ? notMeasured(dataDay ? `Not read on ${longDay(dataDay)}.` : "No day read yet.") : `${count(n)}`);

// ── speed and outages ──
// minutes with one decimal; a figure that is not 0 never shows as 0.0, and one under the 60-minute
// line never shows as 60.0
export function minutesText(m) {
  if (m === 0) return "0 min";
  const t = m > 0 && m < 0.05 ? 0.1 : m < 60 && Math.round(m * 10) / 10 >= 60 ? 59.9 : Math.round(m * 10) / 10;
  return `${t.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} min`;
}
export const secondsText = (s) => (s < 10 ? `${(Math.round(s * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })} s` : `${Math.round(s)} s`);
const plural = (n, w) => `${count(n)} ${w}${n === 1 ? "" : "s"}`;

// time until final: from the chain's rules, with its band; never a measurement
function finalCell(r) {
  const f = r.final;
  if (!f || f.notMeasured) return notMeasured(f?.notMeasured ?? "Not in this data file.");
  return `<span class="ce"><b>${esc(f.text)}</b>${weakChip(f.band, f.label, "final")}${tag(r, "final")}</span>`;
}

// outages over 90 days: "none in 90 days" in plain words, or the minutes and how many; the band
// (only with all 90 days read) shows only when weak. Until 90 days are read it says how many were.
function outageCell(r, outageDays = 90) {
  const o = r.outages;
  if (!o || o.notMeasured) return notMeasured(o?.notMeasured ?? "Not in this data file.");
  const w = o.days90;
  if (!w.daysRead) return notMeasured("No day read yet.");
  const read = w.daysRead === outageDays ? `in ${outageDays} days` : `on the ${w.daysRead} of ${outageDays} days read`;
  if (!w.minutes) return `<span class="none">none ${read}</span>`;
  return `<span class="ce"><b>${minutesText(w.minutes)}</b>${weakChip(w.band, w.label, "outages")}${tag(r, "outages")}</span><small class="days">${plural(w.count, "outage")}${w.daysRead === outageDays ? "" : `, ${read}`}</small>`;
}

const STRIP_WORDS = { clear: "no outage", outage: "outage", notRead: "not read" };
function outageStrip(o) {
  const read = o.strip.filter((d) => d.state !== "notRead").length, out = o.strip.filter((d) => d.state === "outage").length;
  const cells = o.strip.map((d) => `<span class="sd ${d.state}" title="${esc(longDay(d.day))}: ${d.state === "outage" ? esc(minutesText(d.minutes)) + " without new blocks" : STRIP_WORDS[d.state]}"></span>`).join("");
  return `<div class="strip-wrap"><p class="strip-h">Outages, last ${o.strip.length} days</p>
          <div class="strip" role="img" aria-label="Outages, last ${o.strip.length} days: ${read} read, ${out} with an outage, ${o.strip.length - read} not read">${cells}</div>
          <p class="strip-key"><span><i class="sd clear"></i>No outage</span><span><i class="sd outage"></i>Outage</span><span><i class="sd notRead"></i>Not read</span></p></div>`;
}
function outageList(o) {
  if (!o.days90.daysRead) return "";
  if (!o.list.length) return `<p class="out-none">No outage on the days read.</p>`;
  return `<table class="out-list"><caption>Outages in the last ${o.strip.length} days</caption><thead><tr><th scope="col">Date</th><th scope="col">Start</th><th scope="col" class="r">Length</th></tr></thead><tbody>${o.list.map((x) => `<tr><td>${esc(longDay(x.day))}</td><td>${esc(x.start)}</td><td class="r">${esc(minutesText(x.minutes))}</td></tr>`).join("")}</tbody></table>`;
}

// ── incidents from each chain's own status page (no band: each chain writes its own page) ──
// Titles come from the status pages: always escaped, shown as plain text. Links only ever go to
// https pages; the build already keeps them on the chain's own page.
const href = (u) => (/^https:\/\/[^\s"'<>]+$/.test(String(u)) ? esc(u) : null);
const host = (u) => { try { return new URL(u).host; } catch { return String(u); } };
// a page by its host; a place checked by its host and path, so two pages on one site differ
const short = (u) => { try { const x = new URL(u); return (x.host + x.pathname).replace(/\/$/, ""); } catch { return String(u); } };
const pageLink = (u, name = host) => (href(u) ? `<a href="${href(u)}" rel="noopener" target="_blank">${esc(name(u))}</a>` : esc(name(u)));
// The table's measure columns: header, words for screen readers, and the value sorted on
// (null = not measured, always last whichever way the column is sorted).
// A value may use the form (the monthly cost); the others ignore it.
export const SORTS = {
  monthly: { name: "your monthly cost", value: (r, form) => { const m = monthlyCost(r, form); return !m || m.notMeasured ? null : m.usd; } },
  cost: { name: "cost per transfer", value: (r) => (r.cost.notMeasured ? null : r.cost.usd) },
  newWallet: { name: "cost to a new wallet", value: (r) => (!r.newWallet || r.newWallet.notMeasured ? null : r.newWallet.usd) },
  // "over 15 min" sorts after "15 min"
  final: { name: "time until final", value: (r) => (!r.final || r.final.notMeasured ? null : r.final.seconds + (r.final.over ? 0.5 : 0)) },
  outages: { name: "outage minutes", value: (r) => (!r.outages || r.outages.notMeasured || !r.outages.days90.daysRead ? null : r.outages.days90.minutes) },
  supply: { name: "supply", value: (r) => r.supply?.usd ?? null },
};
// the table starts on the cost per transfer; the ranking above it is always by your monthly cost (#34)
export const DEFAULT_VIEW = { sort: "cost", dir: 1, coin: "all", open: null, form: EXAMPLE };
const COINS = ["USDT", "USDC"];

function viewRails(data, v) {
  const sort = SORTS[v.sort] ?? SORTS.cost, dir = v.dir === -1 ? -1 : 1;
  const page = new Map(data.rails.map((r, i) => [r.id, i]));
  return data.rails
    .filter((r) => !r.noReader && (!COINS.includes(v.coin) || r.coin === v.coin))
    .sort((a, b) => {
      const x = sort.value(a, v.form), y = sort.value(b, v.form);
      if (x === null || y === null) return x === y ? page.get(a.id) - page.get(b.id) : x === null ? 1 : -1;
      return (x - y) * dir || page.get(a.id) - page.get(b.id);
    });
}

// What a screen reader hears after a sort or a filter.
export function viewSay(data, view = {}) {
  const v = { ...DEFAULT_VIEW, ...view };
  const n = viewRails(data, v).length;
  const showing = COINS.includes(v.coin) ? `the ${n} ${v.coin} rail${n === 1 ? "" : "s"}` : `all ${n} rail${n === 1 ? "" : "s"}`;
  return `Sorted by ${(SORTS[v.sort] ?? SORTS.cost).name}, ${v.dir === -1 ? "highest" : "lowest"} first. Showing ${showing}.`;
}

const COLS = 7;
const detailValue = (x) => (x.notMeasured ? notMeasured(x.notMeasured) : usd(x.usd) + (x.est ? ` ${EST}` : "") + medianDays(x));
// ── a rail's panel (#31): three cards side by side, the same on every rail ──
// 1. Your monthly cost: one bar split between payouts to wallets that hold the coin and to new
//    wallets, the total in large type, the two amounts and the share of the money sent (#34).
// 2. Cost per transfer, last 90 days: the chart (chart.js), made for the open row only.
// 3. Reliability: time until final with a How? link to its rule in the methodology, how soon a
//    transfer shows up in a block (Arbitrum and Base), outages and incidents. A list opens on
//    demand (<details data-more>); which ones are open is kept in view.moreOpen.
// A phone hides some of the row's columns, so their figures are in a block (.pho) above the cards
// that shows at phone width only.
const cardOf = (r, key, title, body) => `<section class="rail-card" aria-labelledby="c-${esc(r.id)}-${key}"><h3 class="card-h" id="c-${esc(r.id)}-${key}">${title}</h3>${body}</section>`;
function monthCard(r, form) {
  const m = monthlyCost(r, form);
  let body;
  if (!m) body = `<span class="nm-cell"><b>No amount</b><small>Enter your payouts above.</small></span>`;
  else if (m.notMeasured) body = notMeasured(m.notMeasured);
  else {
    const all = m.existing.usd + m.fresh.usd;
    const held = all > 0 ? (m.existing.usd / all) * 100 : (m.existing.payouts / ((m.existing.payouts + m.fresh.payouts) || 1)) * 100;
    body = `<p class="card-big"><b>${money(m.usd)}</b>${m.est ? EST : ""}<span class="per">a month</span></p><span class="split" aria-hidden="true"><span class="sp-h" style="width:${held.toFixed(1)}%"></span><span class="sp-n" style="width:${(100 - held).toFixed(1)}%"></span></span>
          <dl class="card-dl"><dt><i class="sp-h"></i>${payouts(m.existing.payouts)} to wallets that hold ${esc(r.coin)}</dt><dd>${money(m.existing.usd)}</dd><dt><i class="sp-n"></i>${payouts(m.fresh.payouts)} to new wallets</dt><dd>${money(m.fresh.usd)}${m.est ? ` ${EST}` : ""}</dd></dl>
          <p class="card-s">${shareText(m.share)} of the money sent</p>`;
  }
  return cardOf(r, "cost", "Your monthly cost", body + (r.fullPrice ? fullPriceNote(r) : ""));
}
// the methodology's row for a chain's time until final: "final-bnb-chain"
export const finalAnchor = (chain) => `final-${String(chain).toLowerCase().replace(/\s+/g, "-")}`;
const more = (key, open, summary, body) => `<details class="more" data-more="${esc(key)}"${open ? " open" : ""}><summary>${summary}</summary>${body}</details>`;
function outagesValue(r, days, open) {
  const o = r.outages;
  if (!o || o.notMeasured) return notMeasured(o?.notMeasured ?? "Not in this data file.");
  const w = o.days90;
  if (!w.daysRead) return notMeasured(`No day read yet in the last ${days} days.`);
  const read = w.daysRead === days ? `in ${days} days` : `on the ${w.daysRead} of ${days} days read`;
  if (!o.list.length) return `none ${read}`;
  return more(`${r.id}:outages`, open, `${minutesText(w.minutes)}, ${plural(w.count, "outage")}${w.daysRead === days ? "" : ` ${read}`}`, outageStrip(o) + outageList(o));
}
function incidentTable(r, days) {
  const rows = r.list.map((i) => `<tr><td>${esc(longDay(i.day))}</td><td>${href(i.link) ? `<a href="${href(i.link)}" rel="noopener" target="_blank">${esc(i.title)}</a>` : esc(i.title)}</td></tr>`).join("");
  return `<table class="out-list inc-list"><caption>${plural(r.list.length, "incident")} on ${esc(host(r.page))} in the last ${days} days, read for ${esc(longDay(r.day))}</caption><thead><tr><th scope="col">Date</th><th scope="col">Incident</th></tr></thead><tbody>${rows}</tbody></table>`;
}
const sinceNote = (r, days) => (r.since ? `<small class="days">The feed lists incidents back to ${esc(longDay(r.since))} only; older ones in the ${days} days may be missing.</small>` : "");
function incidentsValue(r, days, open) {
  const inc = r.incidents, key = `${r.id}:incidents`;
  if (!inc || inc.notMeasured) return notMeasured(inc?.notMeasured ?? "Not in this data file.");
  // never a clean record: there is no page to read incidents from
  if (inc.noPage) return more(key, open, "No status page found: not a clean record", `<p>This chain has no official status page, so its incidents are not listed. Checked: ${inc.checked.map((u) => pageLink(u, short)).join(", ")}.</p>`);
  if (inc.notYet) return `Not read yet <small class="days">${pageLink(inc.page)} is read in the next daily update.</small>`;
  if (inc.notRead) {
    const when = inc.failedDay ? ` for ${esc(longDay(inc.failedDay))}` : "";
    const last = !inc.last ? "" : inc.last.list.length ? `<p>Last read for ${esc(longDay(inc.last.day))}:</p>${incidentTable({ ...inc.last, page: inc.page }, days)}${sinceNote(inc.last, days)}` : `<p>Last read for ${esc(longDay(inc.last.day))}: none.</p>`;
    return more(key, open, "Could not be read", `<p>${pageLink(inc.page)} could not be read${when}: ${esc(inc.notRead)}</p>${last}`);
  }
  if (!inc.list.length) return `none on ${pageLink(inc.page)}${sinceNote(inc, days)}`;
  return more(key, open, `${count(inc.list.length)} on ${esc(host(inc.page))}`, incidentTable(inc, days) + sinceNote(inc, days));
}
function reliabilityCard(r, data, moreOpen) {
  const f = r.final, bt = r.blockTime;
  const final = !f || f.notMeasured ? notMeasured(f?.notMeasured ?? "Not in this data file.") : `<b>${esc(f.text)}</b> <a href="./methodology.html#${finalAnchor(r.chain)}">How?</a>`;
  const block = !r.showsUp ? "" : `<dt>In a block</dt><dd>${bt && !bt.notMeasured ? `about ${esc(secondsText(bt.seconds))}` : notMeasured(bt?.notMeasured ?? "Not in this data file.")}</dd>`;
  const isOpen = (k) => moreOpen.includes(`${r.id}:${k}`);
  return cardOf(r, "rel", "Reliability", `<dl class="card-dl rel"><dt>Final</dt><dd>${final}</dd>${block}<dt>Outages</dt><dd>${outagesValue(r, data.outageDays ?? 90, isOpen("outages"))}</dd><dt>Incidents</dt><dd>${incidentsValue(r, data.incidentDays ?? 90, isOpen("incidents"))}</dd></dl>`);
}
const supplyLine = (r) => `<dt>Supply${r.supply?.day ? ` on ${longDay(r.supply.day)}` : ""}</dt><dd>${supplyCell(r.supply, true)}</dd>`;
function detail(r, data, { open: openId, form, figuresOpen, moreOpen = [] }) {
  const open = openId === r.id;
  const countName = data.dataDay ? `Transfers measured on ${longDay(data.dataDay)}` : "Transfers measured";
  // the columns a phone hides that no card has
  const pho = `<dl class="pho">
          <dt>To a new wallet</dt><dd>${detailValue(r.newWallet ?? { notMeasured: "Not in this data file." })}</dd>
          ${supplyLine(r)}
        </dl>`;
  // the high fee and the count are in the cost per transfer card (#34)
  const fees = `<dl class="card-dl"><dt>1 in 10 pay more than</dt><dd>${detailValue(r.high)}</dd><dt>${esc(countName)}</dt><dd>${transfersCell(r.transfers, data.dataDay)}</dd></dl>`;
  const days = Array.isArray(r.daily) && r.daily.length ? r.daily.length : 90;
  return `<tr class="detail" id="detail-${esc(r.id)}"${open ? "" : " hidden"}><td colspan="${COLS}">${pho}<div class="cards">${monthCard(r, form)}${cardOf(r, "trend", `Cost per transfer, last ${days} days`, (open ? costChart(r, { figuresOpen }) : "") + fees)}${reliabilityCard(r, data, moreOpen)}</div></td></tr>`;
}

// view = { sort: "cost" | "newWallet" | "final" | "outages" | "supply" (or "monthly", the ranking's order), dir: 1 | -1,
//   coin: "all" | "USDT" | "USDC", open: railId | null, form: the payout form (payout.js),
//   figuresOpen: the table under the daily cost chart is open,
//   moreOpen: the outage and incident lists open in a panel, as "railId:outages" / "railId:incidents" }. The chart is only made for the open row.
export function railsTable(data, view = {}) {
  const v = { ...DEFAULT_VIEW, ...view };
  const head = (key, label, note = "", cls = "") => {
    const on = v.sort === key, arrow = on ? (v.dir === -1 ? "↓" : "↑") : "↕";
    return `<th scope="col"${cls ? ` class="${cls}"` : ""}${on ? ` aria-sort="${v.dir === -1 ? "descending" : "ascending"}"` : ""}><button type="button" class="th-sort${on ? " on" : ""}" data-sort="${key}">${label}<span class="arr" aria-hidden="true">${arrow}</span>${note ? `<span class="th-note">${note}</span>` : ""}</button></th>`;
  };
  const list = viewRails(data, v);
  const empty = `<tr><td colspan="${COLS}" class="empty">No ${esc(v.coin)} rail is in the data.</td></tr>`;
  const rows = list.map((r) => {
    const open = v.open === r.id;
    return `<tr data-rail="${esc(r.id)}"${open ? ' class="open"' : ""}>
        <th scope="row"><button type="button" class="rail-open" data-open="${esc(r.id)}" aria-expanded="${open}" aria-controls="detail-${esc(r.id)}">${railLabel(r)}<span class="chev" aria-hidden="true">›</span></button></th>
        <td>${costCell(r, data.dataDay)}</td>
        <td class="hs tr">${trendCell(r, data.windowDays)}</td>
        <td class="q hs r">${newWalletCell(r.newWallet)}</td>
        <td>${finalCell(r)}</td>
        <td class="q hs">${outageCell(r, data.outageDays)}</td>
        <td class="q hs r">${supplyCell(r.supply)}</td>
      </tr>
      ${detail(r, data, v)}`;
  }).join("");
  return `<table class="rails">
      <caption class="sr-only">Stablecoin rails with the cost of one transfer and its trend over the last ${data.windowDays} days, the cost to a new wallet, the time until a payment is final, the minutes without new blocks and the supply. Column headers sort the table; a rail's name opens its details.</caption>
      <thead><tr>
        <th scope="col">Rail</th>
        ${head("cost", "Per transfer")}
        <th scope="col" class="hs">${data.windowDays}-day trend</th>
        ${head("newWallet", "To a new wallet", "", "hs r")}
        ${head("final", "Final in", "from chain rules")}
        ${head("outages", `Outages, ${data.outageDays ?? 90} days`, "", "hs")}
        ${head("supply", "Supply", "", "hs r")}
      </tr></thead>
      <tbody>${list.length ? rows : empty}</tbody>
    </table>`;
}

// The answer at the top (#34): every rail ranked by your monthly cost, lowest first, with its bar
// on the ×10 scale, the share of the money sent (on Tron, "Full price" and the share that paid
// less) and the time until final, amber and said as weak when weak. A rail without a monthly cost
// is last, with the reason and no rank. Rails without a reader are named under the list. A form
// with a problem shows only what to enter. The coin filter applies; the bars keep one scale.
export function rankList(data, view = {}) {
  const v = { ...DEFAULT_VIEW, ...view };
  const problem = formProblem(v.form);
  if (problem) return `<p class="res-problem"><b>No amount yet.</b> ${esc(problem)}</p>`;
  const list = viewRails(data, { ...v, sort: "monthly", dir: 1 });
  const values = data.rails.map((r) => SORTS.monthly.value(r, v.form));
  const scale = costScale(values);
  const low = Math.min(...list.map((r) => SORTS.monthly.value(r, v.form)).filter((x) => x !== null));
  let n = 0;
  const items = list.map((r) => {
    const m = monthlyCost(r, v.form), ok = m && !m.notMeasured, best = ok && m.usd === low;
    const say = ok && r.fullPrice && !r.cost.notMeasured ? `<b>Full price</b> · ${paidLessShort(r)}` : ok ? `${shareText(m.share)} of the money sent` : "";
    const value = ok
      ? `<span class="ce"><b>${money(m.usd)}</b>${m.est ? EST : ""}<span class="sr-only"> a month</span></span><small>${say}</small>`
      : notMeasured(m.notMeasured);
    const f = r.final, weak = f && !f.notMeasured && f.band === "weak";
    const fin = !f || f.notMeasured ? `<span class="rk-f nm"><span class="sr-only">Final in: </span>Not measured</span>` : `<span class="rk-f${weak ? " weak" : ""}"><span class="sr-only">Final in </span>${esc(f.text)}${weak ? '<span class="sr-only">, weak</span>' : ""}</span>`;
    return `<li class="rk${best ? " best" : ""}" data-rail="${esc(r.id)}"><span class="n">${ok ? ++n : ""}</span><span class="rk-r">${railLabel(r, "lg sm")}${best ? `<span class="tag">${TAGS.cost}</span>` : ""}</span>${ok ? costBar(m, scale) : '<span class="cb-none"></span>'}<span class="rk-v">${value}${oldData(r, data.dataDay)}</span>${fin}</li>`;
  }).join("");
  const body = list.length ? `<ol class="rank-l">${items}</ol>` : `<p class="empty">No ${esc(v.coin)} rail is in the data.</p>`;
  return body + unmeasuredLine(data, v);
}

// Above the table: all USDT and USDC split by rail. Each rail on the list is a part as wide as its
// supply, USDT and USDC in their own colour; a rail without a reader is grey; the rest of the supply
// (other chains) is an outline. A rail whose supply was not read has no part: the rest then says so.
// The coin filter dims the other coin. The line over the bar is holdText.
export function supplyBar(data, v = DEFAULT_VIEW) {
  const h = data.hold;
  const title = `<p class="sb-h">${esc(holdText(data))}</p>`;
  if (!h || h.notMeasured || !(h.total > 0)) return `<div class="sb">${title}</div>`;
  const known = data.rails.filter((r) => r.supply && !r.supply.notMeasured).sort((a, b) => b.supply.usd - a.supply.usd);
  const unread = data.rails.length - known.length;
  const rest = Math.max(0, h.total - known.reduce((x, r) => x + r.supply.usd, 0));
  const part = (cls, amount, name) => {
    const share = amount / h.total, said = `${name}: ${bigUsd(amount)}, ${pct(share)}`;
    return `<span class="sb-p ${cls}${share >= 0.07 ? " lb" : ""}${share >= 0.2 ? " lb2" : ""}" style="flex-grow:${(share * 1000).toFixed(2)}" title="${esc(said)}"><span class="sb-n">${esc(name)}</span><span class="sb-v">${bigUsd(amount)}</span></span>`;
  };
  const dim = (r) => (COINS.includes(v.coin) && r.coin !== v.coin ? " dim" : "");
  const restName = unread ? "Other chains and rails not read" : "Other chains";
  const parts = known.map((r) => part(`${r.noReader ? "nr" : r.coin.toLowerCase()}${dim(r)}`, r.supply.usd, `${r.chain} ${r.coin}`));
  if (rest > 0) parts.push(part(`rest${COINS.includes(v.coin) ? " dim" : ""}`, rest, restName));
  const said = known.map((r) => `${r.chain} ${r.coin} ${bigUsd(r.supply.usd)}${r.noReader ? " (not measured)" : ""}`).concat(rest > 0 ? [`${restName.toLowerCase()} ${bigUsd(rest)}`] : []).join(", ");
  return `<div class="sb">${title}<div class="sb-bar" role="img" aria-label="All USDT and USDC, ${bigUsd(h.total)}, by rail: ${esc(said)}.">${parts.join("")}</div>
      <p class="sb-key" aria-hidden="true"><span><i class="usdt"></i>USDT</span><span><i class="usdc"></i>USDC</span>${known.some((r) => r.noReader) ? `<span><i class="nr"></i>Not measured</span>` : ""}${rest > 0 ? `<span><i class="rest"></i>${esc(restName)}</span>` : ""}</p></div>`;
}

// Under the ranking: the rails on the list that have no reader, by name with their supply. "Why"
// shows each one's reason. (How much the measured rails hold is over the supply bar.)
// a round line in billions without decimals: $2B, not $2.00B
const lineUsd = (x) => (x >= 1e9 && x % 1e8 === 0 ? `$${x / 1e9}B` : bigUsd(x));
function unmeasuredLine(data, v) {
  const out = data.rails.filter((r) => r.noReader && (!COINS.includes(v.coin) || r.coin === v.coin));
  if (!out.length) return "";
  // A rail stays on the list until it is under the line for 30 days, so "over $2B" only when every
  // rail here is over it now (a supply not read is not known to be over it).
  const over = data.rule?.joinUsd && out.every((r) => r.supply && !r.supply.notMeasured && r.supply.usd >= data.rule.joinUsd);
  const line = over ? `Also over ${lineUsd(data.rule.joinUsd)} but not measured` : "Also on the list but not measured";
  const names = out.map((r) => `${chainLogo(r.chain, "lg sm")}${esc(r.chain)} ${coinMark(r.coin)} (${r.supply && !r.supply.notMeasured ? bigUsd(r.supply.usd) : "supply Not measured"})`).join(", ");
  const why = out.map((r) => `<li><b>${esc(r.chain)} ${coinMark(r.coin)}:</b> ${esc(r.noReader)}</li>`).join("");
  return `<div class="unm"><p>${line}: ${names}. <button type="button" class="why" data-why aria-expanded="${!!v.why}" aria-controls="unm-why">Why</button></p>
      <ul id="unm-why"${v.why ? "" : " hidden"}>${why}</ul></div>`;
}

// The answer at the top of the payout panel: the lowest and highest monthly cost with their
// rails, before the form. Rails whose monthly cost is Not measured are left out, and it says how
// many. A form with a problem shows no amount, only what to enter.
const railName = (r) => `${r.chain} ${r.coin}`;
const resultRails = (x) => `${x.rails.map((r) => esc(railName(r))).join(" and ")}${x.rails.some((r) => r.fullPrice) ? ", full price" : ""}`;
// the lowest: large, with its rail's logo
function lowestBlock(x) {
  const k = `<p class="sum-k">Lowest monthly cost</p>`;
  if (!x) return `<div class="res-top">${k}<p class="sum-big is-text">Not measured</p><small>No rail has a monthly cost for these payouts.</small></div>`;
  return `<div class="res-top">${k}<p class="sum-big">${money(x.cost.usd)}${x.cost.est ? EST : ""}<span class="per">a month</span></p>
          <p class="res-r">${x.rails.map((r) => chainLogo(r.chain, "lg sm")).join("")}<span>on ${resultRails(x)}</span></p><small>${shareText(x.cost.share)} of the money sent</small>${paidLessNote(x)}</div>`;
}
// the highest: one line under it
// on a full price, the share of senders that paid less (#30)
const paidLessNote = (x) => x.rails.filter((r) => r.fullPrice).map((r) => `<small class="fp">${esc(paidLess(r))}.</small>`).join("");
function highestLine(x) {
  if (!x) return `<p class="res-hi"><span class="res-k">Highest</span><span><b>Not measured</b> No rail has a monthly cost for these payouts.</span></p>`;
  return `<p class="res-hi"><span class="res-k">Highest</span><span><b>${money(x.cost.usd)}</b>${x.cost.est ? ` ${EST}` : ""} a month on ${resultRails(x)} <small>${shareText(x.cost.share)} of the money sent</small>${paidLessNote(x)}</span></p>`;
}
export function payoutPanel(data, form = EXAMPLE) {
  const res = payoutResult(data.rails, form);
  if (res.problem) return `<p class="res-problem"><b>No amount yet.</b> ${esc(res.problem)}</p>`;
  const sent = `<p class="res-sent">${payouts(form.count)} payout${form.count === 1 ? "" : "s"} of ${money(form.amount)}, ${form.newPct}% to new wallets: ${money(form.count * form.amount)} sent a month.</p>`;
  const left = res.leftOut ? `<p class="res-out">${res.leftOut} of ${res.total} rails left out: a cost they need is not measured.</p>` : "";
  return `${lowestBlock(res.lowest)}${highestLine(res.highest)}${left}${sent}`;
}

// One line under the top (#34): what the data covers. It follows "Data for [day]", so the count says
// "that day". Never a 0 for a figure that is not there.
export function metaLine(data) {
  const measured = data.rails.filter((r) => !r.cost.notMeasured);
  const days = Math.max(0, ...measured.map((r) => r.cost.days));
  const readable = data.rails.filter((r) => !r.noReader), counted = readable.filter((r) => r.transfers !== null);
  const sent = counted.reduce((s, r) => s + r.transfers, 0);
  const on = data.dataDay ? "that day" : "on the last day";
  return [
    measured.length ? `${measured.length} of ${data.rails.length} rails measured` : "rails measured: Not measured",
    !days ? "days in the median: Not measured" : days === data.windowDays ? `fees are ${days}-day medians in US dollars` : `fees are medians of up to ${days} of ${data.windowDays} days, in US dollars`,
    counted.length ? `${count(sent)} transfers measured ${on}${counted.length < readable.length ? `, ${counted.length} of ${readable.length} rails` : ""}` : `transfers measured ${on}: Not measured`,
    "read once a day at 03:17 UTC",
    "a rail is one coin on one chain",
  ].join(" · ");
}

// ── CCTP: moving USDC between chains (under the rails) ──
// Each route has a fast and a standard line. Its square in the grid shows the median times with
// their bands (on the time-until-final lines). An open route shows three cards (#32): Fast and
// Standard (median with band, 1 in 10 slower than the 90th percentile, fee) and Transfers (the
// share of the checked that was timed fast or standard as one bar, the counts, the delays). Under the
// minimum a line says "Too few to time".
export function feeText(share) {
  if (share === 0) return "No fee";
  const p = share * 100;
  return p < 0.001 ? "under 0.001%" : `${p.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}%`;
}
// "30 of the 50 checked (60%)"; with Circle's details not read, "30 timed transfers"
const ofChecked = (n, checked) => (checked ? `${count(n)} of the ${count(checked)} checked${n ? ` (${pct(n / checked)})` : ""}` : plural(n, "timed transfer"));
// one card per route card, the ids unique on the page (one route is open at a time)
const routeCard = (key, title, body) => `<section class="rail-card" aria-labelledby="rc-${key}"><h3 class="card-h" id="rc-${key}">${title}</h3>${body}</section>`;
// a line's card: the median time big with its band, then 1 in 10 slower than the 90th percentile and the fee
function lineCard(key, title, l, c, checked) {
  if (l.tooFew) return routeCard(key, title, `<p class="card-big nm"><b>Too few to time</b></p><p class="card-s">${ofChecked(l.timed, checked)}; ${c.minTimed} needed</p>`);
  const p90 = l.p90.notMeasured ? `Slowest 1 in 10: Not measured. Needs ${c.p90From} timed transfers` : `1 in 10 slower than ${esc(l.p90.text)}`;
  const fee = l.fee.notMeasured ? `Fee: Not measured. ${esc(l.fee.notMeasured)}` : l.fee.share === 0 ? "No fee" : `Fee ${esc(feeText(l.fee.share))}`;
  return routeCard(key, title, `<p class="card-big"><b>${esc(l.median.text)}</b>${bandChip(l.median.band, l.median.label, "cctp")}</p>
          <ul class="card-l"><li title="90th percentile">${p90}</li><li>${fee}</li></ul>`);
}
const width = (n, of) => `${((n / of) * 100).toFixed(1)}%`;
// the Transfers card: of the transfers checked with Circle, the share timed fast and standard as one
// bar (the rest were not timed); the delays are a line of their own, since a delayed transfer is
// also a fast or standard one. With Circle's details not read: no bar, the lines' timed counts.
function transfersCard(r, c, checked) {
  const read = r.fastShare.notMeasured ? `Transfers read: Not measured. ${esc(r.fastShare.notMeasured)}` : `${count(r.fastShare.sent)} read${r.days < c.days ? ` on ${r.days} of the ${c.days} days` : ""}`;
  let body;
  if (checked) {
    const f = r.fast.timed, st = r.standard.timed, rest = checked - f - st;
    body = `<span class="split" aria-hidden="true"><span class="sp-f" style="width:${width(f, checked)}"></span><span class="sp-s" style="width:${width(st, checked)}"></span></span>
          <dl class="card-dl"><dt><i class="sp-f"></i>Fast</dt><dd>${count(f)}${f ? ` (${pct(f / checked)})` : ""}</dd><dt><i class="sp-s"></i>Standard</dt><dd>${count(st)}${st ? ` (${pct(st / checked)})` : ""}</dd></dl>
          <p class="card-s">${read} · ${count(checked)} checked with Circle${rest > 0 ? `, ${count(rest)} not timed` : ""}</p>`;
  } else {
    body = `<dl class="card-dl"><dt>Fast</dt><dd>${count(r.fast.timed)} timed</dd><dt>Standard</dt><dd>${count(r.standard.timed)} timed</dd></dl>
          <p class="card-s">${read} · Checked with Circle: Not measured. ${esc(r.delayed?.notMeasured ?? "Not in this data file.")}</p>`;
  }
  return routeCard("transfers", `Transfers, last ${c.days} days`, `${body}<p class="card-s">Delayed: ${delayedText(r.delayed)} <a href="./methodology.html#cctp">How?</a></p>`);
}
// on the closed route only when it matters: 1% or more of the transfers were delayed
const delayedShort = (d) => (d && !d.notMeasured && d.delayed && d.share >= 0.01 ? `<small class="dl">${pct(d.share)} delayed</small>` : "");
// "6 of the 50 checked (12%): fee set too low for a fast transfer"; with more than one reason,
// each with its count. A reason this page does not know is shown as Circle gives it.
function delayedText(d) {
  if (!d || d.notMeasured) return `Not measured. ${esc(d?.notMeasured ?? "Not in this data file.")}`;
  const of = `${count(d.delayed)} of the ${count(d.checked)} checked`;
  if (!d.delayed) return of;
  const why = d.reasons.map((r) => `${r.asGiven ? `Circle's reason "${esc(r.text)}"` : esc(r.text)}${d.reasons.length > 1 ? ` (${count(r.count)})` : ""}`);
  return `${of} (${pct(d.share)}): ${why.join(", ")}`;
}
// rounded down: the capacity never looks larger than it was
const usdcText = (x) => (x >= 1e6 ? `${(Math.floor(x / 1e5) / 10).toLocaleString("en-US", { minimumFractionDigits: 1 })} million USDC` : `${count(Math.floor(x))} USDC`);
// one chip over the grid; what the figure means is on hover and for screen readers
function capacityNote(cap) {
  const what = "This is how much USDC Circle can still send as fast transfers, for all chains together. It changes during the day. A fast transfer larger than this may not fit.";
  let text;
  if (cap && !cap.notMeasured) text = `<b>${cap.usdc < 1 ? "None left" : usdcText(cap.usdc)}</b> · read ${longDay(cap.day)}, ${esc(cap.at.slice(11, 16))} UTC`;
  else text = `<b>Not measured</b> · ${cap?.day ? `not read on ${longDay(cap.day)}` : "not in this data file"}${cap?.last ? ` · last read ${usdcText(cap.last.usdc)} on ${longDay(cap.last.day)}` : ""}`;
  return `<p class="cctp-cap"><span class="cap-chip" title="${what}">Fast capacity ${text}<span class="sr-only">. ${what}</span></span></p>`;
}
function sourceNote(s) {
  if (s.notMeasured) return `<li><b>From ${esc(s.chain)}:</b> Not measured. ${esc(s.notMeasured)}</li>`;
  return `<li><b>From ${esc(s.chain)}</b> (${plural(s.days, "day")} read, ${esc(s.read)}): ${plural(s.burns.routes, "transfer")} on these routes and ${count(s.burns.other)} to other chains, which are counted but not timed. Of ${count(s.chosen)} chosen, ${count(s.timed)} were timed; ${count(s.notTimed.notArrived)} had not arrived and ${count(s.notTimed.notReadable)} could not be read, so they are left out, never counted as zero.</li>`;
}
// How the routes' transfers were chosen, per chain: on the methodology page (methodology.js).
export function cctpSources(data) {
  const c = data.cctp;
  if (!c?.sources?.length) return `<p>${notMeasured("The data file has no CCTP routes yet.")}</p>`;
  return `<ul class="cctp-notes">${c.sources.map(sourceNote).join("")}</ul>`;
}
// A route's square in the grid: the fast median time with its band (colour and word), then the
// standard time with its band. The square is a button that opens the route's figures under the grid,
// so the bands in it are words, not buttons; the figures' bands are buttons.
function routeSquare(r, i, on, c) {
  const name = `<span class="sr-only">${esc(r.from)} to ${esc(r.to)}: </span>`;
  const band = r.notMeasured || r.fast.tooFew ? "none" : r.fast.median.band;
  const attrs = `type="button" class="sq ${band}${on ? " on" : ""}" data-route="${i}" aria-expanded="${on}" aria-controls="route-detail"`;
  if (r.notMeasured) return `<button ${attrs}>${name}<b class="sq-t nm">Not measured</b></button>`;
  const fast = r.fast.tooFew ? `<b class="sq-t few">Too few to time</b>` : `<span class="sq-f"><span class="sr-only">Fast </span><b class="sq-t">${esc(r.fast.median.text)}</b>${bandChip(r.fast.median.band, r.fast.median.label)}</span>`;
  const std = `<small class="sq-s">Standard ${r.standard.tooFew ? "too few to time" : `${esc(r.standard.median.text)} ${bandChip(r.standard.median.band, r.standard.median.label)}`}</small>`;
  const old = r.lastDay && c.end && r.lastDay < c.end ? `<small class="old">Data from ${longDay(r.lastDay)}</small>` : "";
  return `<button ${attrs}>${name}${fast}${std}${delayedShort(r.delayed)}${old}</button>`;
}
// The figures of the route that is open, under the grid.
function routeDetail(r, c) {
  if (!r) return `<div class="rd" id="route-detail" hidden></div>`;
  const h = `<p class="rd-h">${chainLogo(r.from, "lg sm")}<b>${esc(r.from)}</b> to ${chainLogo(r.to, "lg sm")}<b>${esc(r.to)}</b></p>`;
  if (r.notMeasured) return `<div class="rd" id="route-detail" role="region" aria-label="${esc(r.from)} to ${esc(r.to)}">${h}${notMeasured(r.notMeasured)}</div>`;
  const checked = r.delayed && !r.delayed.notMeasured ? r.delayed.checked : null;
  return `<div class="rd" id="route-detail" role="region" aria-label="${esc(r.from)} to ${esc(r.to)}">${h}
      <div class="cards">${lineCard("fast", "Fast", r.fast, c, checked)}${lineCard("standard", "Standard", r.standard, c, checked)}${transfersCard(r, c, checked)}</div></div>`;
}
// The routes as a grid: from-chain down the side, to-chain across the top; a chain to itself is an
// empty square. open: the index of the route whose figures show under the grid, or null.
export function cctpSection(data, open = null) {
  const c = data.cctp;
  if (!c) return `<p class="state">${notMeasured("The data file has no CCTP routes yet.")}</p>`;
  const chains = [...new Set(c.routes.flatMap((r) => [r.from, r.to]))];
  const at = new Map(c.routes.map((r, i) => [`${r.from}\n${r.to}`, i]));
  const ch = (x) => `<span class="ch">${chainLogo(x, "lg sm")}<span>${esc(x)}</span></span>`;
  const rows = chains.map((from) => `<tr><th scope="row">${ch(from)}</th>${chains.map((to) => {
    if (from === to) return `<td class="same"><span class="sr-only">Same chain</span></td>`;
    const i = at.get(`${from}\n${to}`);
    return i === undefined ? `<td><span class="sq none"><span class="sr-only">${esc(from)} to ${esc(to)}: </span><b class="sq-t nm">Not measured</b></span></td>` : `<td>${routeSquare(c.routes[i], i, i === open, c)}</td>`;
  }).join("")}</tr>`).join("");
  return `${capacityNote(c.capacity)}
    <div class="grid-wrap"><table class="cctp-grid">
      <caption class="sr-only">USDC moved by CCTP on ${c.routes.length} routes over the last ${c.days} days. Rows are the chain it was sent from, columns the chain it went to. Each route gives the median time of fast and standard transfers with its band; a route opens its transfers read and checked with Circle, 90th percentiles, fees and delays under the table.</caption>
      <thead><tr><td class="corner"><span aria-hidden="true">to →<br>from ↓</span></td>${chains.map((x) => `<th scope="col">${ch(x)}</th>`).join("")}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    ${routeDetail(open === null ? null : c.routes[open], c)}`;
}
