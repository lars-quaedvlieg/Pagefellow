# Architecture

How Pagefellow is put together, and why — including the alternatives that were weighed.
For running it, see the [README](../README.md) and the example in [deploy/](../deploy/README.md);
for rules agents follow, [AGENTS.md](../AGENTS.md).

Many decisions below carry a date (all in 2026), and some say whose call they were. "The person" is
whoever Pagefellow is for, as in the code: Pagefellow was made for one person, on a Raspberry Pi 5, and the
record keeps their reasons. "The machine" is the one Pagefellow runs on, and "a hub" is one Pagefellow
running, with its folder of pages. Addresses are written
`hub.example.com` (the live hub) and `hub-dev.example.com` (a dev hub beside it, as `deploy/README.md`
sets up).

## The big picture

```
browser → Cloudflare Access → tunnel → cloudflared on the machine     (with a sign-in; README, "Sign-in")
  → hub backend (FastAPI, 127.0.0.1:8790 prod / :8791 dev)
      /api/tree, /api/pages/…, /api/search    pages: Markdown files in the content folder
      PUT/POST/PATCH/DELETE /api/pages…,        …saved, created, moved, deleted (into the trash); each session
        PATCH/DELETE /api/folders/…              a commit in the content folder's git history
      /api/trash, POST …/{id}/restore           deleted pages, a week (content/.trash/); restore; DELETE: for good, or all
      /api/connectors, /api/connectors/{name}  Python connectors: the list; one run (for programs)
      /api/live (WebSocket)                     the page's connector blocks, kept up to date by Pagefellow
      /api/mcp (MCP, Streamable HTTP)           agents on the machine: pages, comments, connectors, images
      POST /api/files, /.files/<name>            images and files in pages: upload; served (content/.files/)
      /api/starred, /api/recent                 the person's starred and recently opened pages (content/.pagefellow/state.sqlite)
      PATCH /api/folder-settings                how a folder shows: its order, whether it's a space (.folder.yaml)
      /api/events                              "these files changed", and an agent's every step (server-sent events)
      /api/info                                dev or prod, and the commit served
      /api/offline, /api/signin                what a device keeps for offline use (to fetch what changed); signing in again
      /api/agent-runs/{run}/{action}           @agent asks in comments: approve, decline, stop, retry
      /api/agent-settings                      what @agent asks run with unless the person chooses (model, effort, MCP servers)
      /api/inbox, PUT /api/inbox/read          every thread on every page (POST: only those the device doesn't have); up to when the person read each (state.sqlite)
      PUT/DELETE /api/notifications/devices    the devices that get notifications (state.sqlite); POST …/test: one to this device
      /api/sources, /api/sources/lookup         what pages cite (content/.sources/library.json); a source's details from a DOI, arXiv or a page
      /api/recordings/{id}/live (WebSocket)    a recording: its sound in, its words out, then its page
      DELETE /api/recordings/{id}, /.recordings/<id>.ogg   deleting one for good; its sound (content/.recordings/)
      POST /api/recordings/{id}/file            a sound from another recorder, in parts: a recording too
      /api/recordings/{id}[/write-up|/place]    how far it's written down, whether Claude is writing it up, trying that again; the folder it may belong in
      everything else                          the built frontend (web/dist)
  browser: the page is a live-preview editor (CodeMirror 6): rendered Markdown, the source
           showing where the cursor is; fences drawn by React views (code, diagrams, connectors)
           The person's is an installable app (PWA) that works offline: a service worker keeps the
           frontend, IndexedDB the pages, comments and edits made offline (see "Offline" in `src/pagefellow/offline/README.md`)
```

**The server never renders Markdown.** It hands out the text; the browser renders it, in the
editor. There is exactly one renderer, so what you edit can never disagree with what you read.

## How the code is laid out: by feature

A feature (comments, the trash, sources, …) keeps everything it needs in a folder of its own, named the same on
both sides: `src/pagefellow/<feature>/` on the server, `web/src/<feature>/` in the app. Told "work on comments",
an agent (or a person) finds all of it there, and two people working on two features don't touch the same files.
What every feature uses — pages, folders, the index, the state, the app's frame — is the core, at the top of
both trees.

A feature's server folder has, as it needs them:

