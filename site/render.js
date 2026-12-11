// Page rendering (pure: data in, HTML text out). app.js puts it on the page; the build's tests
// import it directly, so every rule here is checked without a browser.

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

// The date of the data for the top panel: late (amber) once the day ended over 36 h ago.
export function dataDate(data, now) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(data?.dataDay ?? "") ? Date.parse(`${data.dataDay}T00:00:00Z`) : NaN;
  if (!Number.isFinite(start)) return { text: "No data yet", late: false };
  const late = now - (start + 86_400_000) > LATE_MS;
  return { text: `Data for ${longDay(data.dataDay)}`, late };
}

export const notMeasured = (reason) => `<span class="nm-cell"><b>Not measured</b><small>${esc(reason)}</small></span>`;
// a band always carries its word, so it reads without colour
export const bandChip = (band, label) => `<span class="bd ${esc(band)}">${esc(label)}</span>`;

// Tron's cost is the full (burn) price; most senders pay less with staked or rented energy.
// The note sits in the cost cell so it shows with the row closed, on desktop and phone.
// a share that is not 0 or 100 never shows as 0% or 100%
const pct = (x) => (x > 0 && x < 0.005 ? "under 1%" : x < 1 && x >= 0.995 ? "over 99%" : `${Math.round(x * 100)}%`);
function fullPriceNote(fp) {
  const share = fp.notMeasured ? `staked or rented share Not measured: ${esc(fp.notMeasured)}` : `${pct(fp.stakedShare)} used staked or rented energy`;
  return `<small class="fp"><b>Full price</b> · ${share}</small>`;
}

// A rail whose last update failed keeps its last good figures and says how old they are. The
// note sits in the cost cell, so it shows on a phone too.
export const oldData = (r, dataDay) => (r.lastDay && dataDay && r.lastDay < dataDay ? `<small class="old">Data from ${longDay(r.lastDay)}</small>` : "");

function costCell(r, dataDay) {
  const { cost } = r;
  if (cost.notMeasured) return notMeasured(cost.notMeasured) + oldData(r, dataDay); // no figure, so no "Full price" next to it
  const note = r.fullPrice ? fullPriceNote(r.fullPrice) : "";
  return `<span class="ce"><b>${usd(cost.usd)}</b>${bandChip(cost.band, cost.label)}</span>${note}<small class="days">median of ${cost.days} day${cost.days === 1 ? "" : "s"}</small>${oldData(r, dataDay)}`;
}

