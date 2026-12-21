// The methodology page: the band lines come from the same data file as the main page, which the
// daily build writes from the values it gives the bands by. The rest of the page is plain text.
import { bandTable, longDay, esc } from "./render.js";

const box = document.querySelector("[data-bands]");

async function load() {
  box.innerHTML = `<p class="state" role="status"><span class="spin" aria-hidden="true"></span>Loading the band lines</p>`;
  try {
    const res = await fetch("./data/latest.json", { cache: "no-cache", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || typeof data.bands !== "object") throw new Error("the data file has no band lines");
    box.innerHTML = `<div class="src-wrap">${bandTable(data.bands)}</div>`;
    // a link to #bands lands on the lines once they are in place (the page grew while they loaded)
    if (location.hash === "#bands") document.getElementById("bands").scrollIntoView();
    const line = document.querySelector("[data-tool-dataline]");
    if (line && data.dataDay) line.textContent = `Data for ${longDay(data.dataDay)} · Sources: SQD Portal, DefiLlama, Circle, public nodes, status pages · Not financial advice`;
  } catch (e) {
    console.error("data/latest.json:", e);
    box.innerHTML = `<div class="state state-error" role="alert"><p><b>The band lines could not be loaded.</b> ${esc("They are in the raw data file.")} <a href="./data/latest.json">Raw data</a></p><button type="button" class="btn btn-sm" data-retry>Retry</button></div>`;
    box.querySelector("[data-retry]").addEventListener("click", load);
  }
}

load();
