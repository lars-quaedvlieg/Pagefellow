# Explainers

An explainer is one self-contained HTML page, shown inside a hub page like a figure: something
to play with rather than read — a slider that reshapes a function, a step-through of an
algorithm, a diagram that rearranges as you pick a case, a 3D scene to turn around. The page shows
it in a sandboxed frame, as wide as the text (or the window, full size) and as tall as it is,
in the page's light or dark theme.

## Adding one

1. Write the file anywhere in your home or temp folder, starting with `<!doctype html>`.
2. `add_image(file, alt, caption)` keeps it in Pagefellow and gives the Markdown,
   `![Fourier series, interactive](/.files/fourier-1a2b3c4d.html "caption")`.
3. Check it (below), then put that Markdown on a line of its own with `edit_page`.

To change it, edit your file, `add_image` it again (a new address: files never change), and swap
the link with `edit_page`. The old one stays in the history.

## The skeleton

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Fourier series</title>
    <link rel="stylesheet" href="/assets/kit/pagefellow.css" />
    <script src="/assets/kit/pagefellow.js"></script>
  </head>
  <body>
    <!-- plain HTML: the kit makes it look like Pagefellow -->
  </body>
</html>
```

Always load `pagefellow.css` and then `pagefellow.js`, in the head: they give Pagefellow's look, light and dark,
and the right height in the page. Write the rest in the file itself (`<style>`, `<script>`).

## The sandbox: what an explainer can't do

It runs in an origin of its own, with no network:

- **Nothing loads from outside.** `fetch`, XHR, WebSockets, and scripts, styles or fonts from
  anywhere but `/assets/kit/` are blocked. Put the data in the file (a `<script
  type="application/json">` block, or a JS literal), or, for data that changes, take a block's
  (`pagefellow.live`, below). Images: `data:` URLs, or Pagefellow's own
  files (`add_image` them first, then use their `/.files/…` address).
- **No storage, no cookies, no access to the page around it.** `localStorage`,
  `sessionStorage` and IndexedDB throw: keep state in variables.
- **No `eval` or `new Function`**, no forms that submit, no `alert`/`confirm`/`prompt`.
- **Links** open in a new tab (the kit does that); the explainer can't navigate the page.

## The kit

### pagefellow.css

Plain HTML looks like Pagefellow: its font (Geist), text, headings, `code`, tables, buttons,
inputs, `select`, sliders and checkboxes, in both themes. Everything it styles has the lowest
priority, so your own CSS always wins.

- `button.primary` for the main action, `aria-pressed="true"` for a button that's on.
- `.card` (a bordered box), `.row` (things side by side, wrapping), `.stack` (one under
  another), `.muted` (quieter text).
- Colours are CSS variables: `--background`, `--foreground`, `--muted`, `--muted-foreground`,
  `--border`, `--primary`, `--primary-foreground`, `--accent`, `--card`, `--radius`, the chart
  series `--series-1` … `--series-8` (in that order, never cycled), and the status colours
  `--status-good`, `--status-warning`, `--status-serious`, `--status-critical`.
  **Use them, never fixed colours**: then light and dark both work by themselves. A status is
  always an icon or a word too, never colour alone.

### pagefellow.js

- `pagefellow.dark` — whether the page is dark now.
- `pagefellow.onTheme(fn)` — `fn(dark)` when the theme changes. CSS follows by itself; code that
  draws with colours it read (canvas, D3, three.js) must draw again here.
- `pagefellow.color(name)` — a hub colour as `#rrggbb` (`rgba(…)` if see-through), for canvas, SVG
  attributes and three.js: `pagefellow.color("series-1")`, `pagefellow.color("foreground")`.
- `pagefellow.series()` — the eight series colours, in order.
- `pagefellow.math(element)` — draws `$…$` and `$$…$$` in `element` (the whole page at load) once
  KaTeX is loaded (below). Call it after putting new text with math in the page.
- `pagefellow.live(name, config, fn)` — a block's live data, to draw your own way (a three.js scene
  of a connector's numbers): `fn(panel, problem)` now and each time it changes, `panel` as the
  connector returns it (`{title, views: [...]}`, the views in `connector_guide`), `problem` a
  sentence when it can't. `config` is the block's YAML, as a page would have it
  (`pagefellow.live("machine-status", "show: [load]", draw)`). The page runs it as it runs its own
  blocks; for a guest, only a block that's in the page, with that config. A page it names (a
  connector's `PagePath`) may be `.`, the page the explainer is on, or `..`, the one that page is
  inside: the same explainer then works on every page it's put in, and after they move. Don't write
  a page's address into it, nor in its address (`?page=…`): that one doesn't follow a move.
- `pagefellow.page` — the path of the page the explainer is on (`recipes/shakshuka`; a page with
  pages inside: `recipes/index`), as it is now; `null` outside a page. For an explainer that shows
  something about its own page (that recipe among all of them).

### Size

- **Height:** the frame is as tall as the explainer's `<html>`. Don't make `html`/`body` 100%
  tall; give a canvas or a scene a height of its own (`height: 360px`, or an `aspect-ratio`).
  Full size, the frame is the window's height. (A page can also fix it: `![…|100%x600](…)`.)
- **Width:** the page's text column (about 700 px on a laptop, 340 px on a phone) or, full size,
  the window. Make it work from 320 px: `.row` wraps, SVGs get a `viewBox`, and a canvas
  redraws at its new size (a `ResizeObserver`).

### Libraries

Only these (ask the person if an explainer needs another: it goes into the kit). Load them with these
tags, never with `import`: a sign-in in front of Pagefellow stops what a module imports.

- **D3 7**: `<script src="/assets/kit/d3@7/d3.min.js"></script>` → `d3`.
- **three.js r186**: `<script src="/assets/kit/three@0.186/three.min.js"></script>` → `THREE`, with
  `THREE.OrbitControls`. Its other addons aren't there.
- **KaTeX 0.18**, for math:

  ```html
  <link rel="stylesheet" href="/assets/kit/katex@0.18/katex.min.css" />
  <script src="/assets/kit/katex@0.18/katex.min.js"></script>
  <script src="/assets/kit/katex@0.18/contrib/auto-render.min.js"></script>
  ```

  `$…$` and `$$…$$` in the page are drawn when it loads; `katex.render(tex, element)` for one
  formula; `pagefellow.math(element)` after changing the page.

## Making it good

- One idea per explainer. Each control changes one thing, and the picture answers at once.
- Label what's shown, with units; show a slider's value beside it.
- Native controls (`button`, `input type="range"`, `select`) work with a keyboard and on
  touch. For dragging, use pointer events (not mouse events) and `touch-action: none` on what's
  dragged — only there, so the page still scrolls on a phone.
- Animations: a play/pause button, not autoplay forever; under `prefers-reduced-motion`, start
  paused.

## Checking it

After `add_image`, open the file in a headless browser on this machine (Playwright's Chromium, or
any other there is) — Pagefellow answers there without a sign-in, on its own port (8790 unless it was
given another), e.g. `http://127.0.0.1:8790/.files/fourier-1a2b3c4d.html#dark` (`#light` /
`#dark` picks the theme).

- Screenshots in light and dark, at 700 px and 360 px wide: nothing overlaps, is cut off, or
  is unreadable in either theme.
- Try the controls (click, drag, type) and check the result changes.
- No errors in the console (a blocked fetch or script shows there as a CSP violation).
