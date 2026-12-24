# Files in pages — `src/pagefellow/files/`

Images, Plotly figures, explainers and any other file a page shows, kept in `content/.files/` and named by their
bytes. The app's half is `web/src/files/`; adding one from the editor is `web/src/editor/uploads.ts`,
with a comment `web/src/comments/Attachments.tsx`.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | `FileStore`: images, Plotly figures, explainers and any other file (`/file`) in pages, in `content/.files/`, named by their bytes; what a file is, from its bytes; files go when no page or comment links to them, and come back (from the history) when one does. |
| `explainers.md` | How agents write explainers (`explainer_guide`): the sandbox, the kit, the libraries, checking one. |
| `routes.py`, `schemas.py` | `POST /api/files` (adding one) and `/.files/<name>` (`files_router`, outside `/api`: pages link there), each file sent with the headers that keep it what it is (`files_response`, `explainer_policy`). |
| `tools.py` | The agents' MCP tools for it: `add_image`, `add_file`, `explainer_guide`. Added to the server by `mcp_server.build`. |

## In the app

| Path | Job |
|---|---|
| `web/src/files/ImageViewer.tsx` | A picture full size over the page (a Plotly figure as big as the window), or several to go through; `image-viewer.ts` opens it from anywhere. |
| `PlotlyFigure.tsx`, `FigureFile.tsx` | A Plotly figure, drawn in Pagefellow's look (loads plotly.js with the first one); a figure file from `/.files/`. |
| `PdfFile.tsx`, `MediaFile.tsx`, `OtherFile.tsx`, `FileBar.tsx`, `FileProblem.tsx` | Files in pages (`/file`): a PDF's pages (pdf.js, loaded with the first one), a video or sound player, text highlighted or a card to download; the bar with a file's name and its buttons. |
| `ExplainerFrame.tsx` | An explainer in its sandboxed frame: the page's theme and the blocks' live data it asks for in, its height out, the figure's buttons in its corner. |
| `figures.ts` | What a `/.files/` or `/.recordings/` link shows: a picture, figure, file or recording. `kinds.ts`: a file's icon, by its extension. |

## Tests

