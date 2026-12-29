// Loads data/latest.json and fills the page. States: loading (no numbers), loaded, and
// "Data could not be loaded" with a retry button. Sorting, the coin filter and opening a row
// redraw the table from the same data and put the focus back on the control that was used.
// The payout form redraws the answer in the top panel and the table on every change. Its values
// stay in this page: they are never sent, put in the address or saved.
// A band (in the rails or the routes) is a button: it shows the lines of its measure in one shared
// box next to it, and never opens or closes the row it sits in.
import { railsTable, rankList, supplyBar, metaLine, cctpSection, dataDate, viewSay, payoutPanel, bandTip, esc, longDay, DEFAULT_VIEW } from "./render.js";
import { EXAMPLE } from "./payout.js";
import { dayAt, dayText } from "./chart.js";

const $ = (s, el = document) => el.querySelector(s);
const box = $("#rails");
const cctpBox = $("#cctp");
const supplyBox = $("#supply");
const say = $("#rails-say");
const result = $("[data-result]");
const form = $("[data-form]");
const inputs = { amount: $("#f-amount"), count: $("#f-count"), newPct: $("#f-new") };
const newOut = $("#f-new-out");
const view = { ...DEFAULT_VIEW, form: { ...EXAMPLE } };
let current = null;

// ── band lines: one box, placed under the band that was used; Escape or a click elsewhere closes it ──
const tip = $("#band-tip");
let tipFor = null;
function closeTip(refocus) {
  if (!tipFor) return;
  const was = tipFor;
  tipFor = null;
  tip.hidden = true;
  if (was.isConnected) {
    was.setAttribute("aria-expanded", "false");
    was.removeAttribute("aria-describedby");
    if (refocus) was.focus();
  }
}
function placeTip(b) {
  const r = b.getBoundingClientRect(), w = tip.offsetWidth, room = document.documentElement.clientWidth;
  tip.style.left = `${Math.max(8, Math.min(r.left, room - w - 8)) + window.scrollX}px`;
  tip.style.top = `${r.bottom + 6 + window.scrollY}px`;
}
function openTip(b) {
  closeTip(false);
  // shown first, then filled: a live region that changes while hidden is not read out
  tip.hidden = false;
  tip.innerHTML = bandTip(current?.bands, b.dataset.band, [...b.classList].find((c) => c === "good" || c === "middle" || c === "weak"));
  placeTip(b);
  b.setAttribute("aria-expanded", "true");
  b.setAttribute("aria-describedby", "band-tip");
  tipFor = b;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-band]");
  if (b) { if (tipFor === b) closeTip(false); else openTip(b); return; }
  if (tipFor && !tip.contains(e.target)) closeTip(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && tipFor) closeTip(true);
  // the box sits at the end of the page: Tab from its open band goes into it, and out of it back to the band's place
  else if (e.key === "Tab" && !e.shiftKey && tipFor && document.activeElement === tipFor) { e.preventDefault(); tip.querySelector("a")?.focus(); }
  else if (e.key === "Tab" && tipFor && tip.contains(document.activeElement)) { e.preventDefault(); closeTip(true); }
});
window.addEventListener("resize", () => { if (tipFor) placeTip(tipFor); });

function draw(focus) {
  closeTip(false);
  for (const b of document.querySelectorAll("[data-coin]")) b.setAttribute("aria-pressed", String(b.dataset.coin === view.coin));
  if (!current) return;
  result.innerHTML = rankList(current, view);
  box.innerHTML = railsTable(current, view);
  if (supplyBox) supplyBox.innerHTML = supplyBar(current, view);
  if (focus) (box.querySelector(focus) ?? document.querySelector(focus))?.focus({ preventScroll: true });
}