// Lines for a rail's detail: what its figures mean and what is not measured.
export function railNotes(r) {
  if (!r.fullPrice) return [];
  const share = r.fullPrice.notMeasured ? "The share of transfers that used staked or rented energy was not measured." : `${pct(r.fullPrice.stakedShare)} of transfers used staked or rented energy and paid less (median of ${r.fullPrice.days} day${r.fullPrice.days === 1 ? "" : "s"}).`;
  return [
    "Full price: the cost when the sender has no staked or rented energy and pays all of it in TRX (the burn price).",
    share,
    "The cost with staked or rented energy is not measured: it depends on what each sender paid for it.",
  ];
}
const notes = (r) => { const n = railNotes(r); return n.length ? `<ul class="notes">${n.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""; };
const highCell = (high) => (high.notMeasured ? notMeasured(high.notMeasured) : `<b>${usd(high.usd)}</b>`);
// fee plus the rent for the receiver's new token account; no band (the bands are for the cost)
const newWalletCell = (nw) => (!nw || nw.notMeasured ? notMeasured(nw?.notMeasured ?? "Not in this data file.") : `<b>${usd(nw.usd)}</b><small class="days">median of ${nw.days} day${nw.days === 1 ? "" : "s"}</small>`);
const transfersCell = (n, dataDay) => (n === null ? notMeasured(dataDay ? `Not read on ${longDay(dataDay)}.` : "No day read yet.") : `${count(n)}`);

// The table's measure columns: header, words for screen readers, and the value sorted on
// (null = not measured, always last whichever way the column is sorted).
export const SORTS = {
  cost: { name: "cost per transfer", value: (r) => (r.cost.notMeasured ? null : r.cost.usd) },
  high: { name: "high fee", value: (r) => (r.high.notMeasured ? null : r.high.usd) },
  newWallet: { name: "cost to a new wallet", value: (r) => (!r.newWallet || r.newWallet.notMeasured ? null : r.newWallet.usd) },
  transfers: { name: "transfers measured", value: (r) => r.transfers },
};
export const DEFAULT_VIEW = { sort: "cost", dir: 1, coin: "all", open: null };
const COINS = ["USDT", "USDC"];

function viewRails(data, v) {
  const sort = SORTS[v.sort] ?? SORTS.cost, dir = v.dir === -1 ? -1 : 1;
  const page = new Map(data.rails.map((r, i) => [r.id, i]));
  return data.rails
    .filter((r) => !COINS.includes(v.coin) || r.coin === v.coin)
    .sort((a, b) => {
      const x = sort.value(a), y = sort.value(b);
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

const detailValue = (x) => (x.notMeasured ? notMeasured(x.notMeasured) : usd(x.usd));
function detail(r, data, open) {
  const day = r.latest?.day ?? r.lastDay;
  const latestName = day ? `Median on ${longDay(day)}` : "Latest daily median";
  const countName = data.dataDay ? `Transfers measured on ${longDay(data.dataDay)}` : "Transfers measured";
  return `<tr class="detail" id="detail-${esc(r.id)}"${open ? "" : " hidden"}><td colspan="5"><dl>
          <dt>High fee, 1 in 10 pays more</dt><dd>${detailValue(r.high)}</dd>
          <dt>Cost to a new wallet</dt><dd>${detailValue(r.newWallet ?? { notMeasured: "Not in this data file." })}</dd>
          <dt>${esc(latestName)}</dt><dd>${detailValue(r.latest ?? { notMeasured: "Not in this data file." })}</dd>
          <dt>${esc(countName)}</dt><dd>${transfersCell(r.transfers, data.dataDay)}</dd>
        </dl>${notes(r)}</td></tr>`;
}

// view = { sort: "cost" | "high" | "newWallet" | "transfers", dir: 1 | -1, coin: "all" | "USDT" | "USDC", open: railId | null }
export function railsTable(data, view = {}) {
  const v = { ...DEFAULT_VIEW, ...view };
  const head = (key, label, note = "", cls = "") => {
    const on = v.sort === key, arrow = on ? (v.dir === -1 ? "↓" : "↑") : "↕";
    return `<th scope="col"${cls ? ` class="${cls}"` : ""}${on ? ` aria-sort="${v.dir === -1 ? "descending" : "ascending"}"` : ""}><button type="button" class="th-sort${on ? " on" : ""}" data-sort="${key}">${label}<span class="arr" aria-hidden="true">${arrow}</span>${note ? `<span class="th-note">${note}</span>` : ""}</button></th>`;
  };
  const list = viewRails(data, v);
  const empty = `<tr><td colspan="5" class="empty">No ${esc(v.coin)} rail is in the data.</td></tr>`;
  const rows = list.map((r) => {
    const open = v.open === r.id;
    return `<tr data-rail="${esc(r.id)}"${open ? ' class="open"' : ""}>
        <th scope="row"><button type="button" class="rail-open" data-open="${esc(r.id)}" aria-expanded="${open}" aria-controls="detail-${esc(r.id)}"><span class="rn"><b>${esc(r.chain)}</b><span class="coin">${esc(r.coin)}</span></span><span class="chev" aria-hidden="true">›</span></button></th>
        <td>${costCell(r, data.dataDay)}</td>
        <td class="q hs">${highCell(r.high)}</td>
        <td class="q hs">${newWalletCell(r.newWallet)}</td>
        <td class="q r hs">${transfersCell(r.transfers, data.dataDay)}</td>
      </tr>
      ${detail(r, data, open)}`;
  }).join("");
  return `<table class="rails">
      <caption class="sr-only">Stablecoin rails with the cost of one transfer. Column headers sort the table; a rail's name opens its details.</caption>
      <thead><tr>
        <th scope="col">Rail</th>
        ${head("cost", "Cost per transfer")}
        ${head("high", "High fee", "1 in 10 pays more", "hs")}
        ${head("newWallet", "Cost to a new wallet", "a wallet without the coin yet", "hs")}
        ${head("transfers", "Transfers measured", "last day", "hs r")}
      </tr></thead>
      <tbody>${list.length ? rows : empty}</tbody>
    </table>`;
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