`tests/test_files.py`; in a browser, `web/e2e/images.spec.ts`, `figures.spec.ts`, `file-blocks.spec.ts`,
`explainers.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

### Images: one hidden folder, root-relative links, names from their bytes
- `![alt](/.files/chart-3f9a2c1b.png)`. **One folder, not one per page:** moving a page never
  breaks its images and needs no moving of files; VS Code's preview (content folder as root) finds
  them too. Hidden, so the page tree doesn't show it; in the content history like the pages.
- **Named by the file's name plus a hash of its bytes:** the same image is kept once, and a name
  never changes what it shows, so browsers may cache it forever (`immutable`).
- **What a file is comes from its bytes** (PNG, JPEG, GIF, WebP, AVIF, SVG), never its name or the
  browser's type; 25 MB at most, refused while it streams in. SVGs are served with a CSP sandbox,
  so one opened by itself can't run scripts; `nosniff` on all.
- **In the editor:** an image alone on its line is a block (shown below its Markdown while that
  line is edited, like display math); in running text it's inline. Its height changes when it
  loads, so the editor re-measures then. Dropped beside the text, the nearest place counts.
- **Agents:** `add_image` takes a file on the machine (home or temp folder) and gives the Markdown,
  with a caption if they give one (where the data comes from). Plotly figures too (below).
- **Images follow the pages** (`FileStore` is a page observer, like comments): a save that takes
  away the last link to an image deletes it — committed to the history first, so never lost —
  and a link that comes back (undo, an older version restored, an agent) brings it back from
  the history; meanwhile `/.files/<name>` serves it from there, so an undone image shows at once.
  Deleting a page sweeps up images no page links to, except ones added in the last 10 minutes
  (on their way into a page). Without a history nothing is deleted. A comment's links count as a page's do;
  what only a deleted comment linked to goes with the next sweep.
- **Alternative:** images beside each page (`notes/.files/…`, relative links) — moves would have
  to move files and rewrite links.
- **Size and caption, Obsidian's way:** `![A chart|50%](src "Loss over a day")` — a size after the last
  `|` of the alt text (`50%` of the page's width, `300` px, `300x200`), the caption as the image's title
  (standard Markdown: elsewhere it's a tooltip). A block image is a `figure` with a `figcaption`; the
  alt text without the size is what screen readers read. **Alternative:** Pandoc's `{width=50%}` after
  the image — shows as stray text in renderers that don't know it. While a block image's line is
  edited, buttons under it (25/50/75 %, Full, caption) rewrite that Markdown.
- **In a table's cell** (`table.ts`): the picture inline, its size written `\|60` (GitHub's rule: a bare
  `|` ends the cell), its caption as its tooltip; a click shows it full size (`TableWidget`). A chart or
  an explainer there shows as its alt text: they're drawn by React, on a line of their own.
- **Full size** (`web/src/files/ImageViewer.tsx`, opened through `image-viewer.ts`, a tiny store,
  since the editor's images are DOM and connectors' are React): a dialog over the page, the picture
  as large as fits the window; a click on it shows its real size to scroll around in; a click beside
  it, the ✕ or Escape closes it. Reading, a click on an image opens it. Editing, a click edits it (as
  with links), so it opens with Ctrl/⌘ + click or the button in a block image's corner (on hover; on
  touch screens while it's edited). A connector's picture opens with a click either way: it isn't
  the page's text. The pictures attached to a comment open together (`viewImages`): the arrows at the
  sides, their keys or a swipe show the next, after the last the first. **Alternative:** a lightbox library
  (yet-another-react-lightbox) — pinch zoom, sliding; more than a few pictures need, and the shadcn dialog
  already looks like the app.

### Plotly figures: kept and linked like images, drawn by plotly.js in Pagefellow's look
- **Why** (2026-10-06): the research pages want interactive figures made in Python (Plotly
  Express), and the person wants Plotly's whole suite: every chart type, tile maps, 3D, animations.
- **In pages a figure is a file, like an image:** `fig.write_json(path)`, then `add_image` (MCP),
  a paste or drop, or `/image` keeps it as `/.files/<name>-<hash>.plotly.json`, linked with the
  image syntax, `![Firms by sector|50%](/.files/… "Source: Eurostat")`. So size, caption, columns,
  full size, the history, going with its last link and guests seeing it only on shared pages are
  all the image's. It's recognised by what's in it (a JSON object with a `data` list of traces)
  and served as `application/vnd.plotly.v1+json`, `nosniff`. Other Markdown renderers show the
  link as a broken image. **Alternative:** the figure's JSON in a fenced block — figures are
  thousands of lines: unreadable pages, a noisy history.
- **From connectors:** a `Plotly` view (`Plotly.of_figure(fig)`, its template left out), for
  figures that change (training runs, jobs). A connector that redraws a figure file whenever a
  script rewrites it needs nothing more from Pagefellow.
- **The look** (`lib/plotly-theme.ts`, pure, unit-tested): the figure's template gives way to 
  Pagefellow's (transparent background, Pagefellow's font, quiet axes, the eight `--series-*` colours, hover
  labels like popovers, dark map tiles in dark). Plotly Express writes the template's colours into
  every trace, so Plotly's default palettes (plotly.py's, and plotly.js's own D3 one) become 
  Pagefellow's series wherever they appear, by position, and its default scales (Plasma, PiYG) the
  dataviz guide's blue ramp and a blue–grey–red diverging scale, each with steps of its own for
  dark. Colours picked on purpose stay. The width is the box's; the height the page's (`|600x400`),
  else `layout.height`, else 450 px; margins tighter than Plotly's 80–100 px (axes, legends and
  colour bars make their own room).
- **Clicks are the figure's** (hover, zoom, legend, 3D, maps), even while editing, so its toolbar
  (Plotly's modebar) gets "Edit its Markdown" and "View full size"; a click on its caption edits
  too. In running text a figure is a chip that opens it full size. On touch screens a figure in a
  page doesn't take drags (the page scrolls) and its toolbar is short; full size, it's all there.
- **plotly.js-dist-min, the full bundle** (every trace type; 4.65 MB, 1.42 MB gzipped), loaded
  only with a page's first figure. **Not react-plotly.js:** it brings the whole plotly.js source
  package (~98 MB, ~250 packages) as a peer dependency, for what's a few lines here (`Plotly.react`
  one drawing at a time, `purge` when it goes).
- **What a figure may fetch:** unlike a Vega spec (nothing), a Plotly figure loads map tiles from
  the tile servers it names, world shapes from cdn.plot.ly, and pictures in `layout.images` — the
  person's call, for the whole suite. No code runs from a figure (it's JSON; Plotly's links are
  http(s) and mailto only). **Off:** Plotly 4's "Share chart…" button, which sends the figure's
  data to Plotly's cloud (`showSendToCloud: false`, no `plotlyServerURL`).
- **Not yet:** a table view of a figure's data, as Vega views have.

### Files: any file, linked like an image, shown as far as the browser can
- `![Annual report.pdf](/.files/annual-report-5e6f7a8b.pdf)`, from `/file`, a drop or a paste (or
  an agent's `add_file`). The embed syntax Obsidian uses for a PDF; the link text is the file's
  name, extension and all, which a download is called too. Kept, named and followed like images.
- **What it is still comes from its bytes:** a PDF, an MP4/MOV/WebM video, an M4A/MP3/WAV/Ogg/FLAC
  sound, or UTF-8 text (no control characters) keeping a code or data extension it came with
  (`.py`, `.csv`; else `.txt`). Anything else keeps the extension it came with, never one 
  Pagefellow shows (a `.pdf` that isn't one is a `.bin`). `/image` still takes only pictures and figures,
  so a mistake there says so; `/file`, drops and pastes take anything.
- **Served as what it is, and nothing runs:** text is `text/plain` with a CSP sandbox (a script or
  page in it stays text); anything else is `application/octet-stream`, `attachment`, sandboxed.
  PDFs, videos and sounds are served inline (and in ranges: a video seeks), so a download opens
  in the browser's own viewer. `HEAD` answers too.
- **PDFs are drawn by pdf.js** (Mozilla's, `pdfjs-dist`), not the browser's viewer in a frame:
  Chrome on Android can't show a PDF in a page. Its pages are one under another in a box that
  scrolls; each is drawn only while it's near the box's view (a 67-page paper keeps about three
  canvases, so a phone's memory lasts), with pdf.js's text layer over it to select and copy.
  pdf.js's fonts, character maps, colour profiles and decoders are Pagefellow's own
  (`/assets/pdfjs/`, from `vite.config.ts`). Not drawn: links and forms in a PDF (the download
  opens it whole).
- **Video and sound** use the browser's players; a format it can't play says so, beside the
  download. **Text** shows its first 256 kB, highlighted by its extension (the request for its
  start also says its type and size); **anything else** is a card: what kind, its size, Download.
- **Alternative:** the browser's own PDF viewer in an `<iframe>` (no library), but Chrome on
  Android shows nothing there.

### Explainers: an agent's HTML page, run sandboxed in a frame in the page
- **Why** (2026-10-18): the person wants agents to explain things the way Karpathy suggests —
  bespoke, throwaway interactive pages (a slider that reshapes a function, a step-through, a 3D
  scene) rather than more text. A fixed set of widgets would never be flexible enough: the point
  is arbitrary code, so the work is in making it safe and making it look like Pagefellow.
- **A file, like a figure:** an HTML page starting with `<!doctype html>` (`kind_of`), kept in
  `.files/` and linked with the image syntax, `![Fourier series, interactive](/.files/fourier-1a2b3c4d.html)`;
  so size, caption, full size, the history, going with its last link and guests seeing it only on
  shared pages are all the image's. Agents add it with `add_image` and read `explainer_guide`
  (`explainers.md`) first. Only Pagefellow's own `/.files/…html` is shown as an explainer, never
  another site's page.
- **The sandbox** (`api.py`, `explainer_policy`): served with a CSP that starts with `sandbox
  allow-scripts` — an origin of its own even when opened by itself, so it can't read Pagefellow's
  cookies, storage or pages, or call the API as the person — and `default-src 'none'`: no fetch,
  no scripts, styles or images but its own and Pagefellow's kit (`/assets/kit/`) and files; no
  `eval`, forms, or framing outside Pagefellow. The frame has the same sandbox. Links open in a new
  tab (`allow-popups`): a framed site would mostly refuse to show. What an explainer can leak is
  only what's in it, which its author had anyway. Tested in a real browser
  (`e2e/explainers.spec.ts`: the API, cookies, storage, the page around it, other sites' scripts,
  `eval` and leaving are all refused).
- **The kit** (`web/kit/`, built by `vite.config.ts` into `/assets/kit/`): `pagefellow.css` (Pagefellow's
  colours from `tokens.css`, its font, plain HTML styled like Pagefellow, all `:where()` so the
  explainer's own CSS wins), `pagefellow.js` (`pagefellow.dark`, `onTheme`, `color()` as sRGB for canvas and
  three.js, `series()`, `math()`; links to new tabs) and D3, three.js and KaTeX in folders named
  for their version line (`d3@7`, `three@0.186`), so explainers keep working across upgrades
  until a line is dropped. Self-hosted, never a CDN (the person's call: one more library goes
  into the kit). **Plain scripts and styles only:** what a module imports, and a font that CSS
  fetches, go without cookies and so don't get past Access (below). three.js and its OrbitControls
  are bundled into one script that sets `THREE` (`kit/three.js`), and fonts are inlined (data:
  URLs). **The kit sends no `Access-Control-Allow-Origin`**, so an `import` fails on the machine as well,
  where agents check what they made. With that header (9 and 10 December 2026) it worked there,
  and the first 3D explainer stayed blank for the person.
- **Theme in, height out:** the frame's address says the theme at first (`#dark`), then a message
  (`{pagefellow: "theme"}`) when it changes, so the explainer isn't loaded again; the kit reports the
  height of its `<html>` (`{pagefellow: "height"}`, 60–4000 px; 450 px until it does, or the page's own
  `|600x400`). Messages are checked to come from that frame.