// an empty box reads as NaN (never 0), so it shows what to enter, not an amount
const numberIn = (el) => (el.value.trim() === "" ? NaN : el.valueAsNumber);
function readForm() {
  view.form = { amount: numberIn(inputs.amount), count: numberIn(inputs.count), newPct: numberIn(inputs.newPct) };
  const pct = `${inputs.newPct.value}%`;
  newOut.textContent = pct;
  inputs.newPct.setAttribute("aria-valuetext", pct);
}
// the page starts with the example values, whatever the browser kept in the boxes
inputs.amount.value = String(EXAMPLE.amount);
inputs.count.value = String(EXAMPLE.count);
inputs.newPct.value = String(EXAMPLE.newPct);
readForm();
// a screen reader hears the answer once the form stops changing, not at every slider step
let sayLater;
// the lowest and highest monthly cost in words (payoutPanel), not the whole ranking; a space goes between tags,
// so words never run together
const spoken = document.createElement("div");
const sayResult = () => { clearTimeout(sayLater); sayLater = setTimeout(() => { if (!current) return; spoken.innerHTML = payoutPanel(current, view.form).replace(/></g, "> <").replace(/<\/b>(?=\w)/g, "</b> "); $("#pay-say").textContent = spoken.textContent.replace(/\s+/g, " ").trim(); }, 700); };
form.addEventListener("input", () => { readForm(); draw(); sayResult(); });
// Enter in a box must not submit the form: that would reload the page
form.addEventListener("submit", (e) => e.preventDefault());

// header buttons sort (a second press turns the order round), the rail's button opens its row
box.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b?.dataset.sort) {
    view.dir = view.sort === b.dataset.sort ? -view.dir : 1;
    view.sort = b.dataset.sort;
    draw(`[data-sort="${b.dataset.sort}"]`);
    say.textContent = viewSay(current, view);
  } else if (b?.dataset.open) {
    view.open = view.open === b.dataset.open ? null : b.dataset.open;
    draw(`[data-open="${CSS.escape(b.dataset.open)}"]`);
  } else if (!b && current) {
    // a click anywhere else on a rail's row opens it too; the keyboard uses the rail's button
    const row = e.target.closest("tr[data-rail]");
    const sel = window.getSelection();
    if (row && !(sel?.toString() && row.contains(sel.anchorNode))) $(`[data-open="${CSS.escape(row.dataset.rail)}"]`, row)?.click();
  }
});

// the Why button under the ranking: the reason each rail without a reader is not measured
result.addEventListener("click", (e) => {
  if (!e.target.closest("[data-why]")) return;
  view.why = !view.why;
  draw();
  result.querySelector("[data-why]")?.focus({ preventScroll: true });
});

// the daily cost chart: the day under the pointer (or a finger) is written above the line; the
// table under the chart gives the same figures to the keyboard and to screen readers
function pointChart(e) {
  const plot = e.target.closest?.("[data-cc-plot]");
  if (!plot) return;
  const daily = current?.rails.find((r) => r.id === view.open)?.daily;
  if (!daily) return;
  const rect = plot.getBoundingClientRect(), i = dayAt((e.clientX - rect.left) / rect.width, daily.length);
  const cross = $("[data-cc-cross]", plot);
  cross.hidden = false;
  cross.style.left = `${(i / (daily.length - 1)) * 100}%`;
  $("[data-cc-read]", plot.closest(".cc")).textContent = dayText(daily[i]);
}
box.addEventListener("pointermove", pointChart);
box.addEventListener("pointerdown", pointChart);
box.addEventListener("pointerout", (e) => {
  const plot = e.target.closest?.("[data-cc-plot]");
  if (!plot || plot.contains(e.relatedTarget) || e.pointerType === "touch") return; // after a tap the day stays
  $("[data-cc-cross]", plot).hidden = true;
  const read = $("[data-cc-read]", plot.closest(".cc"));
  read.textContent = read.dataset.rest;
});
// the table stays open when the rails are drawn again (toggle does not bubble, so it is captured)
box.addEventListener("toggle", (e) => {
  if (e.target.matches?.("[data-cc-fig]")) view.figuresOpen = e.target.open;
  // an outage or incident list in a rail's panel (#31): which ones are open
  const k = e.target.dataset?.more;
  if (k) view.moreOpen = e.target.open ? [...new Set([...(view.moreOpen ?? []), k])] : (view.moreOpen ?? []).filter((x) => x !== k);
}, true);

