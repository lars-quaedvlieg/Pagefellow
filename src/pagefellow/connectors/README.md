# Connectors and live blocks — `src/pagefellow/connectors/`

A fenced block named after a connector shows its data, live where it sends new data by itself. `__init__.py` is
what a connector's author writes against (with `pagefellow.views`, what it returns): **its names stay where they
are**, as connectors written in hubs import them. The app's half is `web/src/connectors/`.

## On the server

| Module | Job |
|---|---|
| `live.py` | `LiveRuns`: each connector block run once for everyone looking at it; the latest update to each, then every new one. |
| `places.py` | Pages a block names (`PagePath`): `.` from the block's page and old addresses made the page's address now, before it runs (`placed`); blocks naming a page rewritten when it moves (`relocated`). |
| `routes.py`, `schemas.py` | `/api/connectors…` (the list; a block run once) and `/api/live`, the WebSocket a tab watches its blocks over (`LiveSession`). |
| `tools.py` | The agents' MCP tools for it: `list_connectors`, `try_connector`, `connector_guide`, `read_connector`, `write_connector`. Added to the server by `mcp_server.build`. |
| `scripts.py`, `runner.py` | Connectors written in Pagefellow (`content/.connectors/`), each run in a process of its own. |
| `guide.md` | How agents write a connector (`connector_guide`). |
| the rest | The built-in connectors (`metrics.py` is a good live example, `git.py` a plain one). |

## In the app

| Path | Job |
|---|---|
| `web/src/connectors/` | `ConnectorBlock` (card: live / updated / reconnecting, rerun), `use-connector`, `live.ts` (the tab's one live connection), `views/` that draw the view model (`ChartView` loads Recharts with the first chart, `VegaView` Vega with the first Vega-Lite view, `PlotlyView` a connector's Plotly figure; Markdown is `components/RenderedMarkdown`). |

## Tests

