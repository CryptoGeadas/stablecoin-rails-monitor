// Page rendering (pure: data in, HTML text out). app.js puts it on the page; the build's tests
// import it directly, so every rule here is checked without a browser.
import { EXAMPLE, monthlyCost, payoutResult } from "./payout.js";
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
function supplyCell(s) {
  if (!s) return notMeasured("Not in this data file.");
  if (s.notMeasured) return notMeasured(`${s.notMeasured}${s.last ? ` Last read: ${bigUsd(s.last.usd)} on ${longDay(s.last.day)}.` : ""}`);
  return `<b>${bigUsd(s.usd)}</b><small class="days">${esc(changeText(s.change))}</small>`;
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

// A closed row says a median's days only when they differ from the window, which the text above
// the table says once ("30-day medians"); the opened row always says them.
const fewerDays = (x, w) => (x.days && x.days !== w ? `<small class="days">${x.days} of ${w} days</small>` : "");
function costCell(r, w) {
  const { cost } = r;
  if (cost.notMeasured) return notMeasured(cost.notMeasured);
  return `<span class="ce"><b>${usd(cost.usd)}</b>${bandChip(cost.band, cost.label, "cost")}${tag(r, "cost")}</span>${fewerDays(cost, w)}`;
}

// Your monthly cost (no band). On Tron, "Full price" and the staked or rented share sit directly
// under it, with the row closed. At phone width the cost per transfer and its band show under it
// too (.ph), because that column is hidden there. A rail whose last update failed says how old
// its data is here, so it shows on a phone as well.
function monthlyCell(r, form, dataDay) {
  const m = monthlyCost(r, form);
  const fp = r.fullPrice && !r.cost.notMeasured ? `<small class="fp"><b>Full price</b></small>` : ""; // no figure, so no "Full price" next to it
  const per = r.cost.notMeasured ? `<small class="ph">Cost per transfer: Not measured</small>` : `<span class="ph ce"><small>${usd(r.cost.usd)} per transfer</small>${bandChip(r.cost.band, r.cost.label, "cost")}${tag(r, "cost")}</span>`;
  const main = !m
    ? `<span class="nm-cell"><b>No amount</b><small>Enter your payouts above.</small></span>`
    : m.notMeasured ? notMeasured(r.noReader ?? m.notMeasured) // why the whole rail is missing comes first
      : `<span class="ce"><b>${money(m.usd)}</b>${m.est ? EST : ""}</span>`;
  const share = m && !m.notMeasured ? `<small>${shareText(m.share)} of the money sent</small>` : "";
  return `${main}${fp}${share}${per}${oldData(r, dataDay)}`;
}

// Lines for a rail's detail: what its figures mean and what is not measured.
export function railNotes(r) {
  if (!r.fullPrice) return [];
  const share = r.fullPrice.notMeasured ? `The share of transfers that used staked or rented energy was not measured: ${r.fullPrice.notMeasured}` : `${pct(r.fullPrice.stakedShare)} of transfers used staked or rented energy and paid less (median of ${r.fullPrice.days} day${r.fullPrice.days === 1 ? "" : "s"}).`;
  return [
    "Full price: the cost when the sender has no staked or rented energy and pays all of it in TRX (the burn price).",
    share,
    "The cost with staked or rented energy is not measured: it depends on what each sender paid for it.",
  ];
}
const notes = (r) => { const n = railNotes(r); return n.length ? `<ul class="notes">${n.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""; };
// how many days a 30-day median used
const medianDays = (x) => (x.days ? `<small class="days">median of ${x.days} day${x.days === 1 ? "" : "s"}</small>` : "");
const highCell = (high, w) => (high.notMeasured ? notMeasured(high.notMeasured) : `<b>${usd(high.usd)}</b>${fewerDays(high, w)}`);
// fee plus the rent for the receiver's new token account; no band (the bands are for the cost)
const newWalletCell = (nw, w) => (!nw || nw.notMeasured ? notMeasured(nw?.notMeasured ?? "Not in this data file.") : `<b>${usd(nw.usd)}</b>${nw.est ? ` ${EST}` : ""}${fewerDays(nw, w)}`);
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
  return `<span class="ce"><b>${esc(f.text)}</b>${bandChip(f.band, f.label, "final")}${tag(r, "final")}</span>`;
}

// outages over 90 days: the band only with all 90 days read; until then minutes and days read
function outageCell(r, outageDays = 90) {
  const o = r.outages;
  if (!o || o.notMeasured) return notMeasured(o?.notMeasured ?? "Not in this data file.");
  const w = o.days90;
  if (!w.daysRead) return notMeasured("No day read yet.");
  if (w.band) return `<span class="ce"><b>${minutesText(w.minutes)}</b>${bandChip(w.band, w.label, "outages")}${tag(r, "outages")}</span>`;
  return `<b>${minutesText(w.minutes)}</b><small class="days">${w.daysRead} of ${outageDays} days read</small>`;
}
const outageLine = (w, days) => (!w.daysRead ? notMeasured(`No day read yet in the last ${days} days.`) : `${minutesText(w.minutes)} <small class="days">${plural(w.count, "outage")} · ${w.daysRead} of ${days} days read</small>`);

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
function incidentList(r, days) {
  const since = r.since ? `<p class="out-none">The feed lists incidents back to ${esc(longDay(r.since))} only; older incidents in the ${days} days may be missing.</p>` : "";
  if (!r.list.length) return `<p class="out-none">No incident listed on ${pageLink(r.page)} in the last ${days} days (read for ${esc(longDay(r.day))}).</p>${since}`;
  const rows = r.list.map((i) => `<tr><td>${esc(longDay(i.day))}</td><td>${href(i.link) ? `<a href="${href(i.link)}" rel="noopener" target="_blank">${esc(i.title)}</a>` : esc(i.title)}</td></tr>`).join("");
  return `<table class="out-list inc-list"><caption>${plural(r.list.length, "incident")} on ${esc(host(r.page))} in the last ${days} days, read for ${esc(longDay(r.day))}</caption><thead><tr><th scope="col">Date</th><th scope="col">Incident</th></tr></thead><tbody>${rows}</tbody></table>${since}`;
}
export function incidentsBlock(inc, days = 90) {
  const head = `<p class="strip-h">Incidents on the chain's own status page, last ${days} days</p>`;
  if (!inc || inc.notMeasured) return `<div class="inc">${head}${notMeasured(inc?.notMeasured ?? "Not in this data file.")}</div>`;
  if (inc.noPage) return `<div class="inc">${head}<p class="inc-state no-page"><b>No status page found</b><small>This chain has no official status page run by its own team or foundation, so its incidents are not listed. That is not a clean record. Checked: ${inc.checked.map((u) => pageLink(u, short)).join(", ")}.</small></p></div>`;
  if (inc.notYet) return `<div class="inc">${head}<p class="inc-state no-page"><b>Not read yet</b><small>${pageLink(inc.page)} has not been read yet. Its incidents show after the next daily update.</small></p></div>`;
  if (inc.notRead) {
    const when = inc.failedDay ? ` for ${esc(longDay(inc.failedDay))}` : "";
    const last = inc.last ? `<p class="strip-h inc-last">Last read for ${esc(longDay(inc.last.day))}:</p>${incidentList({ ...inc.last, page: inc.page }, days)}` : "";
    return `<div class="inc">${head}<p class="inc-state not-read"><b>Could not be read</b><small>${pageLink(inc.page)} could not be read${when}: ${esc(inc.notRead)}</small></p>${last}</div>`;
  }
  return `<div class="inc">${head}${incidentList(inc, days)}</div>`;
}

// The table's measure columns: header, words for screen readers, and the value sorted on
// (null = not measured, always last whichever way the column is sorted).
// A value may use the form (the monthly cost); the others ignore it.
export const SORTS = {
  monthly: { name: "your monthly cost", value: (r, form) => { const m = monthlyCost(r, form); return !m || m.notMeasured ? null : m.usd; } },
  cost: { name: "cost per transfer", value: (r) => (r.cost.notMeasured ? null : r.cost.usd) },
  high: { name: "high fee", value: (r) => (r.high.notMeasured ? null : r.high.usd) },
  newWallet: { name: "cost to a new wallet", value: (r) => (!r.newWallet || r.newWallet.notMeasured ? null : r.newWallet.usd) },
  transfers: { name: "transfers measured", value: (r) => r.transfers },
  // "over 15 min" sorts after "15 min"
  final: { name: "time until final", value: (r) => (!r.final || r.final.notMeasured ? null : r.final.seconds + (r.final.over ? 0.5 : 0)) },
  outages: { name: "outage minutes", value: (r) => (!r.outages || r.outages.notMeasured || !r.outages.days90.daysRead ? null : r.outages.days90.minutes) },
  supply: { name: "supply", value: (r) => r.supply?.usd ?? null },
};
export const DEFAULT_VIEW = { sort: "monthly", dir: 1, coin: "all", open: null, form: EXAMPLE };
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

const COLS = 9;
const detailValue = (x) => (x.notMeasured ? notMeasured(x.notMeasured) : usd(x.usd) + (x.est ? ` ${EST}` : "") + medianDays(x));
// the monthly cost split between wallets that hold the coin and new wallets
function monthSplit(r, form) {
  const m = monthlyCost(r, form);
  if (!m) return `<dt>Your monthly cost</dt><dd><span class="nm-cell"><b>No amount</b><small>Enter your payouts above.</small></span></dd>`;
  if (m.notMeasured) return `<dt>Your monthly cost</dt><dd>${notMeasured(m.notMeasured)}</dd>`;
  const est = m.est ? ` ${EST}` : "";
  return `<dt>${payouts(m.existing.payouts)} payout${m.existing.payouts === 1 ? "" : "s"} to wallets that hold ${esc(r.coin)}</dt><dd>${money(m.existing.usd)}</dd>
          <dt>${payouts(m.fresh.payouts)} payout${m.fresh.payouts === 1 ? "" : "s"} to new wallets</dt><dd>${money(m.fresh.usd)}${est}</dd>
          <dt>Your monthly cost${r.fullPrice ? ", full price" : ""}</dt><dd>${money(m.usd)}${est}</dd>`;
}
const supplyLine = (r) => `<dt>Supply${r.supply?.day ? ` on ${longDay(r.supply.day)}` : ""}</dt><dd>${supplyCell(r.supply)}</dd>`;
function detail(r, data, { open: openId, form, figuresOpen }) {
  const open = openId === r.id;
  const day = r.latest?.day ?? r.lastDay;
  const latestName = day ? `Median on ${longDay(day)}` : "Latest daily median";
  const countName = data.dataDay ? `Transfers measured on ${longDay(data.dataDay)}` : "Transfers measured";
  const days = data.outageDays ?? 90, bt = r.blockTime;
  const speed = [
    `<dt>Time until final, from chain rules</dt><dd>${!r.final || r.final.notMeasured ? notMeasured(r.final?.notMeasured ?? "Not in this data file.") : esc(r.final.text)}</dd>`,
    `<dt>Time between blocks, measured</dt><dd>${!bt || bt.notMeasured ? notMeasured(bt?.notMeasured ?? "Not in this data file.") : `${secondsText(bt.seconds)} <small class="days">median of ${plural(bt.days, "day")}</small>`}</dd>`,
    ...(!r.outages || r.outages.notMeasured ? [`<dt>Outages</dt><dd>${notMeasured(r.outages?.notMeasured ?? "Not in this data file.")}</dd>`] : [
      `<dt>Minutes without new blocks, ${data.windowDays} days</dt><dd>${outageLine(r.outages.days30, data.windowDays)}</dd>`,
      `<dt>Minutes without new blocks, ${days} days</dt><dd>${outageLine(r.outages.days90, days)}</dd>`,
    ]),
  ].join("\n          ");
  const finalNote = r.final && !r.final.notMeasured ? `<p class="final-note">${esc(r.final.rule)} <a href="${esc(r.final.source)}" rel="noopener" target="_blank">Source ↗</a></p>` : "";
  const showsUp = !r.showsUp ? "" : bt && !bt.notMeasured
    ? `<p class="final-note">A transfer shows up in a block in about ${esc(secondsText(bt.seconds))}, the measured time between blocks. It can still be reversed until it is final.</p>`
    : `<p class="final-note">How soon a transfer shows up: ${notMeasured(bt?.notMeasured ?? "Not in this data file.")}</p>`;
  const outages = r.outages && !r.outages.notMeasured ? outageStrip(r.outages) + outageList(r.outages) : "";
  return `<tr class="detail" id="detail-${esc(r.id)}"${open ? "" : " hidden"}><td colspan="${COLS}"><dl>
          ${monthSplit(r, form)}
          <dt>Cost per transfer</dt><dd>${detailValue(r.cost)}</dd>
          <dt>High fee, 1 in 10 pays more</dt><dd>${detailValue(r.high)}</dd>
          <dt>Cost to a new wallet</dt><dd>${detailValue(r.newWallet ?? { notMeasured: "Not in this data file." })}</dd>
          <dt>${esc(latestName)}</dt><dd>${detailValue(r.latest ?? { notMeasured: "Not in this data file." })}</dd>
          <dt>${esc(countName)}</dt><dd>${transfersCell(r.transfers, data.dataDay)}</dd>
          ${supplyLine(r)}
          ${speed}
        </dl>${finalNote}${showsUp}${open ? costChart(r, { figuresOpen }) : ""}${outages}${incidentsBlock(r.incidents, data.incidentDays ?? 90)}${notes(r)}</td></tr>`;
}

// view = { sort: "monthly" | "cost" | "high" | "newWallet" | "final" | "outages" | "supply" | "transfers", dir: 1 | -1,
//   coin: "all" | "USDT" | "USDC", open: railId | null, form: the payout form (payout.js),
//   figuresOpen: the table under the daily cost chart is open }. The chart is only made for the open row.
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
        <th scope="row"><button type="button" class="rail-open" data-open="${esc(r.id)}" aria-expanded="${open}" aria-controls="detail-${esc(r.id)}"><span class="rn"><b>${esc(r.chain)}</b><span class="coin">${esc(r.coin)}</span></span><span class="chev" aria-hidden="true">›</span></button></th>
        <td class="mo">${monthlyCell(r, v.form, data.dataDay)}</td>
        <td class="hs">${costCell(r, data.windowDays)}</td>
        <td class="q hs">${highCell(r.high, data.windowDays)}</td>
        <td class="q hs">${newWalletCell(r.newWallet, data.windowDays)}</td>
        <td>${finalCell(r)}</td>
        <td class="q hs">${outageCell(r, data.outageDays)}</td>
        <td class="q hs">${supplyCell(r.supply)}</td>
        <td class="q r hs">${transfersCell(r.transfers, data.dataDay, r.noReader)}</td>
      </tr>
      ${detail(r, data, v)}`;
  }).join("");
  return `<table class="rails">
      <caption class="sr-only">Stablecoin rails with your monthly cost for the payouts above, the cost of one transfer, the time until a payment is final, the minutes without new blocks and the supply. Column headers sort the table; a rail's name opens its details.</caption>
      <thead><tr>
        <th scope="col">Rail</th>
        ${head("monthly", "Your monthly cost", "for the payouts above")}
        ${head("cost", "Cost per transfer", "", "hs")}
        ${head("high", "High fee", "1 in 10 pays more", "hs")}
        ${head("newWallet", "Cost to a new wallet", "a wallet without the coin yet", "hs")}
        ${head("final", "Time until final", "from chain rules")}
        ${head("outages", "Outages", `minutes without new blocks, ${data.outageDays ?? 90} days`, "hs")}
        ${head("supply", "Supply", "with its 30-day change", "hs")}
        ${head("transfers", "Transfers measured", "last day", "hs r")}
      </tr></thead>
      <tbody>${list.length ? rows : empty}</tbody>
    </table>${unmeasuredLine(data, v)}`;
}

// Under the table: how much of all USDT and USDC the measured rails hold, then the rails on the
// list that have no reader, by name with their supply. "Why" shows each one's reason.
// a round line in billions without decimals: $2B, not $2.00B
const lineUsd = (x) => (x >= 1e9 && x % 1e8 === 0 ? `$${x / 1e9}B` : bigUsd(x));
function unmeasuredLine(data, v) {
  const out = data.rails.filter((r) => r.noReader && (!COINS.includes(v.coin) || r.coin === v.coin));
  const hold = COINS.includes(v.coin) ? "" : `${esc(holdText(data))} `;
  if (!out.length) return hold ? `<div class="unm"><p>${hold}</p></div>` : "";
  const line = data.rule?.joinUsd ? `Also over ${lineUsd(data.rule.joinUsd)} but not measured` : "Also on the list but not measured";
  const names = out.map((r) => `${esc(r.chain)} ${esc(r.coin)} (${r.supply && !r.supply.notMeasured ? bigUsd(r.supply.usd) : "supply Not measured"})`).join(", ");
  const why = out.map((r) => `<li><b>${esc(r.chain)} ${esc(r.coin)}:</b> ${esc(r.noReader)}</li>`).join("");
  return `<div class="unm"><p>${hold}${line}: ${names}. <button type="button" class="why" data-why aria-expanded="${!!v.why}" aria-controls="unm-why">Why</button></p>
      <ul id="unm-why"${v.why ? "" : " hidden"}>${why}</ul></div>`;
}

// The answer at the top of the payout panel: the lowest and highest monthly cost with their
// rails, before the form. Rails whose monthly cost is Not measured are left out, and it says how
// many. A form with a problem shows no amount, only what to enter.
const railName = (r) => `${r.chain} ${r.coin}`;
function resultLine(key, x) {
  if (!x) return `<div class="res-l"><span class="res-k">${key}</span><span class="res-v"><b>Not measured</b></span><small>No rail has a monthly cost for these payouts.</small></div>`;
  const names = x.rails.map((r) => esc(railName(r))).join(" and ");
  const full = x.rails.some((r) => r.fullPrice) ? ", full price" : "";
  return `<div class="res-l"><span class="res-k">${key}</span><span class="res-v"><b>${money(x.cost.usd)}</b>${x.cost.est ? ` ${EST}` : ""} a month</span><span class="res-r">on ${names}${full}</span><small>${shareText(x.cost.share)} of the money sent</small></div>`;
}
export function payoutPanel(data, form = EXAMPLE) {
  const res = payoutResult(data.rails, form);
  if (res.problem) return `<p class="res-problem"><b>No amount yet.</b> ${esc(res.problem)}</p>`;
  const sent = `<p class="res-sent">${payouts(form.count)} payout${form.count === 1 ? "" : "s"} of ${money(form.amount)}, ${form.newPct}% to new wallets: ${money(form.count * form.amount)} sent a month.</p>`;
  const left = res.leftOut ? `<p class="res-out">${res.leftOut} of ${res.total} rails left out: a cost they need is not measured.</p>` : "";
  return `${resultLine("Lowest", res.lowest)}${resultLine("Highest", res.highest)}${left}${sent}`;
}

// The top panel's grid: what the data covers. Dashes only while loading, never zeros.
export function panelStats(data) {
  const measured = data.rails.filter((r) => !r.cost.notMeasured);
  const days = Math.max(0, ...measured.map((r) => r.cost.days));
  const counted = data.rails.filter((r) => r.transfers !== null);
  const sent = counted.reduce((s, r) => s + r.transfers, 0);
  return [
    [measured.length ? `${measured.length} of ${data.rails.length}` : "Not measured", "rails measured"],
    [days ? String(days) : "Not measured", `day${days === 1 ? "" : "s"} in the median, up to ${data.windowDays}`],
    [counted.length ? count(sent) : "Not measured", `transfers measured on the last day${counted.length && counted.length < data.rails.length ? `, ${counted.length} of ${data.rails.length} rails` : ""}`],
    ["Once a day", "read at 03:17 UTC"],
  ];
}

// ── CCTP: moving USDC between chains (under the rails) ──
// Each route has a fast and a standard line. A line shows the median time with its band (on the
// time-until-final lines), the 90th percentile, the median fee and the number of timed transfers;
// under the minimum it says "Too few transfers to time". On a phone each route is a block with
// fast and standard side by side (styles.css).
export function feeText(share) {
  if (share === 0) return "No fee";
  const p = share * 100;
  return p < 0.001 ? "under 0.001%" : `${p.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}%`;
}
// A closed route shows the median time and its band; the 90th percentile, the fee and the timed
// count are in the opened route (cctpDetail).
function cctpCell(l, name) {
  const label = `<span class="cl">${name}</span>`;
  if (l.tooFew) return `${label}<span class="few"><b>Too few transfers to time</b></span>`;
  return `${label}<span class="ce"><b>${esc(l.median.text)}</b>${bandChip(l.median.band, l.median.label, "cctp")}</span>`;
}
function cctpFigures(l, c, days) {
  const read = `in the last ${c.days} days (${plural(days, "day")} read)`;
  if (l.tooFew) return `Too few transfers to time: ${plural(l.timed, "timed transfer")} ${read}; ${c.minTimed} needed`;
  const p90 = l.p90.notMeasured ? `90th percentile: needs ${c.p90From} timed transfers, ${count(l.timed)} so far` : `90th percentile: ${esc(l.p90.text)}`;
  const fee = l.fee.notMeasured ? `Median fee: Not measured. ${esc(l.fee.notMeasured)}` : `Median fee: ${esc(feeText(l.fee.share))}`;
  return `${p90}<br>${fee}<br>${plural(l.timed, "timed transfer")} ${read}`;
}
// The fee once in the column header, when every timed line of that speed has one: "fee 0.010% to
// 0.014%" or "no fee". Otherwise the header says nothing about fees and each opened route has its own.
export function cctpFeeNote(routes, key) {
  const fees = routes.filter((r) => !r.notMeasured && !r[key].tooFew).map((r) => r[key].fee);
  if (!fees.length || fees.some((f) => f.notMeasured)) return "median time";
  const lo = Math.min(...fees.map((f) => f.share)), hi = Math.max(...fees.map((f) => f.share));
  if (hi === 0) return "median time · no fee";
  return `median time · fee ${lo === hi ? feeText(lo) : `${feeText(lo)} to ${feeText(hi)}`}`;
}
const fastShareText = (fs) => (fs.notMeasured ? `Sent as fast: Not measured. ${esc(fs.notMeasured)}` : `Sent as fast: ${pct(fs.share)} of ${plural(fs.sent, "transfer")}`);
const fastShareShort = (fs) => (fs.notMeasured ? "Sent as fast: Not measured" : `${pct(fs.share)} sent as fast`);
// on the closed route only when it matters: 1% or more of the transfers were delayed
const delayedShort = (d) => (d && !d.notMeasured && d.delayed && d.share >= 0.01 ? `<small class="dl">${pct(d.share)} delayed</small>` : "");
// "Delayed: 6 of 50 transfers (12%): fee set too low for a fast transfer"; with more than one reason,
// each with its count. A reason this page does not know is shown as Circle gives it.
function delayedText(d) {
  if (!d || d.notMeasured) return `Delayed: Not measured. ${esc(d?.notMeasured ?? "Not in this data file.")}`;
  const of = `Delayed: ${count(d.delayed)} of ${plural(d.checked, "transfer")}`;
  if (!d.delayed) return of;
  const why = d.reasons.map((r) => `${r.asGiven ? `Circle's reason "${esc(r.text)}"` : esc(r.text)}${d.reasons.length > 1 ? ` (${count(r.count)})` : ""}`);
  return `${of} (${pct(d.share)}): ${why.join(", ")}`;
}
// rounded down: the capacity never looks larger than it was
const usdcText = (x) => (x >= 1e6 ? `${(Math.floor(x / 1e5) / 10).toLocaleString("en-US", { minimumFractionDigits: 1 })} million USDC` : `${count(Math.floor(x))} USDC`);
function capacityNote(cap) {
  const name = "Circle's fast capacity";
  const what = "This is how much USDC Circle can still send as fast transfers, for all chains together. It changes during the day. A fast transfer larger than this may not fit.";
  if (cap && !cap.notMeasured) {
    const when = `read on ${longDay(cap.day)} at ${esc(cap.at.slice(11, 16))} UTC`;
    return `<p class="cctp-cap">${cap.usdc < 1 ? `${name}: <b>No fast capacity left</b> when it was ${when}` : `${name}: <b>${usdcText(cap.usdc)}</b>, ${when}. A larger fast transfer may not fit`}.</p>`;
  }
  const last = cap?.last ? ` Last read: ${usdcText(cap.last.usdc)} on ${longDay(cap.last.day)}.` : "";
  return `<p class="cctp-cap">${name}: <b>Not measured</b>. ${cap?.day ? `It was not read on ${longDay(cap.day)}.` : "Not in this data file."}${last} <small>${what}</small></p>`;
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
// open: the indexes of the routes that are open. A route's name opens it, like a rail.
export function cctpSection(data, open = new Set()) {
  const c = data.cctp;
  if (!c) return `<p class="state">${notMeasured("The data file has no CCTP routes yet.")}</p>`;
  const rows = c.routes.map((r, i) => {
    const name = `<b>${esc(r.from)}</b> to <b>${esc(r.to)}</b>`;
    if (r.notMeasured) return `<tr><th scope="row">${name}</th><td class="nm-route" colspan="2">${notMeasured(r.notMeasured)}</td></tr>`;
    const old = r.lastDay && c.end && r.lastDay < c.end ? `<small class="old">Data from ${longDay(r.lastDay)}</small>` : "";
    const on = open.has(i);
    const btn = `<button type="button" class="rail-open" data-route="${i}" aria-expanded="${on}" aria-controls="route-${i}"><span class="rn">${name}</span><span class="chev" aria-hidden="true">›</span></button>`;
    return `<tr data-route-row="${i}"${on ? ' class="open"' : ""}><th scope="row">${btn}<small>${fastShareShort(r.fastShare)}</small>${delayedShort(r.delayed)}${old}</th><td>${cctpCell(r.fast, "Fast")}</td><td>${cctpCell(r.standard, "Standard")}</td></tr>
      <tr class="detail" id="route-${i}"${on ? "" : " hidden"}><td colspan="3"><dl>
        <dt>Sent as fast</dt><dd>${fastShareText(r.fastShare).replace(/^Sent as fast: /, "")}</dd>
        <dt>Delayed</dt><dd>${delayedText(r.delayed).replace(/^Delayed: /, "")}</dd>
        <dt>Fast</dt><dd>${cctpFigures(r.fast, c, r.days)}</dd>
        <dt>Standard</dt><dd>${cctpFigures(r.standard, c, r.days)}</dd>
      </dl></td></tr>`;
  }).join("");
  return `${capacityNote(c.capacity)}
    <table class="cctp">
      <caption class="sr-only">USDC moved by CCTP on ${c.routes.length} routes over the last ${c.days} days: for fast and standard transfers, the median time with its band; for each route, the share sent as fast. A route's name opens its 90th percentiles, fees, timed transfers and delays.</caption>
      <thead><tr><th scope="col">Route</th><th scope="col">Fast<span class="th-note">${cctpFeeNote(c.routes, "fast")}</span></th><th scope="col">Standard<span class="th-note">${cctpFeeNote(c.routes, "standard")}</span></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}
