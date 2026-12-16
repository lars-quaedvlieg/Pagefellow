/*
 * Pagefellow's kit for explainers (src/pagefellow/files/explainers.md): an explainer that loads it looks like Pagefellow, in
 * the page's light or dark, and its frame in the page is as tall as it is. Served at /assets/kit/pagefellow.js.
 *
 *   pagefellow.dark           whether the page is dark now
 *   pagefellow.onTheme(fn)    fn(dark) when that changes (redraw a canvas, a chart, a scene)
 *   pagefellow.color(name)    a colour of Pagefellow's ("series-1" … "series-8", "foreground", "muted-foreground",
 *                      "background", "border", "primary", …) as #rrggbb (rgba(…) if see-through), for
 *                      canvas, SVG and three.js; null for a name it doesn't have
 *   pagefellow.series()       the eight chart colours, in order
 *   pagefellow.math(element)  draws $…$ and $$…$$ in element (default: the page), once KaTeX is loaded
 *   pagefellow.live(name, config, fn)  fn(panel, problem) with a block's data, now and each time it changes:
 *                      the connector `name` with `config` (its YAML, as a block in a page has it; a page it
 *                      names may be `.`, the page the explainer is on, or `..`, the one that's inside). For
 *                      a guest, only a block that's in the page, as it is there.
 *   pagefellow.page    the path of the page the explainer is on (`notes/fourier`; a page with pages inside:
 *                      `notes/index`), wherever it moves; null outside a page
 *
 * The page says light or dark, and which page it is, by the frame's address (#dark&page=notes%2Ffourier),
 * then light or dark by message; the explainer says its height by message. Links open in a new tab: an
 * explainer can't leave its frame.
 */
(() => {
  const root = document.documentElement;
  const listeners = [];
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

  const pagefellow = {
    dark: false,
    page: null,
    onTheme(listener) {
      listeners.push(listener);
    },
    color(name) {
      const value = getComputedStyle(root).getPropertyValue(`--${name}`).trim();
      if (!value) return null;
      // Whatever CSS colour it is (oklch, a hex, with alpha), drawn once and read back as sRGB.
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = value;
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
      if (a < 255) return `rgba(${r}, ${g}, ${b}, ${+(a / 255).toFixed(2)})`;
      return `#${[r, g, b].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
    },
    series() {
      return [1, 2, 3, 4, 5, 6, 7, 8].map((n) => pagefellow.color(`series-${n}`));
    },
    math(element = document.body) {
      window.renderMathInElement?.(element, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
        ],
        throwOnError: false,
      });
    },
  };
  window.pagefellow = pagefellow;

  // Live data: the page runs the block (as it runs its own blocks) and sends what it shows.
  const watching = new Map();
  pagefellow.live = (name, config, listener) => {
    const id = `live-${watching.size + 1}`;
    watching.set(id, listener);
    if (parent !== window) parent.postMessage({ pagefellow: "live", id, connector: name, source: String(config ?? "") }, "*");
    return id;
  };
  addEventListener("message", (event) => {
    const told = event.data;
    if (event.source !== parent || told?.pagefellow !== "data" || !watching.has(told.id)) return;
    try {
      watching.get(told.id)(told.panel ?? null, told.problem ?? null);
    } catch (error) {
      console.error(error);
    }
  });

  function setDark(dark) {
    root.classList.toggle("dark", dark);
    if (dark === pagefellow.dark) return;
    pagefellow.dark = dark;
    for (const listener of listeners) {
      try {
        listener(dark);
      } catch (error) {
        console.error(error);
      }
    }
  }
  const address = new URLSearchParams(location.hash.slice(1)); // dark&page=…
  const asked = address.has("dark") ? "dark" : address.has("light") ? "light" : null;
  setDark(asked ? asked === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
  pagefellow.page = address.get("page");

  // The page: light or dark now. (Only the page that holds the frame can send it.)
  addEventListener("message", (event) => {
    if (event.source === parent && event.data?.pagefellow === "theme") setDark(!!event.data.dark);
  });

  // The page: how tall the frame should be (it may show less, if it has a height of its own).
  let told = 0;
  function tell() {
    const height = Math.ceil(root.getBoundingClientRect().height);
    if (height === told || parent === window) return;
    told = height;
    parent.postMessage({ pagefellow: "height", height }, "*"); // the page's origin isn't this frame's to know
  }

  function start() {
    new ResizeObserver(tell).observe(root);
    tell();
    pagefellow.math();
  }
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", start);
  else start();

  // Links open in a tab of their own: in the frame, most sites refuse to show.
  addEventListener(
    "click",
    (event) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!link || link.target || link.getAttribute("href").startsWith("#")) return;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    },
    true,
  );
})();
