// Loads data/latest.json and fills the page. States: loading (no numbers), loaded, and
// "Data could not be loaded" with a retry button. Sorting, the coin filter and opening a row
// redraw the table from the same data and put the focus back on the control that was used.
import { railsTable, cctpSection, dataDate, panelStats, viewSay, esc, longDay, DEFAULT_VIEW } from "./render.js";

const $ = (s, el = document) => el.querySelector(s);
const box = $("#rails");
const cctpBox = $("#cctp");
const say = $("#rails-say");
const view = { ...DEFAULT_VIEW };
let current = null;

function draw(focus) {
  for (const b of document.querySelectorAll("[data-coin]")) b.setAttribute("aria-pressed", String(b.dataset.coin === view.coin));
  if (!current) return;
  box.innerHTML = railsTable(current, view);
  if (focus) box.querySelector(focus)?.focus({ preventScroll: true });
}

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

for (const b of document.querySelectorAll("[data-coin]")) {
  b.addEventListener("click", () => {
    view.coin = b.dataset.coin;
    draw();
    if (current) say.textContent = viewSay(current, view);
  });
}

function showLoading() {
  box.setAttribute("aria-busy", "true");
  box.innerHTML = `<p class="state" role="status"><span class="spin" aria-hidden="true"></span>Loading the rails</p>`;
  if (cctpBox) {
    cctpBox.setAttribute("aria-busy", "true");
    cctpBox.innerHTML = `<p class="state" role="status"><span class="spin" aria-hidden="true"></span>Loading the routes</p>`;
  }
}

function showError() {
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
  $("[data-stats]").innerHTML = panelStats(data).map(([v, k]) => `<div><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("");

  current = data;
  draw();
  box.setAttribute("aria-busy", "false");
  // a problem in the routes never hides the rails, which are already drawn
  if (cctpBox) {
    try { cctpBox.innerHTML = cctpSection(data); } catch (e) { console.error("CCTP routes:", e); cctpBox.innerHTML = `<p class="state state-error"><b>The routes could not be shown.</b></p>`; }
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
