// Loads data/latest.json and fills the page. States: loading (no numbers), loaded, and
// "Data could not be loaded" with a retry button.
import { railsTable, dataDate, panelStats, esc, longDay } from "./render.js";

const $ = (s, el = document) => el.querySelector(s);
const box = $("#rails");

function showLoading() {
  box.setAttribute("aria-busy", "true");
  box.innerHTML = `<p class="state" role="status"><span class="spin" aria-hidden="true"></span>Loading the rails</p>`;
}

function showError() {
  box.setAttribute("aria-busy", "false");
  box.innerHTML = `<div class="state state-error" role="alert"><p><b>Data could not be loaded.</b> Please try again in a moment.</p><button type="button" class="btn btn-sm" data-retry>Retry</button></div>`;
  $("[data-age]").textContent = "Not loaded";
  $("[data-retry]").addEventListener("click", load);
}

function show(data) {
  const when = dataDate(data, Date.now());
  const age = $("[data-age]");
  age.innerHTML = `<span class="dot-live${when.late ? " warn" : ""}" aria-hidden="true"></span>${esc(when.text)}${when.late ? " · late" : ""}`;
  age.classList.toggle("stale", when.late);
  age.title = when.late ? "The last daily update did not finish on time." : "The UTC day the figures come from.";
  $("[data-stats]").innerHTML = panelStats(data).map(([v, k]) => `<div><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("");

  box.innerHTML = railsTable(data);
  box.setAttribute("aria-busy", "false");

  const line = $("[data-tool-dataline]");
  if (line) line.textContent = `${data.dataDay ? `Data for ${longDay(data.dataDay)}` : "No data yet"} · Sources: SQD Portal, DefiLlama · Not financial advice`;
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
