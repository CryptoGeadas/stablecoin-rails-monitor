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

function costCell(cost) {
  if (cost.notMeasured) return notMeasured(cost.notMeasured);
  return `<span class="ce"><b>${usd(cost.usd)}</b>${bandChip(cost.band, cost.label)}</span><small class="days">median of ${cost.days} day${cost.days === 1 ? "" : "s"}</small>`;
}
const highCell = (high) => (high.notMeasured ? notMeasured(high.notMeasured) : `<b>${usd(high.usd)}</b>`);
const transfersCell = (n, dataDay) => (n === null ? notMeasured(dataDay ? `Not read on ${longDay(dataDay)}.` : "No day read yet.") : `${count(n)}`);

export function railsTable(data) {
  const rows = data.rails.map((r) => `<tr>
        <th scope="row"><span class="rn"><b>${esc(r.chain)}</b><span class="coin">${esc(r.coin)}</span></span></th>
        <td>${costCell(r.cost)}</td>
        <td class="q">${highCell(r.high)}</td>
        <td class="q r hs">${transfersCell(r.transfers, data.dataDay)}</td>
      </tr>`).join("");
  return `<table class="rails">
      <caption class="sr-only">Stablecoin rails with the cost of one transfer</caption>
      <thead><tr>
        <th scope="col">Rail</th>
        <th scope="col">Cost per transfer</th>
        <th scope="col">High fee <span class="th-note">1 in 10 pays more</span></th>
        <th scope="col" class="r hs">Transfers measured <span class="th-note">last day</span></th>
      </tr></thead>
      <tbody>${rows}</tbody>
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