for (const b of document.querySelectorAll("[data-coin]")) {
  b.addEventListener("click", () => {
    view.coin = b.dataset.coin;
    draw();
    if (current) say.textContent = viewSay(current, view);
  });
}

// a route's square opens its figures under the grid; a second press, or another square, closes them
let routeOpen = null;
cctpBox?.addEventListener("click", (e) => {
  const i = e.target.closest("[data-route]")?.dataset.route;
  if (i === undefined || !current) return;
  const n = Number(i);
  routeOpen = routeOpen === n ? null : n;
  closeTip(false);
  cctpBox.innerHTML = cctpSection(current, routeOpen);
  cctpBox.querySelector(`[data-route="${n}"]`)?.focus({ preventScroll: true });
});

function showLoading() {
  result.innerHTML = `<p class="res-wait"><span class="spin" aria-hidden="true"></span>Loading the rails</p>`;
  box.setAttribute("aria-busy", "true");
  box.innerHTML = `<p class="state" role="status"><span class="spin" aria-hidden="true"></span>Loading the rails</p>`;
  if (cctpBox) {
    cctpBox.setAttribute("aria-busy", "true");
    cctpBox.innerHTML = `<p class="state" role="status"><span class="spin" aria-hidden="true"></span>Loading the routes</p>`;
  }
}

function showError() {
  result.innerHTML = `<p class="res-problem"><b>Data could not be loaded.</b> Use Retry under Compare the rails.</p>`;
  box.setAttribute("aria-busy", "false");
  box.innerHTML = `<div class="state state-error" role="alert"><p><b>Data could not be loaded.</b> Please try again in a moment.</p><button type="button" class="btn btn-sm" data-retry>Retry</button></div>`;
  $("[data-age]").textContent = "Not loaded";
  if (cctpBox) {
    cctpBox.setAttribute("aria-busy", "false");
    cctpBox.innerHTML = `<p class="state state-error"><b>Data could not be loaded.</b></p>`;
  }
  $("[data-retry]").addEventListener("click", load);
}

function show(data) {
  const when = dataDate(data, Date.now());
  const age = $("[data-age]");
  age.innerHTML = `<span class="dot-live${when.late ? " warn" : ""}" aria-hidden="true"></span>${esc(when.text)}${when.late ? " · late" : ""}`;
  age.classList.toggle("stale", when.late);
  age.title = when.late ? "The last daily update did not finish on time." : "The UTC day the figures come from.";
  $("[data-meta-text]").textContent = `· ${metaLine(data)}`;

  current = data;
  draw();
  box.setAttribute("aria-busy", "false");
  // a problem in the routes never hides the rails, which are already drawn
  if (cctpBox) {
    try { cctpBox.innerHTML = cctpSection(data, routeOpen); } catch (e) { console.error("CCTP routes:", e); cctpBox.innerHTML = `<p class="state state-error"><b>The routes could not be shown.</b></p>`; }
    cctpBox.setAttribute("aria-busy", "false");
  }

  const line = $("[data-tool-dataline]");
  if (line) line.textContent = `${data.dataDay ? `Data for ${longDay(data.dataDay)}` : "No data yet"} · Sources: SQD Portal, DefiLlama, Arbitrum node, status pages · Not financial advice`;
  $("[data-tool-dot]")?.classList.toggle("stale", when.late);
}

async function load() {
  showLoading();
  try {
    const res = await fetch("./data/latest.json", { cache: "no-cache", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const ok = Array.isArray(data?.rails) && data.rails.every((r) => r && typeof r.cost === "object" && typeof r.high === "object");
    if (!ok) throw new Error("the data file has no usable rails");
    show(data);
  } catch (e) {
    console.error("data/latest.json:", e);
    showError();
  }
}

load();