- **Live data in** (2026-12-12, the person's ask: a map of the agents at work, "I really like three.js for
  stuff like this"): an explainer has no network, so it couldn't show data that changes. Now it asks the
  page for a block's (`pagefellow.live(name, config, fn)`, `{pagefellow: "live"}`), and the frame runs
  that block as the page runs its own (`live.watch`, over the one `/api/live`) and sends each update in
  (`{pagefellow: "data"}`). It's no new way in: the person's own blocks run anywhere anyway, and a
  guest's run only if the page has that block with that config (`sharing/guests.py`), so an explainer gets
  what a block in its page would show them. **Alternative:** a three.js view among connectors' views.
  **Why not:** a connector ships no code (views only); an explainer is where an agent's own drawing goes.
- **Behind Cloudflare Access:** the frame's own requests (the kit, Pagefellow's files) come from its
  sandboxed origin, so the browser counts them as another site's. Scripts, styles and images carry
  the `CF_Authorization` cookie only if it's `SameSite=None`, so both Access apps have it that way
  (Cloudflare's default). The dev hub's app had `Lax` until 2026-12-10: there they got the sign-in page, and
  explainers went without the kit. What needs CORS (`import`, `fetch`, fonts) never has the cookie.
  Cloudflare's log shows all three (8 to 10 December 2026). A device with WARP on may get in on its
  client session instead (**Authenticate with Cloudflare One Client**, on for both apps; seen
  2026-10-18: a phone loaded an explainer and all of its kit through the dev hub).
- **What that cookie lets other sites do:** their requests carry it too, so Pagefellow refuses whatever could
  change something, and any WebSocket, when the browser says it comes from another site (`Sec-Fetch-Site`,
  else `Origin`; `OtherSites` in `front_door.py`, 2026-12-11). No other site can show Pagefellow in a frame
  either (`X-Frame-Options`), where a click meant for its page would land on a button of Pagefellow's.
  Programs send neither header, and get in. Until then only routes that take JSON were safe: FastAPI takes
  it only from a request that says it's JSON, which another site may not say without Pagefellow's permission
  (CORS), which it never gives. Adding a file, restoring a version and approving an agent's run take no
  JSON, and one rule in front of every route can't be forgotten by the next one.
- **Pagefellow's own port answers to this machine's names only** (`OwnNames`, 2026-12-11): a web page in a
  browser on the machine could otherwise reach it under its own name (DNS rebinding) and be the person.
  `PAGEFELLOW_HOSTS` adds names, for a hub whose own port sits behind a tunnel with a sign-in of its own.