| File | What it holds |
|---|---|
| `__init__.py` | The feature itself: its store or its seam (`CommentStore`, `Trash`, `Agents`). Its import path is the feature's name (`pagefellow.comments`). |
| `routes.py` | Its `/api` routes: `router(hub)`, included by `app.create_app` before the core's (`api.py`), which ends in the catch-all for unknown paths. |
| `schemas.py` | What those routes return and take (Pydantic). The core's are `pagefellow/schemas.py`. |
| `tools.py` | Its MCP tools for agents: `add_tools(tool, …)`, called by `mcp_server.build`. What all tools share is `tooling.py`. |
| `README.md` | What's in it, on both sides, its tests, and **its decisions**: why it's built this way and what was weighed. |

Its tests keep their trees: `tests/test_<feature>.py` and `web/e2e/<feature>.spec.ts`. A new feature starts
as a copy of the folder that fits it best: `trash/` is a small one, `comments/` a full one, `agents/` one a hub
can be without.

| Feature | Server | App | Its README |
|---|---|---|---|
| Comments, suggestions, the inbox | `comments/` | `comments/`, `inbox/` | [comments](../src/pagefellow/comments/README.md) |
| Sharing with guests | `sharing/` | `sharing/` | [sharing](../src/pagefellow/sharing/README.md) |
| The version history | `history/` | `history/` | [history](../src/pagefellow/history/README.md) |
| Files in pages: images, figures, explainers | `files/` | `files/` | [files](../src/pagefellow/files/README.md) |
| The trash | `trash/` | `trash/` | [trash](../src/pagefellow/trash/README.md) |
| Sources and citations | `sources/` | `sources/` | [sources](../src/pagefellow/sources/README.md) |
| Connectors and live blocks | `connectors/` | `connectors/` | [connectors](../src/pagefellow/connectors/README.md) |
| Offline | `offline/` | `offline/` | [offline](../src/pagefellow/offline/README.md) |
| Shared from other apps | — | `shared-in/` | [shared-in](../web/src/shared-in/README.md) |
| @agent in comments (optional) | `agents/` | `agents/` | [agents](../src/pagefellow/agents/README.md) |
| Recordings (optional) | `recordings/` | `recordings/` | [recordings](../src/pagefellow/recordings/README.md) |
| Notifications (optional) | `notifications/` | `notifications.ts` | [notifications](../src/pagefellow/notifications/README.md) |
| Sign-in (can be swapped) | `signin/` | — | [signin](../src/pagefellow/signin/README.md) |
| The page editor | — | `editor/` | [editor](../web/src/editor/README.md) |

## The core — `src/pagefellow/`

