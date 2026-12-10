// The site's shared header and footer, taken at load from the site's own tools page, so this
// page always matches the rest of the site and the repo holds no copy of them. The page's own
// footer data line is kept. If the tools page cannot be read, the small header in index.html stays.
const $ = (s, el = document) => el.querySelector(s);

async function sharedChrome() {
  try {
    const res = await fetch("/tools/", { cache: "no-cache", signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const header = $(".site-header", doc), footer = $(".site-footer", doc);
    if (!header || !footer) throw new Error("no shared header or footer on /tools/");

    const nav = document.body.dataset.nav;
    for (const a of header.querySelectorAll("[aria-current]")) a.removeAttribute("aria-current");
    if (nav) header.querySelector(`a[href="${nav}"]`)?.setAttribute("aria-current", "page");
    const ownLine = $(".site-footer .data-line"), theirLine = $(".data-line", footer);
    if (ownLine && theirLine) theirLine.replaceWith(ownLine);

    $(".site-header[data-shared-chrome]")?.replaceWith(document.importNode(header, true));
    $(".site-footer[data-shared-chrome]")?.replaceWith(document.importNode(footer, true));
  } catch (e) {
    console.warn("shared header and footer not loaded:", e.message);
  }
  // the site's script fills the header's live ticker; it runs once the header is in place
  await import("/site.js").catch((e) => console.warn("site script not loaded:", e.message));
}

sharedChrome();
