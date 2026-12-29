// The daily cost chart in a rail's detail (pure: data in, HTML text out, like render.js).
//   costChart(rail, { figuresOpen }) → the chart: one line of the daily median cost, with a gap for
//     each day without a figure, the same figures in a table under it, and a summary for screen
//     readers. rail.daily = [{ day, usd } or { day, gap: "notRead" | "tooFew" }], oldest first.
//   dayText(d) → "9 Dec 2026: $0.016", or "9 Dec 2026: Not measured (day not read)"
//   dayAt(share, n) → the index of the day under the pointer, share = 0 (left) to 1 (right)
// The labels are HTML and the line is an SVG stretched to the box, so text keeps its size on a phone.
import { esc, longDay, usd, notMeasured } from "./render.js";

const GAPS = { notRead: "day not read", tooFew: "too few transfers" };
export const dayText = (d) => `${longDay(d.day)}: ${d.gap ? `Not measured (${GAPS[d.gap] ?? "no figure"})` : usd(d.usd)}`;
export const dayAt = (share, n) => Math.min(n - 1, Math.max(0, Math.round(share * (n - 1))));

// the top of the scale: the first round number at or above the highest cost
export function scaleTop(max) {
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 3, 4, 5, 6, 8, 10].map((k) => k * p).find((x) => x >= max * 0.999999) ?? 10 * p;
}
// both labels of the scale with the same decimals, no more than they need
function scaleLabels(top) {
  let d = 0;
  while (d < 12 && Math.abs(Number((top / 2).toFixed(d)) - top / 2) > top * 1e-6) d++;
  return [top, top / 2].map((x) => `$${x.toFixed(d)}`).concat("$0");
}

// runs of days with a figure; a day alone between two gaps is a dot
function linePaths(daily, top) {
  const at = (i) => `${((i / (daily.length - 1)) * 100).toFixed(3)} ${(100 - (daily[i].usd / top) * 100).toFixed(3)}`;
  let line = "", dots = "", run = [];
  const end = () => {
    if (run.length === 1) dots += `M${at(run[0])}h0`;
    else if (run.length) line += `M${run.map(at).join("L")}`;
    run = [];
  };
  daily.forEach((d, i) => { if (d.gap) end(); else run.push(i); });
  end();
  return { line, dots };
}

export function costChart(r, { figuresOpen = false } = {}) {
  const daily = r.daily;
  // the card around the chart gives its title (#31); the line under it gives the low and high
  if (!Array.isArray(daily) || !daily.length) return `<div class="cc">${notMeasured("Not in this data file.")}</div>`;
  const n = daily.length, have = daily.filter((d) => !d.gap);
  if (!have.length) return `<div class="cc">${notMeasured(`No day with a cost in the last ${n} days.`)}</div>`;
  const low = have.reduce((m, d) => (d.usd < m.usd ? d : m)), high = have.reduce((m, d) => (d.usd > m.usd ? d : m));
  const said = `Low ${usd(low.usd)} · high ${usd(high.usd)}${have.length < n ? ` · ${have.length} of ${n} days measured` : ""}`;
  const top = scaleTop(high.usd), { line, dots } = linePaths(daily, top);
  const labels = scaleLabels(top).map((t, i) => `<span style="top:${i * 50}%">${t}</span>`).join("");
  const rows = [...daily].reverse().map((d) => `<tr><th scope="row">${longDay(d.day)}</th><td>${d.gap ? `Not measured <small>${esc(GAPS[d.gap] ?? "no figure")}</small>` : usd(d.usd)}</td></tr>`).join("");
  return `<div class="cc">
          <p class="cc-read" data-cc-read data-rest="${esc(said)}">${esc(said)}</p>
          <div class="cc-box"><div class="cc-y" aria-hidden="true">${labels}</div>
            <div class="cc-plot" data-cc-plot><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Line chart of the daily median cost. Lowest ${esc(usd(low.usd))} on ${esc(longDay(low.day))}, highest ${esc(usd(high.usd))} on ${esc(longDay(high.day))}. ${have.length} of ${n} days measured. The figures are in the table after the chart."><path class="cc-grid" d="M0 0H100M0 50H100M0 100H100"/><path class="cc-line" d="${line}"/><path class="cc-dot" d="${dots}"/></svg><span class="cc-cross" data-cc-cross hidden></span></div></div>
          <p class="cc-x" aria-hidden="true"><span>${longDay(daily[0].day)}</span><span>${longDay(daily[n - 1].day)}</span></p>
          ${have.length < n ? `<p class="cc-key">A gap in the line is a day without a figure, never a cost of 0.${dots ? " A dot is a single day between two gaps." : ""}</p>` : ""}
          <details class="cc-fig" data-cc-fig${figuresOpen ? " open" : ""}><summary>Daily figures</summary><div class="cc-scroll" tabindex="0" role="region" aria-label="Daily figures of ${esc(r.chain)} ${esc(r.coin)}"><table><caption class="sr-only">Median cost per transfer on each day, newest first</caption><thead><tr><th scope="col">Day</th><th scope="col">Median cost</th></tr></thead><tbody>${rows}</tbody></table></div></details></div>`;
}