| Module | Job |
|---|---|
| `app.py` | Builds the app from its parts. Kept to assembly only. |
| `api.py` | The core's `/api` routes (the person, pages, folders, starred and recent, search, what changed), thin: ask the store or the watcher; return. Also what every feature's routes share: `body_within`, `same_origin`, and `ERROR_HANDLERS`, which maps the stores' refusals to HTTP statuses once. |
| `context.py` | `Context`: what the routes work with, made once by `create_app`. |
| `schemas.py` | What the core's routes return (Pydantic). FastAPI trims returned objects to these shapes. Each feature's are in its folder. |
| `views.py` | What connectors return: the view model (see Connectors). |
| `pages.py` | `PageStore`: pages on disk — read, save (refused if the page changed since), create, move, delete (into the trash) and restore — safe path handling; a page gets its folder when the first page goes inside it. |
| `front_door.py` | Who's visiting from outside: `FrontDoor`, on the port the sign-in's traffic comes in on, asks the sign-in who each request is from and sends the person to Pagefellow, guests to the guest routes, anyone it doesn't vouch for nowhere. Also what another site open in the same browser can't do (`OtherSites`, on both ports), and which names Pagefellow's own port answers to (`OwnNames`). |
| `properties.py` | A page's properties: YAML front matter at its top (the editor's rule too); `locked`, and setting it. |
| `folders.py` | A folder's settings (`.folder.yaml`): the order of what's in it, whether it's a space; read leniently, written keeping what it doesn't know; how an order follows a move. |
| `brand.py` | What this hub is called, in one place: a fork changes it here (and in `web/src/brand.ts`). |
| `state.py` | `State`: what Pagefellow keeps that isn't content — starred and recent pages, threads read — in `content/.pagefellow/state.sqlite`; migrations that only add. A page observer. |
| `index.py` | `Index`: the pages in SQLite (in memory), brought up to date before each question — the tree, search, whether any page shows an image. What counts as a page (`scan`) and what it's called (`title_of`). |
| `links.py` | Link targets in Markdown, resolved like the web app does; rewritten when pages move. |
| `citations.py` | Citations in a page (`[@key]`, Pandoc's syntax), read as the editor reads them: never in code, math, front matter or addresses. |
| `web_fetch.py` | Fetching from the web for Pagefellow (link titles, sources): the public internet only, checked at every redirect; so much, so long. |
| `mcp_server.py` | The MCP server agents use (mounted at `/api/mcp`): what agents are told, the pages' tools, and each feature's (`<feature>/tools.py`), over the same stores as the browser. |
| `tooling.py` | What every feature's tools share: who the agent is, the stores' refusals passed on as tool errors, what a changed page says back. |
| `events.py` | `ContentWatcher`: one file watcher on the content folder, shared by every open page. |
| `etags.py` | An answer the person's browser has already isn't sent again: a hash on each (its ETag), 304 where it's the same. |
| `content_folder.py` | Where the pages are (`PAGEFELLOW_CONTENT`, else `./content`), and a first run: the folder made, its history started, a first page written. Never into a folder that has pages. |
| `environment.py` | Settings from the environment: dev or prod (`PAGEFELLOW_ENV`), ports, where the built app is, the commit being served; `BadSetting`, which stops Pagefellow with one line that says what to change. |
| `frontend.py` | Serves `web/dist`; every other path gets `index.html`. Each file says how long it may be kept: for good if its name has its hash, else asked for again each time (a cache on the way kept the kit for hours otherwise). |
| `openapi.py` | Writes the OpenAPI schema the frontend's types are generated from. |

**Paths are the security boundary.** `PageStore._location` is the only place a path from
outside becomes a file: every segment is checked, and the result must resolve inside the
content folder (symlinks included) — for reads and writes alike. The tree walk skips hidden
names and folder links (one pointing at a parent would never end). Writes replace a file in
one step (a hidden temp file, then rename), so nobody reads half a page.

**A page with pages inside lives in its folder, as `index.md`**, and its address is the folder's,
with a trailing slash (`/projects/pagefellow/`), so relative links in it resolve into the folder, like
files (`/projects/pagefellow` still opens it). The root address (`/`, Home) is the
top-level `index.md`; without one (every page in a folder), it opens the first page in the sidebar
(`homeOf`), in its place in the browser's history.

## The app's core — `web/src/`

The frame every feature's folder is drawn in; each feature's own is in its README (above).

| Path | Job |
|---|---|
| `App.tsx` | Providers and layout; which palette is open; reacts to content events. |
| `brand.ts` | The hub's name, as in `brand.py`: the app's title, and the names of what the browser keeps. |
| `changes.ts` | What changed at Pagefellow: the tab's one connection to `/api/events`, for everything that shows something of Pagefellow's (`hooks/use-content-events.ts`). |
| `router.tsx` | Page paths ⇄ URLs (`#L12` lines, `#thread-<id>` threads), `PageLink`, `useNavigate`. |
| `components/` | The app's frame: `PageView`, `PageEditor` (the editor + its sync, block views through portals), `AppSidebar`, `TopBar` (save status), `QuickOpen`, `SearchInPages`, `SettingsDialog`. |
| `tree/` | The page tree: `PagesGroup` (its heading's tools: filter, close all, new), `PageTree` (a page with pages inside shows as a folder; dragging to move inside, or to reorder), `TreeMenus` (the "+" and "…" menus, the same items on a right-click), `TreeDialogs` (new, rename, move to), `moving.ts` (the one move both use, with Undo), `trashing.ts` (Move to trash, with Undo). |
| `components/RenderedMarkdown.tsx` | Markdown outside a page, drawn like one by a read-only editor (a connector's Markdown view, a comment); never connectors. |
| `components/SpaceSwitcher.tsx`, `PageListGroup.tsx` | Above the tree: which space it shows; the Starred and Recent lists. |
| `components/PageOutline.tsx` | "On this page": the page's headings beside it on wide screens; jumps to one, marks the one being read. |
| `components/ui/` | shadcn/ui components, generated (`npx shadcn add …`); edit sparingly. |
| `blocks/` | Fence views: `BlockView` picks one; `CodeBlock`, `Mermaid`, `Algorithm` (```algorithm, LaTeX's algpseudocode, parsed in `algorithm.ts`), `BlockMessage`. |
| `hooks/` | Small reusable hooks (page loading, resources, events, shortcuts, line targets…). |
| `lib/` | Pure helpers with tests: `tree.ts` (order, flatten, find), `format.ts` (Intl numbers/times), `pages.ts` (names from titles, paths, the title line), `plotly-theme.ts` (a figure in Pagefellow's look); `chart-tokens.ts` reads the theme for Vega and Plotly. |
| `api.ts` / `api.gen.ts` | API calls; types generated from the backend (`npm run gen:api`). |
| `settings.ts` | The person's settings (theme, bionic reading), per device in the browser's storage; `useSettings`. |
| `theme.ts` | Light or dark: the theme setting, or the device's own for "System"; `useDarkMode` for code that draws its own colours. |
| `tokens.css` | Pagefellow's colours, light and dark: the app's (`index.css`) and explainers' (the kit). |
| `../kit/` | The kit explainers load from `/assets/kit/` (`vite.config.ts` builds it): `pagefellow.js` (theme, colours, height, math, live data), `base.css` (plain HTML in Pagefellow's look), and D3, three.js (bundled from `three.js` here) and KaTeX, each in a folder for its version line. |

## Decisions

The core's; each feature's are in its README (above). Each with what was weighed. "Use what exists, when it keeps enough generality" is the rule
of thumb throughout.

### Saving: autosave, merging with changes made elsewhere
- **What:** a save goes out 800 ms after typing stops. Each page has a `version` (a hash of its
  content); a save names the version it started from and is refused (409, with the page as it is
  now) if the file changed — an agent wrote, it was saved in VS Code.
- **Merging:** `PageSync` keeps the file as last seen plus the unsaved edits (CodeMirror change
  sets). When the file changes, the difference goes into the editor on top of the unsaved edits,
  and those edits move onto the new version — how collaborative editors merge. Nothing is lost on
  either side; their changes don't enter your undo history.
- **One request at a time:** saves and reloads never overlap, so no answer is older than the last
  save. (Taking the page from the app's reload instead would let a reload that raced a save hand
  back the text from before it; content hashes have no order to tell.)
- **Alternatives:** Edit-then-Publish (Confluence) — drafts that live only in the browser and
  conflict at publish time; last write wins — loses an agent's (or your) edit; locks — a page
  stuck while an agent forgets to release it.
- Leaving a page saves what's left (a `keepalive` request); offline edits are kept and retried.

### Page properties: YAML front matter, as Obsidian, Jekyll and Hugo write it
- In the page itself, so properties move with it, are in its history, and agents read them with
  the page. **Alternative:** the folder's `.folder.yaml` (like order and spaces): a page's lock would
  then have to be carried along whenever the page moves.
- **What counts** (`properties.py`, `frontmatter-syntax.ts`, `lib/front-matter.ts`, the same rule
  and the same test cases): `---` on the first line, then YAML-looking lines (no blank lines),
  closed by `---` or `...`. The editor's parser sees one line ahead, so this keeps a page that only
  starts with a rule from becoming front matter.
- **Shown** as a row of properties above the title (click it for its YAML); `# comments` in it are
  never the title.
- **`locked: true`: read-only for agents.** The MCP server refuses edit/write/move/restore on a
  locked page (comments are fine, and its instructions say not to edit the file directly either);
  the index keeps the flag, so the tree shows a lock and its menus offer Lock / Unlock for agents
  (`PUT /api/page-lock`, a change of its own in the history).

### Agents: an MCP server inside Pagefellow (Streamable HTTP at /api/mcp)
- **Alternative:** a separate `pagefellow-mcp` process per agent (stdio) writing the content folder
  itself. **Why not:** two writers to the same files and the same git index, and the open
  editor's merge, comments following their text and the history all live in Pagefellow process.
  Inside Pagefellow, an agent's write is exactly like a browser save, so all of that just works.
- **Edits are exact-text replacements on the page as it is now** (`PageStore.update`, under the
  store's lock), like Claude's own file edits: they merge with someone typing in the page, and
  one that doesn't fit changes nothing. Replacing a whole page needs the version that was read.
- **Who's calling:** an `X-Pagefellow-Agent` header, else the client's own name (`claude-code` → Claude
  Code). Comments are marked AI; commits are authored by the agent.
- **Localhost only:** the MCP SDK refuses Hosts other than localhost (its DNS-rebinding guard),
  so `/api/mcp` through the tunnel is turned away; agents run on the machine. Under `/api`, so it
  can't hide a page called `mcp`.
- **Page history:** `page_history`, `read_page_version` (the text, or with `diff` what that change
  did), `restore_page_version` (a new change, the agent's). Same `PageVersions` as the browser.
- **No deleting pages** (the person's call, 2026-10-04): an agent that thinks a page should go adds
  a comment asking the person to delete it.
- **Connectors:** `connector_guide` (how, plus `views.py`'s source, so it's never out of date),
  `write_connector` (saves `.connectors/<name>.py`, checks it loads, says what to fix),
  `read_connector` (any connector's code: built-in ones are examples), `try_connector`. See
  "Connectors written in Pagefellow" in `src/pagefellow/connectors/README.md`.
- The official MCP SDK (`mcp` 2.x, `MCPServer`); tools are plain functions in a worker thread.

### Pages inside pages (2026-10-21)
- **One kind of thing: pages, and any page can have pages inside** (as in Notion or Confluence).
  On disk a page is `x.md`; one with pages inside is its folder, `x/index.md` beside them. 
  Pagefellow moves `x.md` to `x/index.md` when the first page goes inside (`_make_room`, on create and on
  move, for agents too): the same page at the same address — its relative links are rewritten for
  their new base, links to it are left as they are (`notes/x` and `notes/x/index` are one page),
  and its comments, stars, place in the order and shares come along. With nothing inside any
  more it stays where it is and shows as a page again.
- **Its name is its title**, never its file's: a page without a `# Title` is called by its
  address (`events`; the top's, Home). A folder without `index.md` (made by an agent or by hand)
  still has its page: blank, named after the folder, written by its first edit (`_blank`).
- **The address is the title's** (`address_of`, as the app's `slugify`; numbered if taken, never
  `index`): a page moves to it when its title changes — Rename, a title typed in the page once
  the person is done with it (the cursor leaves its line, the editor loses focus or closes:
  `title-done.ts`; while it's typed the page would move with every save), an agent's write, an
  accepted suggestion. **Old addresses lead on** (`moves` in `pagefellow.state`; the store follows them
  when nothing is there), so links others keep, a guest's, a bookmark, still open the page, and an
  editor still holding the old path keeps saving to it (the open page is keyed by the address it
  was opened at, so it isn't redrawn). A page with pages inside moves, renames and deletes with
  them. **Alternative:** addresses that only change when asked (as until 2026-10-21) — title and
  link drift apart.
- In the sidebar a page with pages inside shows a folder (open or closed; a space's icon for a
  space, the page's own icon if it has one); "Add page inside", dragging onto the middle of any
  page, and "Move to…" (every page) put pages inside. New pages get their address from their
  title (`Fourier séries` → `fourier-series`).
- **Why** (2026-10-21): folders had two names — the folder's (its address) and its page's title
  (what the sidebar showed) — and Pagefellow changed one while showing the other: "Rename folder"
  changed only the address, a page losing its title made the folder "index", and every new folder
  made a page anyway. **Alternatives:** plain folders with no page of their own (Obsidian, a file
  explorer) — but spaces and folders like Events want a home page; keeping folders and patching
  the names — the two names stay. Files stay as they were: nothing to migrate.
- **Moves update links** (`links.py`, in the backend so agents' moves do too): links to a moved
  page lead to its new address, and its own relative links still lead where they did, each in
  its own style. Links are found with a small scanner that skips code, rather than a Markdown
  parser: Python's parsers don't give positions to rewrite at, and the cases are few (inline
  links, reference definitions).
- **Everything kept beside a page follows it** (2026-12-16, after a tidy-up of the person's pages
  broke three blocks, left a thread behind and lost a scheduled task): comments, agent runs, read
  marks, stars, shares and scheduled tasks move with it, also those of a folder's own page that
  nobody wrote (`folder/index`, `index.unwritten`); into the trash, comments and scheduled tasks
  wait there with it and come back with Undo. Blocks follow too: a page a block names (a
  connector's `PagePath`) is rewritten like a link, and `.` names the block's own page
  (`connectors/places.py`). A folder's old address leads on too (`State.forward_folder`: where its
  own page went, else where most of its pages went, for folders moved before their own page was
  kept). An agent that creates a page under a folder's old address gets the folder's new place, and
  is told (`PageStore.in_moved_folder`); a share whose pages are all gone
  says "Gone" in the list of shares. `tests/test_moving_everything.py` moves one of each.
- **An old address waits for a move under way** (2026-12-25): the page's file goes first, and its old address
  leads on only once every page's links are updated (0.2 to 0.5 s with 200 pages on a Raspberry Pi 5). In between, that address opened nothing, or a page that had it
  earlier, and a comment posted then could be lost. So where nothing is found, `PageStore.get` waits for a move
  under way and looks again, and an edit or a comment finds its page and is written while nothing can move
  (`PageStore.still`). **Alternative:** asking the move where it takes the page, without waiting: the comments
  beside the page may not have moved yet.

### Moving: "Move to…" and dragging, one move
- "Move to…" (a searchable folder list, like Ctrl+P) and dragging onto a folder in the tree call
  the same move; the open page follows and a notice offers Undo. Only sensible targets are
  offered (not where it already is, never a folder into itself).
- **Dragging: @dnd-kit/core** — the common React choice, its own pointer and touch handling (a
  long-press on touch screens; native HTML drag and drop is unreliable there). **Alternatives:**
  @dnd-kit/react (its successor, still 0.x), Atlassian's pragmatic-drag-and-drop (Confluence uses
  it; native drag and drop underneath, more wiring). Folders nest, so the innermost folder under
  the pointer wins. Keyboard users use "Move to…" (dnd-kit's keyboard dragging would turn page
  links into "buttons" for screen readers).

### "On this page": an outline beside wide pages
- **Only where there's room:** when the page's own area (beside the sidebar) is 800 px or wider, so
  the text keeps a comfortable column — measured, not the screen's size, since tablets held sideways
  come out a little under or over 1280 depending on the model and its display size. A laptop and a
  tablet sideways have it; a phone or a tablet upright don't. Pages with three or more headings. When
  the comments open beside the page they take its place.
- **From the editor's syntax tree**, so it's the same Markdown the page renders: `#` headings and
  `===` underlines, never a `#` inside code; emphasis, link targets and math marks left out. It's
  recomputed when the text or the parse changes, and only passed on when the headings did.
- **The section being read** is the last heading above a line near the top of the window, from the
  editor's height map (it knows where lines are even off screen). A click scrolls the heading to just
  under the top bar; each entry is also a `#L12` link, for a new tab or to copy.

### Settings: per device, in the browser
- Theme, bionic reading and the comments' width are about the screen they're on (dark on the phone at night, not on
  the laptop), so each device keeps its own, in `localStorage`; no backend. Settings that are
  about Pagefellow itself (shared by every device) would go to the backend when one comes up.
- Bionic reading is a decoration, like the rest of the preview: the page's file never changes.
  Only running text (paragraphs, list items, tasks); code, math, links, headings and bold text
  keep their look. The open-source implementation (text-vide) returns HTML, and the editor
  needs positions, so the rule is ours: about half of each word, as text-vide's middle setting.

### Code highlighting: react-shiki
- First version wired Shiki by hand (curated languages, aliases, loading). Replaced by react-shiki:
  every Shiki language, light/dark via CSS `light-dark()`, React elements instead of injected HTML.
- Loaded with the first page that has code (2026-12-11): it was 229 kB of the app's first download.

### UI: shadcn/ui + Tailwind (+ Typography for page text)
- The de facto standard for polished React apps; components we needed exist (sidebar with
  collapsible groups, command palette, cards, tables, progress, tooltips). Page text uses
  Tailwind Typography (`prose`); blocks opt out with `not-prose`.

### Content updates: watchfiles + FastAPI's built-in server-sent events
- One watcher for all clients; FastAPI sends keep-alive pings, so Cloudflare keeps the stream.
- The browser reloads the sidebar, and the page if its file changed, in place. Comments reload wherever
  they show (`useComments`: the panel beside the page, a thread open in the inbox).
- **Only what changed is sent** (2026-12-10). The app loads what it shows again at each change, and while
  agents worked that was everything, every few seconds: in one evening hour the person's devices loaded
  the inbox 483 times and the sources 259 times, about 100 MB. Now:
  - An agent's step comes with the event itself, so nothing is loaded for it: the app puts it into the
    threads it shows (`movedOn` in `thread-runs.ts`).
  - The app names the threads it has for the inbox (`POST /api/inbox` with their versions, a hash of each
    as it was sent), and gets only the others.
  - Any other answer the browser has already isn't sent again (`etags.py`): the browser keeps it, and 
    Pagefellow answers 304. Not for guests, whose browsers keep nothing.

  Measured on a copy of the pages: the app starting again 549 KB → 20 KB, an agent at work for a minute
  4.3 MB → 0.2 MB, ten saves in a page elsewhere 1.7 MB → 29 KB. **Alternatives:** JSON patches against what
  each device was last sent (Pagefellow has to remember that, and sends everything again after a restart); an
  inbox without the comments' text (a thread would no longer open at once, or offline); version numbers
  counted by Pagefellow (a restart loses the count, a hash is still the same).
- **Pagefellow says each change once, so a gap loses some:** a device that slept, a dropped connection, a
  deploy. Each time the connection is back, everything shown loads again (`changes.ts`; 2026-12-10: an
  answer that came meanwhile only showed after a refresh). The browser gives up for good when something
  else answers (Cloudflare's error page while Pagefellow restarts), so the app tries again itself, and makes
  a new connection after half a minute out of sight. Pagefellow says something on each connection at once, an
  empty change (2026-12-24): Cloudflare holds back that Pagefellow answered until the answer's first bytes, and on a
  quiet hub those were the ping after 15 s, so a phone back from a notification showed the old thread until
  then (measured in the log: back, then loaded 15 to 16 s later). **Alternative:** numbered events and
  `Last-Event-ID`, so Pagefellow repeats what was missed — a log to keep, gone with every restart, to save
  a few small requests.
  The first connection has such a gap too (2026-12-25): the app loaded everything, then connected, and a
  connector that came in between stayed plain code in the page. So the app starts to connect before it loads
  anything (`main.tsx`), and whatever was loaded before the connection opened is loaded again. Measured over 12 starts:
  it was open in time each time, so as many requests as before, none twice. **Alternative:** loading everything again at every first connection, twice the requests.
- **A new folder of comments counts as every page they're on** (2026-12-25, `ContentWatcher.paths_of`): the system
  watches a folder from just after it's made, so a file made in it at once can go unheard. An open page missed the
  first comment in a folder that had none in 5 of 40 tries.
- uvicorn shuts down within 3 s even with open streams (`timeout_graceful_shutdown`).

### Storage: files are the truth; SQLite indexes them, and will keep what isn't content
Three layers, as file-first tools do (Obsidian, SilverBullet, git-backed wikis):
- **Content** — pages, comments, images, sources, and anything *about* them (a folder's order, a space's
  settings, page properties): files in `content/`, in its git history, readable by agents and VS
  Code. The truth.
- **Index** (`index.py`) — what questions across pages need: titles, full-text search, which pages
  show an image. Derived from the files, so losing it loses nothing.
- **State** (`state.py`) — what isn't content: starred, recent and read, shares, agents' asks, scheduled
  tasks, devices for notifications. `content/.pagefellow/state.sqlite` unless `PAGEFELLOW_STATE` names a
  folder: beside the pages, so every copy of them has the right one (the tests' throwaway copies have their
  own), but out of their history (`.pagefellow/.gitignore` is `*`): it's personal, and a page view isn't a
  version. Hubs can share one (WAL mode: one reads while another writes). Migrations only add
  (`PRAGMA user_version` counts them; code that finds a newer schema uses what it knows;
  `tests/test_state.py` holds new ones to that), because a deploy that fails rolls back to the code before,
  on a database the new code migrated.
- **The dev hub keeps a state of its own** (since 2026-12-12; `deploy/README.md`). Until then dev and prod
  shared one, so a migration reached the live hub the moment it was on `dev`, before its code: on 2026-12-11
  one dropped a table the live code still read, and every ask there failed for seven hours, until the deploy.
  **Alternative: dev and prod on one state**, so what's starred, read or shared on one shows on both, and an
  ask made on the dev hub runs on the live one. **Why not:** the dev hub's code is newer, and both what it
  changes in the database and the rows it writes in ways the older code doesn't know reach the live hub
  before that code does.
- **Alternative: a database as the truth** (Confluence, Notion, Outline; Logseq is moving there).
  **Why not:** agents and VS Code edit the files, the version history is git's, and the Markdown
  stays as typed; with pages in a database we'd write our own history and a sync for agents.

### Sidebar: Starred, Recent, spaces, an order of your own
- **Starred and Recent** are Pagefellow's (the state database), not the browser's: the same on every
  device. Opening a page records a visit (`POST /api/recent/…`); the content watcher reports
  `.pagefellow` changing, so other devices' sidebars update. They follow their page through moves (a page
  observer) and only list pages that still exist. In a space, Starred and Recent show only that space's
  pages (all of them with "All pages"); the sidebar gets all 50 visits Pagefellow keeps, to fill Recent's five.
- **A folder shows its own page's title** and opens it (Confluence's parent pages); its chevron opens
  and closes it. A folder without a page opens and closes on a click. The icon says which: a stack of
  pages for a folder with its own page, a folder for one without (a space has its own).
- **Spaces** are folders marked `space: true` — any folder, so projects can stay where they are. The
  switcher shows all pages or one space's tree, and only the switcher changes it: opening a page,
  in another space or none, leaves the tree where it is (the person's call, 2026-12-07; until then the
  tree followed the page into its space). Choosing a space opens its page; the last choice is kept
  per device (`settings.ts`), each tab then keeping its own.
- **Order** is `order:` in the folder's `.folder.yaml` (content: versioned, agents see it). Dragging
  onto an item's upper or lower edge puts it before or after (a line shows where; into another folder
  if need be); a folder's middle still means "into". "Move up/down" in the menus is the keyboard way.
  What `order` doesn't name follows: folders, then pages, by title. Renaming keeps an entry's place.
- **Filter** the tree by typing in it (or the filter button): matching titles and the folders around
  them, every folder open; a matching folder keeps all it has. Escape ends it.
- **Right-click** shows an item's "…" menu (one list of items drawn both ways). Not on phones, where a
  long press drags.

### The index: SQLite in memory, checked against the files before every question
- **Up to date without a watcher:** before each question the index compares every page file's
  inode, modification time and size with what it last read (`os.scandir` + one `stat` each, no
  reads) and reads only what changed. So it's right whoever changed the files — a save through 
  Pagefellow, an agent, VS Code — the moment after, instead of when a watcher gets round to it.
- **Racy files** (git's word): a file changed in the last 2 s is read again next time, since a
  second change within the same timestamp could keep its size (an in-place write keeps the inode).
- **In memory, built at startup** (in a thread, before the first request): nothing on disk to go
  stale, to migrate, or for dev and prod to share. 2000 pages (32 MB) build in about a second.
- **Search keeps its meaning** — any piece of text, ignoring case, matching lines listed: an FTS5
  table of each page's case-folded text with the trigram tokenizer narrows the pages down (from
  three characters on; shorter queries read every page's text, from memory), then the lines are
  matched as before. Case-folded in Python, so `STRASSE` finds `Straße`, as Python's `casefold` does.
- **Measured** on 2000 pages: the tree 210 → 20 ms, search 245 → 22 ms, "does any page show this
  image" 210 → 15 ms. What's left is mostly the `stat` walk; if it ever matters, the content
  watcher can tell the index which files to look at instead.
- Pages are still read from their files; only questions about all of them go to the index.

### Types: generated from the backend
- `npm run gen:api` runs `pagefellow-openapi` → openapi-typescript → `api.gen.ts`. The deploy gate fails
  if it's stale. openapi-typescript needs TypeScript 5 (we use 7), so it runs pinned via `npx`.

### Page state can't go stale
- `usePage` ties each result to the path it was loaded for; right after navigating, the previous
  page's result reads as "loading". (An effect-based reset let a stale page rewrite the address.)

## Tests

| Kind | Where | Runs |
|---|---|---|
| Backend | `tests/` (pytest) | `uv run pytest` |
| Frontend units | `web/src/**/*.test.ts` (vitest) | `cd web && npm test` |
| End to end | `web/e2e/` (Playwright, headless Chromium, a throwaway hub on a port of the checkout's own, with a copy of `e2e/content`): reading, editing and saving, merging an agent's edit, the page tree | `cd web && npm run build && npm run e2e` |
| Lint, format | ruff, oxlint, Prettier | `uv run ruff check`, `uv run ruff format --check`, `npm run lint`, `npm run format:check` |
| Types | ty (`src/`), tsc | `uv run ty check`, `npm run build` |

All of them are `deploy/check.sh`, which gates `deploy/deploy.sh`; `.github/workflows/ci.yml` runs the same ones on
pull requests (`CONTRIBUTING.md`).

- **What passed isn't checked again.** `check.sh` remembers a pass by the commit's tree (every file's content), in
  the repository's `.git/pagefellow-checked`, which worktrees share. A change checked in its worktree and fast-forwarded
  onto `dev` is the same tree, so its deploy skips the checks: live in half a minute instead of eight. Only a
  clean checkout is remembered, and the deploy moves `main` to the commit it checked, not to wherever `dev` is by then.
- **Why not faster.** Measured on the Pi (2026-12-11): the browser tests are 6.5 of a deploy's 8.5 minutes, pytest 68 s,
  the rest 30 s. Two browser workers already keep its four cores busy (67%): three took 421 s instead of 386 s and
  failed three tests. No test stands out (the slowest 20 of 171 are 28% of the time, opening the app is 0.75 s of a
  test's 4), and neither does one in pytest. So `check.sh` only reorders: the quick checks first, pytest beside
  the frontend's tests.
- **A busy Pi.** A deploy's checks run in a systemd scope with ten times an agent run's processor share
  (`CPUWeight`), since other agents' tests beside it once doubled its time and made tests fail. One failing browser
  test gets a second try (`--retries=1`, named as flaky); `web/playwright.config.ts` itself retries nothing.