`tests/test_connectors.py`, `test_live.py`, `test_live_connectors.py`, `test_places.py`, `test_scripts.py`, `test_views.py`; in a
browser, `web/e2e/live.spec.ts`, `connector-files.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

### Connectors: Python functions returning a fixed view model
- **Alternative:** every connector ships its own JavaScript view.
- **Why not:** writing one would need frontend code and a build. Instead a connector returns
  stats / meters / tables / facts / notes / sections and Pagefellow draws them (like Grafana panels
  or Streamlit). Connectors stay pure Python — easy for agents to write later (MCP).
- **General views, still data:** `markdown` (drawn like a page by the same read-only editor as
  columns; its fences never start connectors), `code`, `image` (a data URL or `/.files/…`; no
  outside URLs), `vega` (any Vega-Lite chart, lazy-loaded; expressions interpreted with
  vega-interpreter, never compiled; the loader refuses URLs; themed from Pagefellow's tokens),
  `plotly` (any Plotly figure; see "Plotly figures" in `../files/README.md`). With
  these a connector can show nearly anything without shipping code to the browser.
  **Not yet:** a sandboxed view of a connector's own HTML/JS (3D, maps), if that's ever wanted.
- **Page text inside a card:** the connector card isn't `not-prose` as a whole (Typography can't
  restart inside it); its header and each non-Markdown view opt out themselves.
- **Config:** YAML in the fence, validated by the connector's Pydantic model with unknown keys
  forbidden, so typos are errors with a message instead of silently ignored.
- **Discovery:** Python entry points (`pagefellow.connectors`), so another package (a job scheduler, say)
  can provide connectors without Pagefellow knowing about it.
- **Built-ins use libraries, not hand parsing:** psutil (the machine's metrics), pygit2 (git — reads the
  repository directly, so no git process runs and a repo's config or hooks can't execute),
  `systemctl show` (stable key=value output).
- **Status** is always icon (a distinct shape) + word, never colour alone.

### Pages a block names follow moves: `PagePath`, `.` for its own page (2026-12-16)
- **Why:** the person tidied their pages into new folders, and three blocks over pages (a library of
  papers, a bookshelf, recipe cards) broke: each named its folder, by default or in its config, and
  showed "No pages inside … yet". The links on the pages had followed; the blocks hadn't.
- **A field type, `PagePath`** (a `str` whose JSON Schema says `format: page`), so Pagefellow knows which
  config keys are pages without knowing the connector. `.` is the block's page, `..` the one it's inside,
  anything else from the top. Before a block runs, Pagefellow writes them into its config as addresses
  from the top as they are now (`placed`, `PageStore.where_now`: an old address leads where the page went):
  the connector never resolves a page itself, and needs nothing from Pagefellow's state. The page comes
  with each watch (`Watch.page`, which guests' blocks had already), also from an explainer
  (`ExplainerFrame`, which knows its page); `try_connector` and `POST /api/connectors/…` take one.
- **A move rewrites a block that names a page from the top** (`relocated`, as `PageStore.relocate`, called
  beside the links in `_update_links`), only that key's line, keeping its style; `.` and `..` stay. A block with no
  `PagePath` field, or a fence no connector has, is never touched.
- **An explainer knows its page** (`pagefellow.page`, in its address beside the theme), so one explainer
  serves every page it's put in (a recipe's card among all of them) without `?r=<page>` in its address,
  which no move updates.
- **Alternatives:** the connector looks up moves in the state database itself (a stopgap the person's
  connectors had for a day: every connector would repeat it, reading Pagefellow's private tables);
  rewriting every string in a block's YAML that looks like a page address (blocks hold other paths:
  files under `~/projects`, URLs).

### Connectors written in Pagefellow: files in `.connectors/`, each run in a process of its own
- **Where:** `content/.connectors/<name>.py`, written by agents (`write_connector`) or by hand.
  In the content folder, so they're in its history (attributed, undoable) and shared by dev and
  prod like the pages. The same code as a built-in connector, with a PEP 723 header for packages.
- **How they run** (`connectors/scripts.py`, `connectors/runner.py`): `uv run` with the file's own
  packages plus pydantic and PyYAML, Pagefellow's code on PYTHONPATH; the runner answers in JSON
  lines (describe; then a panel per update). Every one streams to Pagefellow, refreshing or live.
  **Why a process:** any package without touching Pagefellow's environment (uv caches one per set);
  a connector that hangs, crashes or leaks takes only itself down; changed code is just the next
  process (no restart, no stale modules). **Cost:** ~0.3 s to start; a block keeps its process
  while it's shown. **Alternative:** importing the files into Pagefellow: faster, but no packages of
  their own, and one bad file could block or crash Pagefellow.
- **Picked up live:** a watcher re-describes a changed file; its blocks start over with the new
  code (`LiveRuns.reload`) and open pages fetch the connector list again (`ContentWatcher.announce`).
  A file that doesn't load is left out, with why (`list_connectors` shows it).
- Built-in names can't be taken; agents can't delete connectors (as with pages).

### Live blocks: Pagefellow runs each block once, and pushes what's new over one WebSocket per tab
- A connector is a function (run again every `refresh` seconds) or an async generator (yields a
  new panel whenever its data changes: a file growing, a job reporting). `pagefellow.connectors.live` runs a block
  — connector + config text — once for everyone looking at it: the phone and the laptop share
  one run and one chart history. A newcomer gets the latest update at once.
- **Before:** each browser polled `/api/connectors/{name}`. Nothing could arrive by itself, every
  open tab ran the connector again, and a chart had no history.
- **One WebSocket per tab, not an SSE stream per block:** browsers allow 6 connections per host on
  HTTP/1.1 (local access, the tests), so a page with several live blocks would stall; and blocks
  come and go as the page is edited, which a socket says in one message. One SSE stream per tab
  with subscriptions by POST works too, with more moving parts (client ids, a subscribe that can
  arrive before the stream). The browser reconnects with backoff and asks for every block again.
- **Updates are whole panels, newest only:** a tab that falls behind skips to the newest, so
  nothing piles up. If panels grow big (long charts), send JSON patches instead (later).
- **Not recorded while nobody looks:** recording the machine's metrics all the time (so a chart would open with its
  past) was built and taken out again (2026-10-03) — sampling only while a page shows it is enough.
- **A run lingers 30 s after its last viewer**, so navigating away and back keeps a chart's
  history; then it stops (a live connector's history starts over next time).
- **The socket checks Origin:** a page on another site can't open it with the person's cookies
  (programs that send no Origin are let in; refusals are logged with both hosts).

### Charts: a `chart` view, drawn with shadcn's chart (Recharts)
- **Alternative:** Vega-Lite specs from connectors (Altair in Python). **Why not (yet):** connectors
  stay typed and simple (x values, named series, a unit), the look matches the rest of the UI,
  and redrawing for a live update is cheap. Vega-Lite stays the escape hatch for unusual charts.
- Follows the dataviz guide: one y axis per chart (two units → two charts), 2px lines, a light wash
  under areas, round ticks (d3-scale's `nice`), a crosshair tooltip with every series, the latest
  values as text, and a table view. Eight series colours in a fixed order (`--series-*`), checked
  with the guide's palette validator against the connector card in both themes.
