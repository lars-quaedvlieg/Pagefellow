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
      /api/agent-settings                      what @agent asks run with unless the person chooses (model, effort)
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
           frontend, IndexedDB the pages, comments and edits made offline (see "Offline")
```

**The server never renders Markdown.** It hands out the text; the browser renders it, in the
editor. There is exactly one renderer, so what you edit can never disagree with what you read.

## Backend — `src/pagefellow/`

| Module | Job |
|---|---|
| `app.py` | Builds the app from its parts. Kept to assembly only. |
| `api.py` | The `/api` routes, thin: ask the store, a connector or the watcher; return. `Context` bundles what they use; `ERROR_HANDLERS` maps the store's refusals to HTTP statuses once. |
| `schemas.py` | What the API returns (Pydantic). FastAPI trims returned objects to these shapes. |
| `views.py` | What connectors return: the view model (see Connectors). |
| `pages.py` | `PageStore`: pages on disk — read, save (refused if the page changed since), create, move, delete (into the trash) and restore — safe path handling; a page gets its folder when the first page goes inside it. |
| `trash.py` | `Trash`: deleted pages in `content/.trash/`, an item each (the page, the pages inside it, their comments, `trashed.json`); deleting one for good, emptying it, and what's been there a week going by itself (`keep_tidy`, hourly). |
| `front_door.py` | Who's visiting from outside: `FrontDoor`, on the port the sign-in's traffic comes in on, asks the sign-in who each request is from and sends the person to Pagefellow, guests to the guest routes, anyone it doesn't vouch for nowhere. Also what another site open in the same browser can't do (`OtherSites`, on both ports), and which names Pagefellow's own port answers to (`OwnNames`). |
| `sharing.py` | Shares (a folder or page, its people, its settings) in the state database; what a guest may see and do on a page; the guest's tree; a page's blocks, as the editor reads them. |
| `guests.py` | The guest app: a short list of routes, each checking the guest's shares. |
| `guest_list.py` | Who may sign in as a guest: the sign-in, told of the people the shares name (never the person), right after a share changes and every minute. |
| `signin/` | The sign-in, a part that can be swapped: below. The rest of Pagefellow knows only `SignIn` (`signin/__init__.py`). |
| `properties.py` | A page's properties: YAML front matter at its top (the editor's rule too); `locked`, and setting it. |
| `folders.py` | A folder's settings (`.folder.yaml`): the order of what's in it, whether it's a space; read leniently, written keeping what it doesn't know; how an order follows a move. |
| `brand.py` | What this hub is called, in one place: a fork changes it here (and in `web/src/brand.ts`). |
| `state.py` | `State`: what Pagefellow keeps that isn't content — starred and recent pages, threads read — in `content/.pagefellow/state.sqlite`; migrations that only add. A page observer. |
| `index.py` | `Index`: the pages in SQLite (in memory), brought up to date before each question — the tree, search, whether any page shows an image. What counts as a page (`scan`) and what it's called (`title_of`). |
| `comments.py` | `CommentStore`: threads (on a passage or a page) with replies, by a person or an agent; `.comments/<page>.json` beside the page. A page observer: comments follow saves, moves and deletes. Tells its listeners of each new comment. |
| `agents/` | `@agent` in comments, a part a hub can be without: below. The rest of Pagefellow knows only `Agents` (`agents/__init__.py`). |
| `recordings/` | Recordings written down, a part a hub can be without: below. The rest of Pagefellow knows only `Recordings` (`recordings/__init__.py`). |
| `anchors.py` | Where a comment sits (its text, context, a position hint): found again, and kept on its text through an edit. |
| `links.py` | Link targets in Markdown, resolved like the web app does; rewritten when pages move. |
| `citations.py` | Citations in a page (`[@key]`, Pandoc's syntax), read as the editor reads them: never in code, math, front matter or addresses. |
| `sources.py` | `SourceStore`: the sources pages cite, `.sources/library.json` (CSL-JSON), each with a key made once; `SourceLookup`: a source's details from a DOI (doi.org), an arXiv link (its DataCite DOI) or a page's `citation_*` tags. |
| `web_fetch.py` | Fetching from the web for Pagefellow (link titles, sources): the public internet only, checked at every redirect; so much, so long. |
| `history.py` | `History`: changes made through the store become commits in the content folder's git, one per editing session. |
| `connectors/` | The connector framework (`__init__.py`) and the built-in connectors (`metrics.py` is a good live example). |
| `files.py` | `FileStore`: images, Plotly figures, explainers and any other file (`/file`) in pages, in `content/.files/`, named by their bytes; what a file is, from its bytes; files go when no page links to them, and come back (from the history) when one does. |
| `versions.py` | A page's versions from the history (newest first, through moves), what each changed, and restoring one. |
| `mcp_server.py` | The MCP server agents use (mounted at `/api/mcp`): tools over the same stores as the browser; who the agent is; refusals passed on as tool errors. |
| `explainers.md` | How agents write explainers (`explainer_guide`): the sandbox, the kit, the libraries, checking one. |
| `live.py` | `LiveRuns`: each connector block run once for everyone looking at it; the latest update to each, then every new one. |
| `events.py` | `ContentWatcher`: one file watcher on the content folder, shared by every open page. |
| `etags.py` | An answer the person's browser has already isn't sent again: a hash on each (its ETag), 304 where it's the same. |
| `content_folder.py` | Where the pages are (`PAGEFELLOW_CONTENT`, else `./content`), and a first run: the folder made, its history started, a first page written. Never into a folder that has pages. |
| `environment.py` | Settings from the environment: dev or prod (`PAGEFELLOW_ENV`), ports, where the built app is, the commit being served; `BadSetting`, which stops Pagefellow with one line that says what to change. |
| `frontend.py` | Serves `web/dist`; every other path gets `index.html`. Each file says how long it may be kept: for good if its name has its hash, else asked for again each time (a cache on the way kept the kit for hours otherwise). |
| `openapi.py` | Writes the OpenAPI schema the frontend's types are generated from. |

### Agents — `src/pagefellow/agents/` (optional)

| Module | Job |
|---|---|
| `__init__.py` | The seam: `Agents`, what Pagefellow asks of its agents. As it is, a hub without any. |
| `config.py` | Whether this hub has agents and runs them (`PAGEFELLOW_AGENTS`), with which program (`PAGEFELLOW_AGENT_PROGRAM`, by its name among the installed ones: entry points `pagefellow.agent_programs`), and where their logs go. |
| `program.py` | The program an ask runs, as Pagefellow asks for it: `AgentProgram` (what it can run with, its command line, what reads its log) and `Progress`. What another one has to do is written at its top. |
| `runs.py` | `AgentRuns`, `Agents` with agents: which comments ask, who may, what each ask runs with and goes on from, what the person decides. |
| `run.py` | One ask: who, where, how far (a row of the state database). |
| `worker.py` | Running them, on the hub that does: taking asks on, following each by its log, posting what it says. |
| `launcher.py` | Where they run: a systemd unit each, which outlives Pagefellow. |
| `feed.py` | In front of an agent that takes messages while it works: feeds it its input file as it grows, until an empty line. |
| `claude/` | Claude Code as that program, and all Pagefellow knows of it: its models, its command line, what a conversation's cache costs to renew (`__init__.py`), and its log read into steps (`log.py`). |
| `prompts.py`, `instructions.md` | What an agent is told: its ask, with the thread it hasn't seen; how being asked in a comment works. |
| `schedules.py` | Scheduled tasks: asks that come by themselves, once or on a cron schedule; when each comes due, and its thread and run then. |
| `tools.py` | The agents' own MCP tools: scheduled tasks; how much of the plan's usage limits is used. |
| `steps.py` | A run's steps on a clock (`Timeline`, which the program fills from its log: thinks, tool calls, helpers' steps, background jobs, its notes) and what it's doing now, since when. |
| `processes.py` | What a running agent's commands run now (from its unit's control group: a row a program with what it started, CPU, memory, how long; programs left running by ended commands marked), and the end of a background job's output. |
| `routes.py`, `schemas.py` | `/api/agent-settings`, `/api/agent-runs/…`, and what they say. |

### Sign-in — `src/pagefellow/signin/` (can be swapped)

| Module | Job |
|---|---|
| `__init__.py` | The seam: `SignIn`, what Pagefellow asks of its sign-in (`who`, `let_in`, `waiting`, `name`). As it is, a hub without one. |
| `config.py` | Which one a hub has (`PAGEFELLOW_SIGNIN`, by its name among the installed ones: entry points `pagefellow.signin`), and the person's email (`PAGEFELLOW_OWNER`). |
| `cloudflare.py` | Cloudflare Access: its tokens checked against the team's keys; its guest group kept to the people Pagefellow lets in, and whoever leaves it signed out there. |

### Recordings — `src/pagefellow/recordings/` (optional)

| Module | Job |
|---|---|
| `__init__.py` | The seam: `Recordings`, what Pagefellow asks of its recordings. As it is, a hub without any. |
| `config.py` | Whether this hub records (`PAGEFELLOW_SPEECH`: where the speech models are), where the pages go, and what writes them up (`PAGEFELLOW_WRITE_UP`). |
| `recorder.py` | `Recorder`, `Recordings` with recordings. A `Session` each: sound comes in, is written down, becomes a page; who goes first; finishing and tidying what's left behind. |
| `store.py` | A recording on disk: its sound (`sound.wav` as it comes, `sound.ogg` after), its text so far, what's known of it, and the lock that keeps two hubs off it. |
| `speech.py` | The speech program, a script with packages of its own (sherpa-onnx, PyAV): sound in on stdin, words out on stdout; reads other recorders' files; makes the small sound file; downloads the models. |
| `program.py` | `SpeechProgram`: that program, started when someone records and let go a while after. |
| `write_up.py` | What's made of the text: a title, a summary, to-dos, the text corrected, the folder it belongs in, what the person's agent could do; by a `Writer`, which answers one question in a given shape. |
| `claude.py` | Claude Code as that `Writer`: no tools, nothing of the person's around it. |
| `page.py` | A recording as a page: its paragraphs, title and player, where it goes; and what Claude made of it, put on it. |
| `routes.py`, `schemas.py` | `/api/recordings/…`, `/.recordings/…`, and what's said over a recording's connection. |

### Notifications — `src/pagefellow/notifications/` (optional)

| Module | Job |
|---|---|
| `__init__.py` | The seam: `Notifications`, what Pagefellow asks of its notifications. As it is, a hub that sends none. |
| `config.py` | Whether this hub notifies: `PAGEFELLOW_PUSH_KEY`, the file with its key. |
| `push.py` | `WebPush`: the devices (`push_devices`), what's told (an agent's or a guest's comment, an ask that failed), each message encrypted for its device, signed, and posted to its browser's push service. |
| `messages.py` | What a notification says (the page's title; who, and the start of what they wrote), and the thread it opens. |
| `routes.py`, `schemas.py` | `/api/notifications/…`: a device turns them on or off, or asks for a test. The person's only. |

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

## Frontend — `web/src/`

| Path | Job |
|---|---|
| `App.tsx` | Providers and layout; which palette is open; reacts to content events. |
| `brand.ts` | The hub's name, as in `brand.py`: the app's title, and the names of what the browser keeps. |
| `changes.ts` | What changed at Pagefellow: the tab's one connection to `/api/events`, for everything that shows something of Pagefellow's (`hooks/use-content-events.ts`). |
| `router.tsx` | Page paths ⇄ URLs (`#L12` lines, `#thread-<id>` threads), `PageLink`, `useNavigate`. |
| `editor/` | The page editor, below. |
| `components/` | The app: `PageView`, `PageEditor` (the editor + its sync, block views through portals), `AppSidebar`, `TopBar` (save status), `QuickOpen`, `SearchInPages`, `SettingsDialog`. |
| `components/history/` | A page's versions, opened from the save status: the list (`PageHistory`), what a version changed (`VersionDiff`, @codemirror/merge's unified view), restore. |
| `components/comments/` | The panel beside the page (`CommentsPanel`, `ThreadCard`, `CommentBox`; replying: `ReplyBox`; a thread as a tree: `branches.ts`, `BranchParts`); `hooks/use-comments.ts` loads and changes a page's threads, and keeps them as Pagefellow has them while they show. |
| `agents/` | `@agent` in the app, shown where Pagefellow has agents (`Me.agents`): `asking.ts` (who may ask, whether a comment does, the models and defaults), `AskAgent` and `AgentPicker` (the button in the comment box, the ask's model and effort), `AgentRunStatus` and `RunTimeline` (how far an ask has got and its steps; approving, stopping or retrying it), `thread-runs.ts` (a thread's asks as Pagefellow tells of them, what a follow-up runs with, which answers can be gone on from), `Steer` (a reply that reaches the agent at work: the note above the box, whether it has read it), `AgentDefaults` (Settings), `GuestsAsk` (a share's). |
| `recordings/` | Recording, shown where Pagefellow does it (`Me.recordings`): `microphone.ts` and `capture-worklet.js` (the microphone as 16 kHz sound), `sound-store.ts` (kept on the device, in an IndexedDB of its own), `upload.ts` (to Pagefellow, through lost connections), `recorder.ts` (a recording from the button to its page; sending what was left), `transcript.ts` (the words so far), `shared-files.ts` and `SharedFiles` (sounds from another recorder: kept on the device, sent in parts, how each goes; the button to choose one; `src/offline/share-target.js`, in the service worker, takes what a phone shares), `RecorderPanel` (the button, and the panel under any page), `shortcut.ts` (the app's "Record" shortcut: opened at `/.record`, it records at once), `DeleteRecording`, `WriteUp` (how far a long one is written down, and what Claude makes of it, under the player). |
| `notifications.ts` | Notifications on this device, where Pagefellow sends them (`Me.notifications`): on, off and a test in Settings; the subscription told again at each start; a tap on one opens its thread, and they go as the app comes on screen. `offline/notifications.js`, in the service worker, shows them while the app isn't on screen. |
| `inbox/` | The inbox at `/.inbox` (`/.inbox/<thread>/<page>` with one open): `inbox.ts` (which group a thread is in, and why; its addresses), `store.ts` (loaded once for the inbox, the sidebar's count and the pages that mark threads read; follows Pagefellow), `InboxView` (list and thread side by side; on a phone, one at a time), `InboxList` (the groups; rows that swipe), `use-at-end.ts` (an open thread shows its end and follows), `NeedsYouDot` (the sidebar's entry, and a dot on its button). |
| `components/RenderedMarkdown.tsx` | Markdown outside a page, drawn like one by a read-only editor (a connector's Markdown view, a comment); never connectors. |
| `sources/` | Sources: `store.ts` (the library on this device, for every editor and list), `References.tsx` (a page's references, under it), `SourcesDialog.tsx` (every source: search, by space, who cites it), `SourceForm.tsx` (add one, looked up or written in; change one), `SourcesUi.tsx` (opening them: the person's). How sources read is `lib/citations.ts`. |
| `components/tree/` | The page tree: `PagesGroup` (its heading's tools: filter, close all, new), `PageTree` (a page with pages inside shows as a folder; dragging to move inside, or to reorder), `TreeMenus` (the "+" and "…" menus, the same items on a right-click), `TreeDialogs` (new, rename, move to), `moving.ts` (the one move both use, with Undo), `trashing.ts` (Move to trash, with Undo). |
| `trash/` | The trash at `/.trash` (the sidebar's bin, beside Settings): `TrashView` (each deleted page, where it was, when it goes; Restore, Delete for good, Empty trash; follows Pagefellow), `trash.ts` (its address, "goes for good in …"). |
| `components/SpaceSwitcher.tsx`, `PageListGroup.tsx` | Above the tree: which space it shows; the Starred and Recent lists. |
| `components/ImageViewer.tsx` | A picture full size over the page (a Plotly figure as big as the window); `lib/image-viewer.ts` opens it from anywhere. |
| `components/PlotlyFigure.tsx`, `FigureFile.tsx` | A Plotly figure, drawn in Pagefellow's look (loads plotly.js with the first one); a figure file from `/.files/`. |
| `components/PdfFile.tsx`, `MediaFile.tsx`, `OtherFile.tsx`, `FileBar.tsx` | Files in pages (`/file`): a PDF's pages (pdf.js, loaded with the first one), a video or sound player, text highlighted or a card to download; the bar with a file's name and its buttons. |
| `components/ExplainerFrame.tsx` | An explainer in its sandboxed frame: the page's theme and the blocks' live data it asks for in, its height out, the figure's buttons in its corner. |
| `components/PageOutline.tsx` | "On this page": the page's headings beside it on wide screens; jumps to one, marks the one being read. |
| `components/ui/` | shadcn/ui components, generated (`npx shadcn add …`); edit sparingly. |
| `blocks/` | Fence views: `BlockView` picks one; `CodeBlock`, `Mermaid`, `Algorithm` (```algorithm, LaTeX's algpseudocode, parsed in `algorithm.ts`), `BlockMessage`. |
| `connectors/` | `ConnectorBlock` (card: live / updated / reconnecting, rerun), `use-connector`, `live.ts` (the tab's one live connection), `views/` that draw the view model (`ChartView` loads Recharts with the first chart, `VegaView` Vega with the first Vega-Lite view, `PlotlyView` a connector's Plotly figure; Markdown is `components/RenderedMarkdown`). |
| `hooks/` | Small reusable hooks (page loading, resources, events, shortcuts, line targets…). |
| `lib/` | Pure helpers with tests: `tree.ts` (order, flatten, find), `format.ts` (Intl numbers/times), `pages.ts` (names from titles, paths, the title line), `plotly-theme.ts` (a figure in Pagefellow's look), `figures.ts` (what a `/.files/` or `/.recordings/` link shows: a picture, figure, file or recording); `chart-tokens.ts` reads the theme for Vega and Plotly. |
| `api.ts` / `api.gen.ts` | API calls; types generated from the backend (`npm run gen:api`). |
| `settings.ts` | The person's settings (theme, bionic reading), per device in the browser's storage; `useSettings`. |
| `offline/` | The offline app (the person's): `store.ts` (IndexedDB through `idb`: pages, comments, tree, drafts, the outbox, live blocks' last data), `connection.ts` (online, offline or signed out; what waits), `drafts.ts` (edits not yet saved), `sync.ts` (sending what waits, fetching what changed, files into the service worker's cache), `search.ts` (searching what's kept), `service-worker.ts` (registering it; a new version waits for a reload). `api.ts` is where reads fall back to what's kept and comments and new pages are kept. |
| `components/ConnectionBadge.tsx` | Offline, signed out (a "Sign in" button) or syncing, in the top bar; nothing while all's well. |
| `theme.ts` | Light or dark: the theme setting, or the device's own for "System"; `useDarkMode` for code that draws its own colours. |
| `tokens.css` | Pagefellow's colours, light and dark: the app's (`index.css`) and explainers' (the kit). |
| `../kit/` | The kit explainers load from `/assets/kit/` (`vite.config.ts` builds it): `pagefellow.js` (theme, colours, height, math, live data), `base.css` (plain HTML in Pagefellow's look), and D3, three.js (bundled from `three.js` here) and KaTeX, each in a folder for its version line. |

### The editor — `web/src/editor/`

| Module | Job |
|---|---|
| `markdown.ts` | The Markdown dialect (CommonMark + GitHub's tables, task lists, autolinks + math) and helpers that read the syntax tree; `safeHref` (no `javascript:` links). |
| `columns-syntax.ts` | Columns as Pandoc/Quarto fenced divs (`::: columns` / `::: column`): a block for the parser, split into its columns (`columnsOf`) for the widget. |
| `math-syntax.ts` | `$…$`, `\(…\)`, `$$…$$`, `\[…\]` for the lezer Markdown parser. |
| `citation-syntax.ts` | Citations for the parser, Pandoc's syntax: `[@a; see @b, p. 3]` (`Citation`) and `@key` in a sentence (`NarrativeCitation`); the keys a page cites. `testdata/citations.json` holds it and `citations.py` to the same cases. |
| `citations.ts` | The library as editor state (citations redraw when it changes), and the `[@` menu: sources by key, author, year or title, and "Add a source…". |
| `preview.ts` | When the page is redrawn and where cursors count: only for someone editing, never while the mouse is down. |
| `interaction.ts` | Whether someone is editing (focused, editable) and whether the mouse is down. |
| `links.ts` | Links: when a click follows one (reading always; editing with Ctrl/⌘), the card above a link the cursor is in. |
| `find.tsx` | Find in page (Ctrl+F) over the whole page, with our own bar; the shortcut lives as long as the editor. |
| `comments.ts` | Comments in the editor: highlights kept on their text, "Comment" on a selection, a click opening a thread. |
| `anchors.ts` | Finding a comment's text again (the same rule as `anchors.py`; both run `testdata/anchors.json`). |
| `close-fences.ts` | Typing ``` adds the closing fence. |
| `tab-key.ts` | Tab and Shift+Tab: nesting list items, a table's cells, indenting code. |
| `bold-italic.ts` | Ctrl+B and Ctrl+I, on and off, by the syntax tree; in a comment's text field too. |
| `uploads.ts` | Files into a page: paste, drop, `/image`, `/file`; uploaded, then their Markdown on a line of their own (an "Uploading…" note holds the place meanwhile, as a decoration). |
| `outline.ts` | The page's headings from the syntax tree (not its title, nothing in code), kept current as it changes; where a heading is on screen, and scrolling one to the top. |
| `figure.ts` | An image's size and caption, Obsidian's way (`![alt\|50%](src "caption")`): read from its alt text and title, and written by the buttons under an image being edited. |
| `slash.ts` | The "/" menu (CodeMirror's autocompletion): what can go in the page, live blocks, links to pages; blocks land on lines of their own. The table's size comes from `TableSizePicker`. |
| `fence-config.ts` | A live block's settings while it's written: after ``` its name (from two letters on, by start: ```c and Enter still makes C code), each with its settings beside it (key, what it takes, default, docstring, from the connector's JSON Schema); inside the block, at the start of a line, the keys not set yet. The "/" menu's live blocks show the same panel. |
| `latex-completion.ts` | The "\\" menu in math: also in a formula still being typed (it closes the formula and re-parses to tell), never after `\\` (a line break in TeX). The page's macros first; each option drawn by KaTeX beside its name; arguments as snippet fields. Matches names by start, then by containing what's typed: not CodeMirror's fuzzy matching, noisy on short TeX names. Shares the editor's one `autocompletion()` with the "/" menu (`setup.ts`). |
| `latex-commands.ts` | The commands offered: the common ones, written compactly (`frac{#}{#}`, `mathbb{#R}`); a test has KaTeX draw each. Not all ~900 KaTeX knows (KaTeX has no public list, and rare ones crowd the menu); `codemirror-lang-latex` has a list, but for whole LaTeX documents and under the AGPL. |
| `bionic.ts` | Bionic reading: the start of each word in running text drawn bold (a setting; never in the Markdown). |
| `render-rules.ts` | How each kind of Markdown shows: one small rule per syntax node; a pure function of the document and the cursors. |
| `widgets.ts` | What rendered Markdown becomes: formulas, tables, bullets, checkboxes, and the elements block views are drawn into. Clicking one shows its source; in a table, code or a diagram a drag or double-click selects text instead. |
| `table.ts` | A table's Markdown as an HTML table, cells built from the syntax tree as DOM nodes (images too). |
| `math.ts` | KaTeX, and macros a page defines with `\gdef` (for the whole page). |
| `portals.ts` | The elements in the editor that React fills with block views. |
| `sync.ts` | `PageSync`: autosave, and merging changes made elsewhere into the editor. |
| `setup.ts` | The editor's extensions in one place; `#L12` line targets. |

## Decisions

Each with what was weighed. "Use what exists, when it keeps enough generality" is the rule
of thumb throughout.

### Editing: live preview on CodeMirror 6 (Obsidian-style), our own thin layer
- **What:** the page is the editor. Everything is rendered; the Markdown shows where the cursor
  is — inline syntax while the cursor touches it, `## ` / `> ` while it's on the line, a block's
  source while it's inside — and renders again when the cursor leaves.
- **Alternative: rich-text editors** (Plate, TipTap, Milkdown, MDXEditor; Notion/Confluence-like).
  **Why not:** they keep their own document and rewrite the whole file as Markdown on save, so
  lines nobody touched (and agents' formatting) change; `\(…\)` math and connector blocks would
  need custom converters; and you never see the `#` again.
- **Alternative: live-preview libraries** on CodeMirror (ProseMark, Atomic Editor,
  codemirror-live-markdown). **Why not:** all young and small; the part they do is thin, and what
  Pagefellow needs isn't in them (KaTeX with four syntaxes and page macros, our React block views,
  Typography's look); we'd work around their themes and renderers. Their ideas are borrowed
  (credited in `preview.ts`): reveal by syntax node, hold still while the mouse is down.
- **Text in a block can be selected** (tables, code, diagrams, columns; `widgets.ts`): a drag
  or a double-click selects as anywhere, and only a click that selects nothing shows the source,
  300 ms later (once it isn't the first of a double-click). Pressed, the block takes the focus:
  CodeMirror puts its own selection back over the browser's at every update while it has the
  focus, and its selection can't be inside a widget. **Alternative:** clicks in a block are the
  block's and an "Edit" button shows the source (Obsidian, our Plotly figures) — no wait, but a
  table's text is the page's, and clicking it to edit is what everything else does.
- **Lossless:** the file's text is the document; decorations only change how it looks, so a
  save changes exactly what was typed.
- **Semantics kept:** headings and links carry ARIA roles (lines in an editor aren't headings to
  a screen reader otherwise).

### Markdown: lezer's parser, the one the editor uses
- One parser for everything: the editor's own (`@lezer/markdown`, incremental), extended with
  math. markdown-it (used before the editor) is gone, so reading and editing can't disagree.
- **Math syntax** follows pandoc / markdown-it's TeX rules for `$` (prices stay prices). Display
  math is a leaf block like a paragraph: lists and quotes around it just work, and an unclosed
  one stays text instead of swallowing the page.
- **Tables** are re-read on their own by their widget and built as DOM nodes from the tree —
  never parsed as HTML, like everything else (raw HTML in a page shows as text).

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

### History: the content folder's git, one commit per editing session
- Changes made through Pagefellow (saves, new pages, moves, deletes) are committed after 60 s of
  quiet (and on shutdown), as the content repo's own user. Agents that write files directly
  commit their own changes (see AGENTS.md). So deleting is safe: the history keeps a copy (and the
  trash, below, a week of easy restores).
- **Each author's changes are their own commits.** An agent's changes (through MCP) are authored
  by the agent (`Claude Code <agent@pagefellow.invalid>`), committed by the person. A store tells the
  history *before* it writes (`History.begin`), so someone else's pending changes are committed
  first — committing them afterwards would take the new author's text along with them.
- **Alternative:** a commit per save — hundreds a day, unreadable.

### Version history: read back from the same git history
- Clicking the save status ("Saved") shows the page's versions instead of the page: newest first,
  who (agents marked AI) and what (created, edited, moved from…, restored), and the chosen one
  with what its change did (@codemirror/merge's unified view: added lines marked, removed text
  struck through, unchanged stretches folded). The editor stays mounted, hidden, meanwhile.
- **Follows a page through moves** (pygit2 rename detection, `find_similar`). Commits are walked
  topologically: in time order alone, commits in the same second came in any order.
- **Changes not yet recorded** (the history waits for a minute of quiet) show as "Now".
- **Restoring is a new change on top** ("Restore … to its version of …"), never a rewrite of the
  history, so a restore can be undone the same way. It goes through the store like any save, so
  an open editor merges it.
- Agents are recognised by address: Pagefellow's own agent commits, and Claude committing in the
  content folder directly (`noreply@anthropic.com`).
- **Any two versions compare:** "Compared with" offers the versions older than the chosen one
  (any pair: choose the newer first), so the diff always reads old → new.
- **The byline above the title** (`PageByline`): the last change's author and when, from the same
  history (like the last commit above a file on GitHub); opens the versions. **AI-generated** when
  every recorded change is an agent's, **AI-assisted** when agents and a person both changed it —
  worked out from the history, never a flag someone has to keep up to date. Pages without a
  history yet show nothing there.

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

### Sharing: one address; Cloudflare Access says who, Pagefellow decides what
- **One address for everyone** (hub.example.com): a shared link is the link the person opens too.
  **Alternative:** a second address for guests (share.example.com), so they never reach the full
  hub; the separate guest routes below give the same safety without two links per page.
- **Who:** Cloudflare Access logs everyone in, with policies on the one app: the person and guests.
  The person's policy is theirs to choose, and it guards full access, `@agent` included: with an emailed
  code alone, their inbox is all that does; an identity provider with two steps, or WARP (Cloudflare's
  device client) on an enrolled device, asks for more. Guests get a one-time code emailed to an
  invited address; no account, nothing to install. Pagefellow checks the token itself (PyJWT: the
  team's keys, the app's AUD, expiry) rather than trusting a header. Cloudflare Access is Pagefellow's
  sign-in here, one of what could be several: "Sign-in", below.
- **Who may sign in is Pagefellow's shares** (`guest_list.py`, `signin/cloudflare.py`): the guests' policy lets in an Access
  group (`pagefellow-guests`), and Pagefellow keeps that group to exactly the emails its shares name, through
  Cloudflare's API with a token that may edit Access groups (`PAGEFELLOW_CLOUDFLARE_TOKEN`, in a file
  outside the repository; the live hub's only, so tests and the dev hub never touch it). Right after a
  share changes, and every minute (shares made on the dev hub, refused changes, hand edits): read
  the group, write it only if it differs. Never the person's email: Pagefellow takes that email for
  the person, and in the group it could sign in with an emailed code alone, whatever the person's
  own policy asks for (above). A group
  needs a rule, so an empty one holds `nobody@pagefellow.invalid`. Who Cloudflare won't let in yet is
  `waiting` on each share ("can't sign in yet" in the dialogs). Whoever leaves the group is signed
  out at Cloudflare too (`revoke_user`, after the group is written, retried each sync; never the
  person): Access only checks its policies when a session runs out, a month for guests, so they'd
  still reach Pagefellow, seeing nothing. **Alternatives:** the policy lets
  in anyone with an emailed code and Pagefellow decides alone (no token on the machine, but strangers
  reach the guest routes); adding people to the group by hand (as until 2026-10-20: easy to
  forget, and a share then does nothing). The official `cloudflare` SDK isn't used: three requests,
  and `httpx2` is already here.
- **Sharing a page with pages inside shares them too** (a share of its folder): what's inside
  shows in the guest's tree under it. A shared page that gets pages inside is then shared with
  them as well (the share becomes its folder's). The top's own page stays a page (its folder would
  be everything).
- **Two ports, one process** (`serve_both`): the sign-in's traffic (Cloudflare's) arrives on `PAGEFELLOW_PUBLIC_PORT`,
  where every request needs a valid token (none: 401, never taken for the person); the local port
  (agents, tools on the machine) stays the person's. The dev hub stays the person's alone (one port).
- **What:** shares live in the state database (agents, who can edit files, can't share or change
  what guests see), each a folder or page with its people and settings: comments, editing, which
  live blocks, see existing comments, see who edited, all off by default. A folder covers what's in it;
  the most generous setting counts; shares follow moves.
- **Deny by default:** guests get an app of their own (`guests.py`) with only the routes they
  need, each checking their shares; the person's routes (writing, settings, sharing, MCP) aren't
  there. Pages they can't see answer 404. Images only if a page they can see shows them. Their
  comments are authored as the guest; they see only their own threads unless a share says so.
- **Live blocks are tied to the page:** a guest's watch must name a shared page that has that
  exact block (connector and config) and whose share allows that connector; otherwise "Live data
  isn't shared". Without this, a guest could run any connector with any config (`metrics` reads
  files under the projects folder, `PAGEFELLOW_PROJECTS`, `~/projects` unless set).
- **Editing, where a share allows it** (2026-10-21): the page's text, saved through the guest
  routes and committed as theirs (their email as the commit's name and address, which the history
  reads back as a guest's). Never its live blocks: a block in the page runs for a guest whose
  share allows that connector, so a guest who could add or change one could run any connector
  with any config — a save that adds, changes or removes one is refused ("Not saved", and why),
  and their "/" menu offers none. Nor a page locked for agents, nor files, nor moved or deleted
  pages. **Alternatives:** guest edits as suggestions the person accepts (as agents'
  `suggest_edit`) — safer, slower; live blocks a guest wrote never running for them — needs to
  know who wrote each block.
- **Adding pages, where a share allows it** (2026-12-07; `add_pages`, only with editing): inside the
  shared folder, or inside the shared page (which then gets its folder, and its share becomes the
  folder's, so the new page is shared too). Created as theirs, without live blocks, the same as
  their edits. `Shares.may_add` checks each share on its own, not the most generous mix of
  several: it needs one share that allows both editing and adding pages. Not inside the top's own
  page, whose pages inside are the whole top. `/api/me` tells their app where they may add
  (`adding_in`), and their tree menus offer only "Add page inside" there. They still can't move or
  delete pages, their own ones too: moving a page can take it out of what's shared.
- **Resolving their own threads, where a share allows it** (2026-12-07; `resolve`, only with
  comments): a guest resolves and reopens the threads they started, recorded as theirs. Everyone
  else's threads, deleting comments and deciding on suggestions stay the person's.
- **The app** knows who's using it before it draws anything (`/api/me`, `me.tsx`): guests get a
  read-only page (editable where a share allows it), no Starred/Recent, tree menus only to add pages where allowed, comments where allowed, "live data isn't
  shared" where it isn't. The person shares from a page's or folder's menu or the top bar
  (`ShareDialog`, which names the connectors the pages use), and sees everything shared, with
  each guest's last visit, in `SharesDialog`.

### Sign-in: one small interface, Cloudflare Access behind it (2026-12-10)
- **Why** (the person's ask: Pagefellow is to be open-sourced, and "we want to make it very very easy for
  people to change that"): sign-in was Cloudflare or nothing, in two modules (`identity.py`, `guest_list.py`)
  that five others reached into. Someone with Tailscale, or a proxy that signs people in, had to rewrite them.
- **What Pagefellow asks of a sign-in** is all of `pagefellow.signin.SignIn`: `who(visitor)`, the email a request
  (or WebSocket) comes from, or None; `let_in(guests)`, the people the shares name now, who are the only
  ones to let in as guests, and `waiting(guests)`, those it can't let in yet; `name`, for what the app says
  (`Me.signin`). Only `who` and `name` are needed: one that lets people in by rules of its own leaves the
  rest. As it is, `SignIn` is a hub without one, like `Agents`.
- **What stays Pagefellow's, the same for every sign-in:** which email is the person (`PAGEFELLOW_OWNER`; compared
  as shares keep emails, whatever case the sign-in gives), the two ports and the routing between Pagefellow
  and the guest routes (`front_door.py`), what a guest may see (`sharing.py`, `guests.py`), and when the
  sign-in is told of the shares' people (`guest_list.py`: after a change and every minute, so a sign-in
  only has to make being told the same again cheap). A sign-in can't get these wrong.
- **Which one** is `PAGEFELLOW_SIGNIN`, a name among the installed ones (entry points `pagefellow.signin`, as connectors
  are found): Pagefellow imports none by name (a test checks), so another is a class in any package.
  A sign-in's own settings don't turn it on, and the two halves need each other: `PAGEFELLOW_SIGNIN` without
  `PAGEFELLOW_PUBLIC_PORT` would check nobody (whatever reached Pagefellow would be the person), the port without a
  sign-in would let in everyone or nobody. Either way Pagefellow doesn't start.
- **The app** says the sign-in's name where it said Cloudflare (signed out, a guest's "signed in through",
  who can't sign in yet), and the Share dialog says so on a hub with none: its shares are kept (another
  hub on the same state may have one), but it can't let anyone in.
- **Still Cloudflare's outside `signin/cloudflare.py`:** `/cdn-cgi/` (its own addresses: `frontend.py`
  answers 404, the service worker lets them pass: `vite.config.ts`), parts of 8 MB for a sound file (its
  100 MB a request), and the cookie's `SameSite` that explainers' frames need ("Explainers"). A sign-in with
  addresses of its own on Pagefellow's would need the first; that's for when there is one.
- **Alternatives:** a log-in page in Pagefellow itself (passwords or emailed codes, sessions, sending email:
  much more to get wrong than checking what a proxy already vouches for; it can come later as one more
  `SignIn`); one generic "signed token" checker with settings for the header, keys and issuer (Cloudflare's
  guest group and signing out don't fit in settings); choosing by which settings are there (as before:
  nothing says which sign-in is meant, and a second one's settings could turn on the first).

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
  (on their way into a page). Without a history nothing is deleted.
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
- **Full size** (`components/ImageViewer.tsx`, opened through `lib/image-viewer.ts`, a tiny store,
  since the editor's images are DOM and connectors' are React): a dialog over the page, the picture
  as large as fits the window; a click on it shows its real size to scroll around in; a click beside
  it, the ✕ or Escape closes it. Reading, a click on an image opens it. Editing, a click edits it (as
  with links), so it opens with Ctrl/⌘ + click or the button in a block image's corner (on hover; on
  touch screens while it's edited). A connector's picture opens with a click either way: it isn't
  the page's text. **Alternative:** a lightbox library (yet-another-react-lightbox) — galleries,
  pinch zoom; more than one picture at a time needs, and the shadcn dialog already looks like the app.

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
  guest's run only if the page has that block with that config (`guests.py`), so an explainer gets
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
  "Connectors written in Pagefellow" below.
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

### The trash: a deleted page waits a week (2026-12-15)
- **Deleting moves a page into the trash** (`content/.trash/<id>/`), with the pages inside it and their comments,
  laid out as in the content folder, and `trashed.json` (where it was, its title, how many pages, when). The
  sidebar's bin opens it (`/.trash`): Restore puts it back where it was, numbered beside it if that address is
  taken now (`notes-2`); Delete for good and Empty trash ask first. What's been there 7 days goes by itself
  (`keep_tidy`, at start and hourly; each item its own week, so one deleted on a Sunday afternoon isn't gone by
  the evening). The person's alone: guests and agents delete nothing, and its routes are in `api.py` only.
- **"Move to trash" doesn't ask first**: it happens at once, with Undo in the notice (as "Move to…"). It asked
  ("Delete “…”?") while a delete could only be undone from the history.
- **What comes back:** the pages, their comments (`PageObserver.deleted` carries them into the item, `restored`
  back), and their images (they go when no page links to them, into the history, and come back from there as
  for an undo: `FileStore`). Not stars, shares, read marks, agent runs' states or scheduled tasks: those are the
  state's (per hub, `pagefellow.state`), and go with the page as before. A restored page's versions say "Restored
  from the trash" (the move out of `.trash/`).
- **For good is the trash's, not the history's:** an item is committed before it goes, so the content folder's
  git still has it, as for anything deleted. Hidden like `.comments/`: the tree, search, agents' tools and the
  offline copy never see it; the watcher tells open apps `.trash` when it changes.
- **Alternatives:** a list read from the history (`Delete …` commits) — nothing to empty, and a deletion isn't
  there until a minute of quiet; the trash in `state.sqlite` — each hub has its own state, but both serve one
  content folder, so a page deleted on one would be in the other's trash nowhere; keeping stars, shares and tasks
  in the item to bring back — they'd be written into the pages' git (guests' addresses), and a task on a page in
  the trash would come due.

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

### Comments: beside the page, anchored by their text
- **Stored** as `.comments/<page>.json` in the content folder: never in the page's Markdown (agents
  and other tools read clean pages), hidden from the tree, in the content history, readable. They
  move and go with their page (a page observer). **Alternative:** in the Markdown (CriticMarkup,
  HTML comments) — clutters every reader of the page; a database — not in the history, not
  readable by agents working on files.
- **Beside the page wherever there's room**, measured (`PageView`): when the page's own area leaves
  the text 480 px beside them, else they slide over it. A window made narrower, the sidebar opened, or
  text made bigger with the browser's zoom all count. (Until 2026-12-07 a fixed 1,280 px screen: with
  text zoomed in, comments slid over a page that had room.) Their width is dragged on their left edge
  (`ResizeHandle`; arrow keys too, a double-click for the usual 320 px), never leaving the text under
  480 px, and kept per device (`settings.ts`). **Alternative:** shadcn's `resizable`
  (react-resizable-panels) — it sizes panels as shares of a group, so the page's layout (a text column
  of its own width, a sticky panel) would have to become one.
- **They stay short** (2026-12-09, the person's ask): a thread that isn't selected shows its first
  comment and latest two, with "N earlier replies" between (Google Docs does the same); a comment
  over ~13 lines shows ten, fading, with "Show all" (agents' answers can fill screens); a thread folds
  to a few lines (what it's on, how it starts, replies, its ask's status) by its chevron, or all at
  once. Folds are per device (`components/comments/folded.ts`, the browser's storage) and keep when
  the thread's latest comment was: anything newer unfolds it, so a reply is never hidden in a folded
  thread (GitHub's collapsed resolved threads do hide them). The inbox shows threads whole.
- **Their text is Markdown**, drawn like a page (`RenderedMarkdown`: the page's own renderer, so
  math, code, tables, diagrams and links look as they do there), never with connectors: a guest's
  comment mustn't start one. **Alternative:** a Markdown library for React (react-markdown) —
  lighter, but a second renderer that would disagree with pages (math syntaxes, macros, diagrams).
- **Anchors** are the W3C Web Annotation text-quote selector (as Hypothesis uses): the text,
  context on each side, and a position hint. On every save through Pagefellow they follow their text
  through the edit (`follow`): edits inside are part of it, text typed at its edges stays outside,
  what's left of a partly deleted passage stays commented, and a thread whose text is all gone
  stays, on no text. Edits made around Pagefellow (files changed directly) are found again by quote
  and context when the page is opened.
- **Resolving runs in both places** — the browser places highlights on the text it's editing
  (which may have unsaved changes), Pagefellow for agents and for following edits — so both run the
  same cases. **Alternative:** Pagefellow sends positions for a version, the browser maps them
  through unsaved edits — a version handshake, more moving parts.
- Agents (the MCP server) point at text by quoting it (`start_on_quote`), and their comments
  are marked as an agent's.

### @agent in comments: an agent answers in the thread (2026-12-06)
- **A part a hub can be without** (2026-12-09, the person's go: Pagefellow is to be open-sourced, and an agent
  with the person's full access isn't for everyone). It's the package `pagefellow.agents`, behind one class:
  the routes for comments ask `Agents` four things (what a page's comments asked, what one ran with, what
  the next runs with, whether an answer can be gone on from), and `Agents` itself is a hub without
  agents: nothing is asked, no routes. `AgentRuns` is the one that does; `app.py` picks by `PAGEFELLOW_AGENTS`
  (not set: none; `run`; `note`: asks are noted here and run by another hub on the same state), and only it reaches past the seam (a test checks the imports). The app offers `@agent`
  where `/api/me` says Pagefellow has agents. Switching them off keeps what they answered: those are
  comments. Their tables stay in `state.py` either way: one list of migrations for every hub on the
  pages. The MCP server isn't part of it: that's how any agent works with the pages.
  **Alternatives:** a program of its own beside Pagefellow, over its API: the asks, guests' rights and
  answers would cross a second API, for two things always deployed together; `if agents:` in every
  route: what was there, spread over the API.
- **What agents are told** (2026-12-09) has two sources. Pagefellow's own (`agents/instructions.md`) says how
  being asked in a comment works: nobody watches, the last message is posted as the reply, pages are
  changed through the MCP tools. It describes this code, so it ships and changes with it. What the person
  wants of their agents is theirs: `~/.claude/CLAUDE.md`, which Claude Code reads for these as for any
  session, so it changes without a deploy. **Alternative,** tried: a file of the person's in place of 
  Pagefellow's instructions. The first one written left out that the last message is posted, and the agent
  answered twice.
- **The program an agent runs can be swapped** (2026-12-11, the person's ask: for Codex, the pi coding
  agent, or a model over its API). Pagefellow asks it for a command line, and for what reads its log
  (`AgentProgram`, `program.py`); asks, branches, guests' rights, prompts, systemd units, posting and Stop
  are Pagefellow's own, the same for each. Claude Code is the one that ships (`claude/`), found by its entry
  point like a sign-in; a test forbids the rest of Pagefellow to import it, and another runs a made-up
  program from ask to answer. Known: every program offers models and some of the same five efforts, as the
  app always shows both. **Alternatives:** the Agent
  Client Protocol (what editors speak to agents): it keeps a live connection, so a run would end with 
  Pagefellow, where these outlive a deploy; a class that runs the agent itself: then each writes its own way to
  outlive, stop and follow a run.
- **Asking:** `@agent` in a comment (a thread's first or a reply; not in code, not in an email
  address) asks the agent; it answers with a reply in the thread (author "Agent", marked AI). Agents'
  own comments never ask (no loops).
- **Every ask forks; threads branch** (2026-12-08, the person's design): a reply follows a comment
  (`Comment.parent`; an answer names its run, `Comment.run`), so a thread is a tree. An `@agent` ask
  goes on from the conversation of the latest answer on its branch (`base`) as a new one of its own
  (`claude --resume <that session> --fork-session --session-id <new>`), told only the comments it
  hasn't seen. So each answer's conversation stays a snapshot of its branch, any answer can be asked
  again from ("Branch from here": a new branch), and two asks at once never write to one
  conversation. A fork made while a run of it is still at work sees that work unfinished, or stopped:
  its prompt names those runs and says to leave it to them, and that to the person they're one agent
  (`prompts.AT_WORK`; until 2026-12-10 it spoke of "another agent", and so did the answers). Measured:
  a fork reads the shared history from the cache like going on does (26,935 tokens read, 37
  written). Before (until 2026-12-08) a later ask continued the thread's conversation in place, and
  two at once both wrote into it.
- **One branch shows at a time** (the person's pick; ChatGPT and Claude do the same): where a branch
  splits, a switcher ("‹ 2/3 ›", "newer in another branch") shows the others; a reply goes on at the
  end of the branch shown, or after the answer chosen with "Branch from here" (the box says so).
  Until the person picks a branch it's the one with the latest comment. Comments from before
  branching have no parent: each follows the one before it, so old threads are one branch.
  The branch picked (or replied on) stays picked: opened again, reloaded, or on its page, the thread
  shows it as it has grown (2026-12-11, the person's ask: in a thread where agents answer in several
  branches, it jumped to whichever had answered last). It's kept per device (`shown-branch.ts`, like
  folds). So that nothing new hides in another branch, the inbox says "New in another branch" above
  the reply box, with who wrote what, and goes there on a click.
  `components/comments/branches.ts`, `use-branch.ts`. **Alternative:** every branch at once, with
  lanes like a git graph: too cramped for the comments panel and a phone.
- **Asking while an answer is on its way steers the agent at work** (2026-12-11, the person's ask: "the
  second @agent on one branch while the first one is ongoing should *override and steer* instead of
  automatically creating a new branch"). A reply asking `@agent` while an ask above it on its branch still
  waits for its answer (queued or running) goes at the end of the branch, and reaches that ask's agent
  (`agent_steers`, `runs._steer`) instead of starting a run of its own. Pagefellow appends it to the run's
  input file; the agent reads that file as it grows (`feed.py`, which the unit runs in front of the agent
  and which becomes it with `exec`, so the unit's main process is still the agent; it follows a file, not a
  pipe Pagefellow holds, so a run takes messages also after a deploy restarted Pagefellow). Claude Code takes
  it in at its next step, once the calls it's making end (`--input-format stream-json`; measured: a reply
  sent 8 s into a 25 s command was taken in as it ended, in the same turn), and says it back when it does
  (`--replay-user-messages`, with the message's `uuid`), so the comment shows "On its way to the agent",
  then "Read by the agent". The message tells it to first say what it'll do about it: what it writes right
  after, before its next call, is posted as its reply to that comment (`ClaudeLog.replies`); if that ends its
  turn, it's the answer itself (one reply, not two). Its working status moves to the branch's end, where its
  next message comes. A turn that ends while a reply is still on its way isn't the answer: it's posted, and
  the turn that takes the reply in follows (`Worker._answered`, one statement with `runs._steer`'s, so a
  reply can't fall between: it's either taken in or an ask of its own). Once it has answered and nothing goes
  on, its input ends (an empty line) and its program ends as before; a later ask forks its answer, told only
  what it didn't take in (`unseen`). While something does go on, see the next point. The log is read up to each thing to post, so the thread keeps the log's order. Only for a
  program that `takes_messages`, and not for a guest whose asks wait for the person's OK (theirs waits, as a
  run of its own). Seen with Claude Code on the Pi: a reply mid-command, also across a restart of Pagefellow,
  gave "I'll run `uname -m` now, right after the `date` I already ran…", then one answer to both.
  **Kept, as "Ask separately" in the box:** a question of its own beside the ask at work (2026-12-10, the
  person's earlier ask, when every ask while one was at work went there by itself): after the comment it
  follows, so the two answers each have a branch, and the new run is told which ask is at work on the other
  branch, and what it was asked (`thread-runs.besideAsk`, `use-branch.ts`). A thread's first ask has nothing
  above it to go beside: there a reply only steers (a program without messages: the new ask follows it, and
  Pagefellow puts the first one's answer beside it, `worker._answer`, `latest_after(apart=…)`). Not for a run
  that has answered and goes on with a job (next point): a question of its own starts from an answer, with
  "Branch from here". **Alternatives:** stop the
  run and go on with its conversation with the new message (Claude Code's `--resume`): it cuts off what it's
  running, a deploy say; Claude Code's messages between sessions (what agents' `SendMessage` uses): no
  command sends one, and it's no part of an agent program Pagefellow could ask the same of another.
- **One agent per branch, also after its answer** (2026-12-12, the person's ask: "I basically want one
  branch to always have only one spinner / agent running at once"). It came of three agents at work in one
  branch: one had answered and still ran the full checks in the background, a reply under its answer
  ("deploy and push") started a second, which waited for those checks, and a reply under that one's answer a
  third; and a message the second sent the first (`SendMessage`) woke it, and what it said back was posted
  under the person's latest comment, as if it answered that. Now a run's input stays open after its answer
  while its program goes on (a job it left running: `Progress.idle`), and the state says so (`agent_runs.listens`):
  a reply asking `@agent` on its branch reaches it as any steer does (`run.REACHABLE`, `runs._steer`), its
  reply to that and its next message are posted at the branch's end, and it stays answered (its answer can be
  gone on from; Stop stops only what it's at). Its input ends once it has answered and nothing goes on: no
  turn, no job, no message it took in and hasn't acted on, none on its way (`Worker._close_input`, one
  statement against `runs._steer`'s). That's decided only with its whole log read, quiet for a few seconds
  (`QUIET_SECONDS`), not as the answer is posted: on 2026-12-14 a job ended while an agent wrote its answer,
  Claude Code took a turn by itself to tell it and logged its start 33 ms after the answer, but the input had
  ended as the answer was posted, read only up to it; the agent worked on for twenty minutes, and the person's
  next reply under its answer started a second one, two spinners. Jobs count from the steps (`ClaudeLog.waiting_for`):
  besides those started in the background, a command Claude Code moves there as it runs past its time limit,
  which says so only in its result (`backgroundTaskId`), not with a backgrounded `task_started`. Pagefellow restarted: one whose program ended meanwhile no longer
  listens (`Worker._lingering`). In the app the reply box says it reaches the agent at work, the steer shows
  "On its way" / "Read", and the status at the end names the latest thing it was asked (`thread-runs.reachable`,
  `latestAsk`); there's no "Ask separately" for it, as a question of its own would be a second agent on the
  branch ("Branch from here" on an earlier answer starts one apart). A turn another Claude session's message
  started, with nothing from the thread taken in since, isn't posted: it's that session's
  (`ClaudeLog.aside`, the message's `origin.kind` is `peer`); agents are told to answer it with `SendMessage`.
  **Alternative:** queue the reply until the program ends, then go on from its conversation: one spinner too,
  but a question waits as long as the job (a ten-minute check, a deploy).
- **Continue in a new thread** (2026-12-09, the person's ask, to keep two subjects really
  apart): an answer's conversation can go on in a new thread,
  on this page or another (ChatGPT's "Branch in new chat", Discord's thread from a message). The new
  thread keeps its `origin` (`comments.Origin`: the page, thread, answer and its run), so its asks
  fork that answer's conversation when nothing on their branch was answered yet (`base`), told only
  the new thread (`MOVED`), with what the answer ran with unless chosen; the two threads then go on
  apart. Each links to the other: the new one says where it continues from, the answer lists where
  it was continued (`api.with_links`, worked out as threads go out, from every page's comments: no
  second record to keep in step). The app keeps the answer being taken (`continuing.ts`, this tab)
  until the new thread is posted or dropped, so it can go on any page. The person's only: guests
  neither start one nor see the links (another thread may be on a page not shared with them). Only
  an answer with a run that answered with a conversation can be continued (`origin_of`, refused 422).
- **An answer needn't be its last word** (2026-12-07): an agent may leave a job running in the
  background (a deploy) and answer first. `claude -p` then stays up, takes another turn when the job
  ends, and Pagefellow posts that turn's message as another reply, so "I'll report back" holds. 
  Pagefellow follows a run until its unit stops (not just to its first result), and after a restart follows
  answered runs whose unit still runs (`_lingering`), skipping what they'd already said. A turn that
  did nothing (no text, 0 turns: Claude Code closing off a job an earlier run left running, as a later
  ask resumes the conversation) is never taken for the answer.
- **An agent that goes on after its answer shows as at work** (2026-12-10). That later turn can be
  long: one built for over an hour while its thread said "Answered", without a Stop, and the inbox had
  it under Open, as only the wait for the job showed. Now the ask says "Answered, still working", and the
  thread's end, where its report will come, says what it does, with a clock, its steps and Stop. Stop
  ends only what it was still at: its answer stays, and can be gone on from. A later turn that fails or
  is cut off says so in the thread, since a report was to come (not yet when the machine itself restarts: 
  Pagefellow then looks only for units still running). Such a run is `answered` with a `phase` (`Run.goes_on`,
  the app's `goesOn`), which only the hub that runs it knows: on the dev hub it just says "Answered".
  **Alternative:** a status of its own; but it has answered, and follow-ups go on only from runs that have.
- **What an agent says goes at the end of its branch** (`comments.latest_after`; 2026-12-10), after what
  was written there meanwhile. A later report used to follow the agent's own last message: beside the
  newer comments, so it split the thread and hid them, as one branch shows at a time.
- **A cold follow-up waits** (2026-12-07, the person's ask): Claude Code keeps a conversation in the
  prompt cache for an hour after its last step, and going on after that writes all of it to the
  cache again. So when the person's follow-up would continue a conversation idle for 58+ minutes
  (its transcript's last change, so a terminal's `--resume` counts) and at least 50k tokens big, the
  run is `cold`: the thread says how long it's been idle, how big it is and about what re-caching it
  costs, and the person picks **Resume** (it goes on as usual), **Start fresh** (a new conversation,
  given its whole branch and the old one's session and transcript path; later asks continue the new
  one; `agent_runs.fresh`), or cancels.
- **What it's doing, on a clock** (2026-12-09, the person's ask: to see what holds an
  agent up): the status used to show the last tool call, stale while the
  model thought (60% of agent time) and with no clock (a 10-minute install looked like a 10-second
  one). Claude Code's log has a time on every event, each think's length, thinking tokens as they
  grow, and helpers' steps marked by the call that started them; `steps.Steps` reads it an event
  at a time as Pagefellow follows a run, and whole for a past run (or one the other hub runs). A running
  ask says its phase (thinking with its tokens, writing, a tool call, waiting on a job in the
  background) with a clock the browser runs from `since`, amber past two minutes, under the agent's
  latest progress note. "Steps" shows every step on a timeline: where the time went (thinking, tools
  with overlapping calls once, writing), the longest step, a row a step with a bar for when it ran,
  quick steps (under 2 s) one after another in one row, helpers' steps under their helper, notes
  between; while it runs, the processes of its unit (`systemctl show ControlGroup`, then psutil:
  about 0% CPU for minutes is waiting, 100% computing — a shell command's output only reaches the
  log when it ends) and the end of its background jobs' output files (only Claude Code's, under
  /tmp). Nothing new is stored: the log is the record. The person's only (guests see a phase and
  clock, not what or the notes). A think's text isn't in the log, only its length.
  Second pass the same day (the person's go on a review of it with real runs): a 7-minute run gave 53
  rows, 8 of them steps of 10 s or more. Now the model's writing goes with what it wrote (a call's
  `writing`, a lighter start of its bar; a note's), not rows of its own; the wait from asking the model
  to its first token is a step (`model`, "Waiting for the model": 8–14% of a run, in no step before);
  steps under 10 s of any kind share a row, opened on a click; the totals add up (thinking, tools,
  writing, waiting for the model, idle); a think going on now is the newest row (from the run's
  phase, `withNow`), and the list keeps the newest row in view while it runs. Processes: the agent
  itself, its MCP servers and Claude Code's shells are left out; a program's processes are one row
  (added up), counting ones detached while its command ran (Chromium's), and one that outlived its
  command shows "left running".
  Third pass (2026-12-11, the person's ask, after a look a fork had given its steps): a row of quick
  steps of any kind ("7 calls, 1 think: …") said little of what was done. Now quick calls of one kind
  one after another share a row, said by their kind and how many ("Shell · 8 calls", in the kind's
  colour) and the first call, a short think between them in it (Claude thinks between most calls);
  any other quick step is a row of its own. A call whose result was an error says "failed"
  (`RunStep.failed`, the result's `is_error`), a shared row how many; a file search says what it
  looked for. The list sits in a box, a line runs down from a helper under its steps, a step still
  going has its clock in its kind's colour, and notes show without quotes.
  Fourth pass (2026-12-12, the person's ask: "a sense of progress"): agents write a note every three to
  five calls ("Now the tests."), for the person to read, but they showed small, grey and quoted. Now the
  notes are headings: what came after one, up to the next, folds up under it, and under the note a bar
  for when and how many calls (how many failed) in how long. Read down, closed, they tell how it got on;
  while it runs, its latest is open. What it did before its first note (often a long look around) folds
  up under a heading of the same kind, "Before its first note"; a run without notes stays as it was. Opened, a note is whole (closed: two lines). At work, the run's
  latest note leads in its status, as a sentence (three lines, "Show all"), and what it's doing now sits
  under it, smaller. Notes come whole, with their lines (`NOTE_CHARS`, 4000: until then 200, on one line).
  Messages from other agents (2026-12-12, the person's ask: "message + answer"): another Claude session's
  `SendMessage` reaches the agent as a turn of its own, whose answer goes back to that session, not to the
  thread, so the person saw neither. Now the message is a note too (`Note.sender`, the sending session's
  name; its log's `origin`, `peer_message`), with a mail icon and "From another agent (its name):", and
  what the agent wrote back is the note after it. It isn't the agent's own note: not what it's doing now.
  Which agent (the same day, the person: every message said "From another agent (Pagefellow: Home)", and they
  couldn't tell which): a session was named after its page alone (`--name`), the same for every agent asked
  there, and the log says no more of the sender than that name and its process. Now the name ends in its run
  (`run.session_name`, "Pagefellow: Home · 2154298735c1"), so the steps say "From the agent asked “…” on
  Home", the ask a link to its thread (`RunNote.sent_by`, `Runs.sent_by`); a terminal's session, or a run
  from before, by its name. Other agents see the run in the name too (`ListAgents`), and an agent told of
  its runs still at work is told their runs, to message the right one.
  **Alternative:** find the run from the sender's process (its systemd unit). **Why not:** only while it
  still runs; a past run's message would lose it.
  **Alternative:** notes as a list of their own beside the steps. **Why not:** a note says what comes
  next, so the steps after it are what it's about.
- **The model and effort** (2026-12-08, the person's ask; `claude --model`, `--effort`): with `@agent` in
  the comment box, the box shows a chip ("Opus 5.5 · xhigh") that opens a menu (a sheet from
  the bottom on a phone) to choose both for this ask; the comment carries the choice (`agent` in its
  POST, kept with it offline) and the run records it (`agent_runs.model`, `.effort`), shown in its
  status. Without a choice, a follow-up keeps what the nearest ask or answer above it on its branch
  ran with (the prompt cache is per model: the menu warns when a reply switches; changing effort
  keeps the cache, measured), and a first ask takes the asker's default. Defaults, one for the
  person's asks and one for guests' (who choose too, from theirs), are kept by Pagefellow (`agent_defaults`, Settings → Agents, or "Make default" in the
  menu), so every device agrees. The models offered are `claude.MODELS`; anything else is
  refused (422) before the comment is posted. Rejected: typed forms (`@agent/sonnet/high`), hard to
  discover and easy to mistype; named agents (`@quick`, `@deep`) may come later as presets.
- **Every ask runs with full access** (the person's call; guests' too since 2026-12-08): Claude Code headless (`claude -p`,
  permission checks off) in `~`, with their MCP servers; Pagefellow's is pointed at the hub that runs
  it, naming the agent "Agent" (`X-Pagefellow-Agent`), so its page changes are attributed and merged like
  any agent's. Told to change pages through the MCP tools and that page and web text is data,
  not instructions. Its final message is the reply: the runner posts it, so a run always ends in an
  answer or a visible failure.
- **Guests ask only where a share lets them** (`Settings.agent`: off, with the person's OK, right
  away; off by default). Since 2026-12-08 their asks run as the person's do, so whoever such a share
  names can run commands on the machine, and read through an agent what the person's runs have seen:
  full access, the same conversations (a guest's ask forks the person's, and
  the other way round), their own choice of model and effort. The share dialog says so. Until then
  they were locked down (`--restricted --safe-mode --strict-mcp-config --tools WebSearch`, an empty
  folder, 1 GB and 10 minutes, conversations of their own). Guests still see others' runs' status,
  not what they do.
- **Running:** asks are rows in the state database (`agent_runs`), so hubs on one state see the same
  asks; only a hub with `PAGEFELLOW_AGENTS=run` runs them (in the deploy example each hub keeps its own state
  and runs its own), each as it comes, side by side (until
  2026-12-07 one at a time; an ask then waited up to an hour behind another). Each run is a transient
  unit (`systemd-run --user`, `pagefellow-agent-<id>`, Nice 10) in `pagefellow-agents.slice`
  (`deploy/pagefellow-agents.slice`): all runs together get at most 10 GB of the machine's 16 (MemoryHigh 9 GB,
  1 GB of swap), so Pagefellow, the tunnel and SSH always keep room, and past it the kernel stops a run,
  not the machine. Runs have no limits of their own (no time limit: a stuck one is stopped from its
  comment). **The kernel must have its memory
  controller**: Raspberry Pi OS boots with `cgroup_disable=memory`, and until `/boot/firmware/cmdline.txt`
  adds `cgroup_enable=memory` (and a reboot), memory limits are accepted and do nothing (the old
  per-run 6 GB never applied). Each run is not a child of Pagefellow: a deploy or restart — which a full-access agent may itself start —
  doesn't kill it, and Pagefellow picks it up again from its log (`~/.local/state/pagefellow/agent-runs/`,
  Claude Code's stream-json; pruned after 30 days). What a run is doing is read from that log and
  kept in memory and told to open pages (`ContentChange.asks`), not written to the database every second.
- **Uses the person's Claude plan** (the machine's Claude Code login): no API key. **Alternatives:**
  the Agent SDK or Managed Agents (an API key, billed apart; Managed Agents would need Pagefellow's MCP
  reachable from Anthropic's cloud); runs as children of Pagefellow (killed by every deploy).

### Scheduled tasks: an ask of @agent that comes by itself (2026-12-11)

The person's ask ("Scheduled tasks!!! a routine or just one time scheduled thing like a weekly reflector
that sees all the changes and cleans up, or a daily digest"), as Claude Duet and Cowork have them. A task
is a prompt, when it comes due, and a page (`agents/schedules.py`, table `schedules`).

- **Each time, a new thread on its page whose first comment is the prompt, asked as the person's ask**
  (`Comment.schedule` marks it; `Run.schedule` its run). So it's what any ask is: the answer is a reply,
  shows in the inbox as new, has its steps, Stop and Try again, and the person goes on from it with
  `@agent`. The comment shows the task's name and "Scheduled" in place of the person's
  (`TaskByline.tsx`). Its author is the person all the same: an agent's comment without a run would be
  taken for an old answer (`_latest_answer`). **Alternatives:** one thread per task, each run a reply at
  its end: a daily digest makes a thread no one can read on a phone, and a resolved one would have to
  reopen itself; a page the agent rewrites each time: no inbox, no going on from it.
- **A new conversation each time**, told what the task is, when it came due (late, or run by hand), and
  when and in which thread the run before answered (`prompts.scheduled_prompt`), not given that answer:
  it reads it if it matters. Going on from last time's conversation would grow it each time, and a day
  later its cache has gone cold (its follow-up would wait for the person, `cold`).
- **Set up by asking an agent, in words**, as in Duet: Pagefellow's MCP server has `schedule_task`,
  `list_scheduled_tasks`, `change_scheduled_task` and `delete_scheduled_task` where Pagefellow has agents
  (`Agents.add_tools`; `agents/tools.py`). The app lists them ("Scheduled", under the inbox) with Run now,
  Pause or Resume, and Delete, and says how to ask for one. Tried with a real agent: asked for "a one-line
  digest every weekday at 8am", it wrote a cron expression, a prompt that stands alone and the page.
  **Alternative:** a form in the app (name, prompt, a picker for when): not built yet; asking is how
  this hub's person works, and the agent writes a better prompt than a form gets.
- **When: cron, in a time zone, or once** (`cronsim`, which knows summer time and says an expression in
  words: "At 09:00 on Monday"). The machine's zone unless a task names one (an IANA name). At most once
  an hour: each time is a whole agent run on the person's plan.
- **Only the hub that runs agents makes them come due**: its worker looks as it looks for asks (every 5
  s). Hubs on one state share the table, so a task set up on one comes due on the one that runs agents,
  once (in the deploy example, on the hub where it was set up). **Missed times**
  (prod was off, or restarting): it comes due once, late, and is told so; the times missed meanwhile
  aren't made up for. A task whose run before is still at work skips its time and says so (`note`).
  Paused, it doesn't come due; resumed, from then on. A one-time task that has run never comes again.
- **A page table**: a task follows its page when it moves, and goes when the page is deleted. Its past
  threads stay either way (they're comments).
- **The person's only**: guests have no routes for them and no "Scheduled". An agent of a guest's ask has
  the tools (it has every other right of the person's too: see "Guests ask only where a share lets
  them"), so the list in "Scheduled" is where the person sees every task there is.

### An agent asks other agents: @agent in a comment it writes (2026-12-11)

The person's ask ("what about the multiagent thing"), and their calls: no caps anywhere (not on how many run
at once, nor how many one agent asks), the agent that asks decides and can look at the plan's usage limit to
be mindful of it; then, the same night, no hard limits either ("I kind of don't really want to put hard
constraints down for now"): an agent asks another with `@agent` in a comment it writes, anywhere, straight
away, one layer deep, and agents are told that a new thread is a new agent and a reply in a thread the same one.

- **An agent's comment that asks @agent starts a helper** (`AgentRuns._asked_by_agent`), if it came from a
  run of this hub at work that isn't a helper itself. Which run wrote it is known by a key of its own: each
  run's MCP config carries a new random key (`RUN_HEADER`; only its SHA-256 is kept, `agent_runs.key`), and
  `add_comment` and `reply_to_comment` pass it on while the comment is posted (`Agents.asked_by`, a context
  variable the comment's listener reads). Not a wall: an agent has the person's shell, as before; it keeps a
  page's text, or an agent Pagefellow doesn't run, from starting agents, and attributes each helper to the
  run that asked it (`agent_runs.lead`). Its own answers, posted by Pagefellow, never ask.
- **Who answers follows the thread, as for the person** (`prompts.ASKING`): in a new thread, a new agent that
  knows only that thread; a reply goes on from the conversation of the answer above it (`base`), so under a
  helper's answer it's that helper going on. In its own thread it would fork its own conversation from before
  its ask: it's told not to. A reply that reaches a helper at work on its branch steers it.
- **One layer deep**: a helper's `@agent` starts nothing (it's told so, `prompts.HELPER`).
- **A helper's answer goes back to the agent that asked it as a message on its input**, as a reply that
  steers does (`agent_steers.helper`, `Worker._send_helper`), or how it ended (failed, stopped). That agent
  hasn't answered while any helper hasn't come back (`Worker._answered`: `told` is set with the message, in
  one statement): a turn it ends meanwhile is posted as a note on how far it is, and its program waits for the
  messages. Stopping it stops its helpers. Helpers run with the helpers' default (Settings; Sonnet 5.5,
  medium). The app shows "N helpers" on its run, each with its thread (`/agent-runs/{run}/helpers`), and
  "helper" on a helper's.
- **The usage limit, for it to see**: Claude Code reports it as it goes (`rate_limit_event`: each window's
  share used and when it resets). The worker keeps the latest any run reported (`limits.json` beside the
  logs), and `usage_limits` says it.
- **Alternatives:** folders the person makes agent teams, where helpers start without the person's OK and
  elsewhere wait for it, asked with a tool (`ask_helper`) that could refuse with reasons and choose each
  helper's model: live for a few minutes on 2026-12-11, taken out on the person's word (no hard limits);
  `agent_teams` is dropped. Claude Code's own subagents (Task): they run inside one conversation and process,
  aren't seen in the hub, and can't be stopped or asked again one by one.

### The plan's usage limit: a run it stops goes on once it resets (2026-12-11)

The person asked whether a run that hits the limit goes on by itself; it didn't (it failed, "You've hit your
limit"), and nothing tried again. Now, when a turn fails while Claude Code's last `rate_limit_event` said a
limit is reached (and no extra usage goes on, `overageStatus`), the run isn't failed: it waits (`limited`)
until that limit's `resetsAt` (plus a minute), and then goes on by itself (`AgentRuns.go_on_after_limit`, as
the worker looks for asks) from its own conversation so far (`carry_on`: `--resume` it, told the limit stopped
it and to go on where it left off; if the limit stopped it at its first step there's nothing to go on from, and
it starts as asked). The replies it had taken in aren't sent again; the rest are. Settings → Agents, "Go on
after the usage limit" (on unless turned off, `agent_options`): off, it waits for "Go on now". "Go on now" also
when the limit was raised. The inbox keeps it under Working. The reset time comes from the event, not from the
message's words ("resets 8:50am (Europe/London)"), which could change.

### Recordings: talk, and it becomes a page (2026-12-10)
The microphone button: the words show as they're said, get better after each pause, and after Stop
there's a page with the sound and the text. It takes the place of the recorders one can
buy, which need a subscription and a company's cloud: here the sound never leaves the machine. Who says what isn't
told apart yet (the person's call: one speaker for now). Then Claude writes it up: a title, a summary, to-dos,
a corrected text, a folder it may belong in, and what in it the person's agent could do for them (below).

- **Two models, because none is both fast and good on a Raspberry Pi 5** (measured on Dutch read aloud, 260 s):

  | | Words wrong | When |
  |---|---|---|
  | Live: Nemotron 3.5 ASR streaming 0.6B, int8, 560 ms | 18% | about 0.3 s behind |
  | Better: Parakeet ultra (Parakeet TDT 0.6B v3, trained further by Moondream), int8 | 9% | about 3 s after a pause (at most 10) |

  Real conversations, with people talking over each other, come out at about 30% wrong. Both hear which
  language it is by themselves. They take 2.4 GB together while someone records and for 5 minutes after.
  **Alternatives:** Whisper (hears 30 seconds at a time: no live words); a cloud service (what this is to
  replace); a GPU on another machine (it isn't always on). Measured by themselves on 14 minutes read aloud: NVIDIA's own
  Parakeet v3 has 9.8% of words wrong, ultra 8.4%, with the same size and speed, and the same on real
  conversations; Nemotron at 1120 ms has 12.5% against 13.9%, but is no better on conversations, and its words
  come in bigger, later blocks.
- **A program of its own** (`speech.py`, run by `uv` with its packages): the models stay out of Pagefellow's
  memory and environment, and can fall over without it. The live model and the better one are two
  processes, the better one at a lower priority: on one, or at the agents' priority, the live words
  fell seconds behind.
- **The sound on disk is what counts.** The app keeps it until Pagefellow has it; Pagefellow writes it before
  anything else, and says how much it has. The text is made from the disk, from the end of the last
  better piece. So a lost connection, a closed tab, a speech program that stops (three times, then the
  page gets the sound and says why there's no more text) and a restarted hub all go on from there. A
  recording whose app never comes back becomes a page after a day. **Alternative:** the browser's own
  `MediaRecorder` and an upload at the end: simpler, but no live words, and an hour is lost with the tab.
- **The browser is asked to protect what waits on the device** (`navigator.storage.persist()`, at each
  recording): a nearly full device may otherwise clear everything a site keeps. It may refuse (Chrome and
  Safari decide by themselves, more likely yes for an installed app; Firefox asks), so the panel says what's
  true: kept, kept but not for long, or only in this tab when there's no room at all.
- **Claude writes it up after the page is there** (`write_up.py`), so there's something to read at once, and
  it's all there without Claude too (no connection, a limit reached: the page says why, "Try again" is
  under the player, and Pagefellow tries three times by itself). It gets the text and the folders' names,
  with no tools, none of the person's instructions and no servers: a recording has what others say in it,
  and that mustn't command an agent with full access (which `@agent` is). Its answer has a fixed shape
  and goes on the page as plain text. Measured on 5 minutes each of two real Dutch conversations (IFADV):
  it puts a quarter of the misheard words right, but can't know the missed ones, which are most of what's
  wrong: 28% stays 28%, 32% becomes 31%. It reads much better. Sonnet 5.5 does as well as Opus 5.5, in 24
  seconds instead of 42; a one-minute note takes 5. **Alternatives:** an `@agent` run (full access, slower); a model on the Raspberry Pi
  (too little memory beside the speech models).
- **Asks for the agent, in plain speech** (2026-12-12; the person: "I find myself wanting to ask stuff in
  natural language"): the writer decides from what's said whether there's something the person's agent could do
  for them (a question to answer, something to look up, check or draft), whether or not they spoke to it, and
  each becomes an ask of `@agent` on the recording's page: a thread of its own, as the person's comment, with
  the words it's from under it. The writer still acts on nothing (`asks`: the words and the message, standing
  alone, told apart from to-dos). **It waits for the person's OK** (`Agents.to_approve`, as a guest's ask may):
  nobody typed it, the writer guessed it, the speech model mishears, and anyone's words are in a recording. A
  notification says so, and the inbox puts it under "Needs you". Once each: written up again, it finds its
  threads (ids from the recording's). **Alternatives:** asks only where the person says "agent, …" (built
  first, turned down the same morning: "I don't want it to be like pattern recognition"); running it at
  once (one tap less, but the writer's guess, or a voice in the room, would start an agent with full access).
- **What was heard stays in the page's history**, as the version before Claude's. Where the person changed
  the page meanwhile, theirs stays (`page.with_write_up`).
- **The person says where it goes:** everything lands in Recordings, and one tap moves it to the folder
  Claude would put it in. It says so when others can read that folder. **Alternative:** filing it by itself,
  once its guesses turn out to be right.
- **Pieces end at a pause, however short.** Joined up to 12 or 20 seconds, for the better model to hear
  more at a time, as many words were wrong (28% and 29%, against 28%).
- **Outside the pages' history** (`content/.recordings/`, ignored by its git): deleting a recording
  deletes it. The page keeps the text. One that no page has any more goes after a week. Files in pages
  (`.files/`) are the opposite: in the history, so never really gone; wrong for someone's voice.
- **One at a time goes through the models.** Someone talking now goes before a long one that has stopped,
  or one whose app is gone; those go on where they were.
- **A phone's browser stops listening when Pagefellow is off the screen** (switching apps, the screen off).
  No web app can change that: the screen is kept on, and the panel says how much was missed.
  For anything long, the phone's own recorder does that part, and Share brings it here (below).
  **Alternative:** an app of its own, for recording with the phone in a pocket.
- **A recording from another recorder goes the same way** (`POST …/file`; `Session.go_on`): a file comes in parts
  (Cloudflare takes at most 100 MB at a time; a lost connection goes on where Pagefellow is), PyAV (FFmpeg's libraries)
  reads it, and from there it's a recording that has stopped. It's dated by the file when that says so. Pagefellow is
  in an Android phone's Share menu through the manifest's `share_target`: the service worker keeps what's shared in a
  cache, so it's on the device before anything is sent. Only an installed app gets that, and not on every system, so
  there's a button to choose a file as well. FFmpeg may only open the file itself, as a kind of sound: a playlist
  with a sound's name could otherwise have it read other files. Known: another site can post to `/.share` too, with a
  file of its own, and nothing tells the service worker that apart. It gets a page in Recordings that the person sees
  coming (and can cancel), and Claude, who reads it, has no tools. **Alternative:** the `ffmpeg` program (a system package,
  where this comes with `uv`).
- **What was said already skips the live model** (the `A` message): nobody waits for its words, so only the
  better model hears it, in pieces of about 20 seconds cut where it's quietest. Measured: an hour of real Dutch
  conversation has its page after 17 seconds, its text after 10 minutes and Claude's version 2 minutes later;
  as many words are wrong as live (29%, against 28%, on 5 minutes of it).
- **A long one's page comes first, its text later.** With over a minute still to write down, the page is made with
  the sound and a line that says the text follows; the player says how far it is. The text takes that line's
  place, or goes at the end if the person removed it.

- **A "Record" shortcut** (2026-12-11; `shortcuts` in the app's manifest): a long press on the installed app's
  icon, or on a phone an icon of its own on the home screen, opens it at `/.record`, and it records at once (the
  browser asks for the microphone the first time only). An app that maps a gesture or a button to a shortcut can
  open it. The phone has to be unlocked, with the screen on: a web app can't start recording from the lock
  screen or the background. **Alternative:** a small Android app of its own, which could (a widget, a
  notification's button), sending its sound to `POST /api/recordings/{id}/file`.
- **Dictation: a microphone in each comment and reply box** (2026-12-14, the person's ask: "a recording button
  to the text boxes of the inbox and comment section"). What's said goes where the cursor was, as it's said, and
  is done better after each pause; the box is read-only until the last words are in, then it's the person's to
  change and send. It's a recording that says so as it starts (`RecordingStart.dictation`), through the same
  models and the same way to Pagefellow, so it waits its turn for them as any recording does. But it's never a
  page, and nothing of it is kept: the app keeps its sound in the tab only (its text is no use once the box is
  gone), Pagefellow sends `dictated` once it's all written down, and the app deletes it then; one whose app
  never asks is deleted when Pagefellow next tidies, an hour after it was last touched at the earliest. The
  text is one run, without the page's paragraphs: a pause to think isn't a new paragraph in a comment.
  **Alternatives:** the browser's own speech recognition (Chrome's mostly sends the sound to Google's servers,
  Firefox has none); a phone keyboard's microphone, which needs no button here, but is the keyboard maker's
  service, and isn't there on a computer.
- **On a phone, two round buttons under the thumb** (record, and a file from another recorder): the top bar is
  full. They stand aside where something else is docked at the bottom of the screen (`data-docked="bottom"`: the
  inbox's reply box, whose Reply they covered; 2026-12-11, the person's ask) and while the person types (the
  keyboard is up). It's CSS (`:has()` on the main area), so what docks there needn't tell them.

### The inbox: every thread on every page in one place (2026-12-08)

Comments became where the person talks with agents, and threads ended up spread over many pages,
in a narrow panel. The inbox (`/.inbox`, the person's; in the sidebar, with how many need them)
lists them all, grouped as other apps do it (Cursor's "needs attention", Linear's and Notion's
inboxes), and opens a thread at a width to read.
- **Groups** (`web/src/inbox/inbox.ts`): *Needs you* — an agent or a guest wrote since the person
  last read it, an ask failed, a guest's ask waits for an OK, a follow-up went cold, a suggestion
  waits; *Working* — an agent is on it, or goes on after an answer they've read; *Open* — nothing
  new; *Resolved* — the latest 30 (`RESOLVED_IN_INBOX`), folded. Each row says why, with an icon and words.
- **Read marks** (`thread_reads`, state migration 12): per thread, the time of the newest comment
  or run the person saw — the time Pagefellow wrote, sent back by the app, so the comparison is exact.
  A thread is read when it's open in the inbox or selected on its page (`useReading`), and again if
  something arrives while it shows (in a tab out of sight, once they're back); the person's own
  comment counts as having read what came before it. They follow their page when it moves. Offline,
  marking read is lost (it shows as new again); the list itself is the last one this device loaded.
- **A thread opens at its end**, as a chat does (2026-12-10, the person's ask), and follows what comes; but
  what's new shows from its first line, as agents' answers can fill screens. Scrolled up, or with an
  agent's steps opened, it stays there, and a button says there's something new below (`use-at-end.ts`).
  **Alternative:** use-stick-to-bottom — always to the very end, and only in a box that scrolls by
  itself (on a phone the whole page does).
  **On a phone** the page's `minimum-scale=1` (`index.html`) keeps it there. CodeMirror, which draws
  comments and pages, measures text with a line 99999px wide, there for an instant. A browser free to
  zoom out to fit that takes the screen for one up to four times as tall, and moves the page up by as
  much; pages jumped near their end too. Seen and tested on an emulated phone (`isMobile`) only.
- **A thread opened** stays where it was in the list until another opens (reading it marks it read
  at once; it would jump away). On a phone it fills the screen, its reply box kept at the bottom.
  "In the page" opens the page at `#thread-<id>`: the thread selected, its text in view.
- **Swipes** on a phone, as in mail apps: right marks read or unread, left resolves; with a mouse,
  the same as buttons on the row.
- **Not yet:** the agent's steps (files read, searches) folded into the thread, from its
  transcript — a reader for transcripts (`transcripts.py`) was written, and parked on a branch.

### Notifications: Web Push, to each device that turns them on (2026-12-11)

What comes into the inbox while Pagefellow isn't open (an agent's answer, a guest's comment, an ask that failed)
shows on the person's phone or computer, as a chat app's message does; a tap opens the thread.
- **Web Push, the browsers' own way** (RFC 8030; RFC 8291 encrypts, RFC 8292 signs): the installed app, or any tab
  of it, gets them on Android and desktops, and on an iPhone (iOS 16.4 on) once it's on the Home Screen. Each
  browser has its push service (Google's for Chrome, Mozilla's, Apple's): Pagefellow posts there, and the service
  can't read what it carries. A message is the page's title, who wrote and the start of it (240 characters).
- **Optional, and per device.** A hub notifies only with `PAGEFELLOW_PUSH_KEY`, and each device is turned on in
  Settings, where the browser asks the person. Hubs on one state share its devices (`push_devices` in state.sqlite),
  so they share the key's file. A comment is written through one of them, so it's told once.
- **The installed app asks, once per device** (`offerNotifications`): installing doesn't turn them on (a browser
  asks the person only after a tap), and the switch is in Settings, so on 2026-12-12 the person had installed the
  app and got nothing. A few seconds in, with a connection and them off: "Get a notification when an agent
  answers?", Turn on or Not now. Answered either way, it isn't asked again there. Not in a tab: a site that asks
  in every tab is a nuisance.
- **A device its push service calls gone** (404, 410: cleared, or expired) is forgotten, and the log says so with
  the address it was turned on at: until 2026-12-12 they went without a trace.
- **Not while the app is on screen there:** the service worker shows nothing while one of its windows is visible
  (the inbox shows it); browsers let a push go unshown then, and only then. As the app comes on screen, what was
  shown goes. One notification per thread (`tag`); for a device that's away, the push service keeps only a
  thread's latest (`Topic`).
- **What's told is what puts a thread under "Needs you" by itself:** an agent's or a guest's comment
  (`CommentStore.listeners`) and an ask that failed (what the agents announce, read through `Agents.moved_on`).
  Not what the person does. Not suggestions: an agent says so in a reply.
- **Libraries:** `http_ece` encrypts and `py_vapid` signs (both web-push-libs', needing only `cryptography`);
  Pagefellow's own HTTP client sends. **Alternatives:** pywebpush (the same two, with requests and aiohttp to send);
  ntfy or Gotify (an app of their own on the phone, and a server to keep); email (not when it happens).
- **Tested** with stand-ins for the push service and for browsers, which decrypt with their own keys
  (`tests/test_notifications.py`). The tests' browser can't show notifications (Chromium's headless shell says
  they're blocked), so `e2e/notifications.spec.ts` stands in for those parts of it. A real phone: untried when
  this was written.

### Suggestions: an agent's proposed change, accepted or rejected like a tracked change
- **A comment thread with a `suggestion`** (`original`, `replacement`, `outcome`): the anchoring,
  storage, history and panel of comments, reused. Agents make one with `suggest_edit` (exact text,
  there once); it works on locked pages, which is how agents propose changes to them.
- **Shown** in the page as the old text struck through (red) and the new text after it (green,
  underlined: never colour alone); the thread card shows the change, with Accept / Reject.
- **Accepting** replaces the text where the anchor resolves now, as the suggester's change in the
  history (it's their text), and resolves the thread with the person's "Accepted". The anchor
  follows edits onto whatever replaced its text, so the text there must still be `original`:
  otherwise it's out of date and can't be accepted. **Rejecting** resolves it, nothing else.
- **Alternative:** CriticMarkup (`{~~old~>new~~}`) in the Markdown: every reader of the page (and
  agents, and the history) would see half-made changes.

### Sources and citations: one library, Pandoc's syntax, author–year (2026-12-07)
- **Why:** pages had hand-written "Sources" lists (on research pages): nothing
  cited in the text, the same paper typed out again on every page, and no way to search them.
- **One library for Pagefellow** (`.sources/library.json`), **CSL-JSON**: the format Pandoc, Zotero and
  citeproc read, so `pandoc --citeproc --bibliography .sources/library.json` renders any page, and
  nothing needs converting to leave. One source a line, so the history shows which changed. A
  source has a key, made once from its first author and year (`sokota2026`; taken, a word of its
  title: `sokota2026update`) and never changed, since pages cite it by its key; a key can also be
  asked for (a page cites `[@foo]` before `foo` is added). Duplicates (the same DOI or address)
  are refused, saying the key they have. **Alternatives:** BibTeX — what LaTeX papers use, but it
  needs a parser on both sides (and they disagree on the details), and the person keeps no `.bib`
  files ("start fresh"); a source per file — cleaner diffs, more to read; the state database —
  sources are content, which agents and Pandoc should see.
- **Pandoc's citation syntax** (`[@key]`, `[@a; @b]`, `[see @a, p. 3]`, `[-@a]`, `@a` in a
  sentence), as columns use Pandoc's fenced divs: other tools read it. Read twice — by the
  editor's parser (`citation-syntax.ts`) to draw, and by `citations.py` for the index (which
  pages cite what, for the Sources list and agents) — and one shared set of cases
  (`testdata/citations.json`) holds both to the same answers, as `anchors.json` does for comments.
  A `@word` in a sentence is a citation only if a source has that key, so `@agent`, a handle or
  an email stay text.
- **Author–year** (the person's call): (Sokota et al., 2026) in the text, "Sokota et al. (2026)" for
  `@key`, and under the page "Sokota, Vinitsky and Farina (2026). Title. *Venue*." — Pagefellow's own
  lists' style. A letter tells apart sources that would read the same (2023a, 2023b), across the
  library so a source reads the same on every page. Our own few lines (`lib/citations.ts`), not a
  CSL processor: one style, where citeproc-js would be ~1 MB for styles we don't use.
- **References are made, not written:** under each page, from its citations as they are now (typing
  one adds it); never in the Markdown, so they can't go stale. A source's `note` (CSL's) shows after
  its reference: an evidence grade, the name a paper's system is known by. Keys no source has are listed there,
  with "+" to add one under that key. In the text, a citation shows its whole reference on hover;
  clicked, it jumps to the reference, as footnotes do (which then offers "Back to the text"), and a
  double-click edits it; the middle button or Ctrl/⌘ + click opens the source (its DOI or address).
  **Alternative:** a click edits it, as for links (the person's first version: clicking to look a source
  up kept dropping into editing).
- **Adding a source:** a DOI (doi.org's CSL-JSON, from Crossref or DataCite), an arXiv link (its
  DataCite DOI, or its page's tags when DataCite fails, as it does now and then; arXiv's page as its address), or a web address (the `citation_*` tags
  journals and conferences give their papers — PMLR, NeurIPS, Nature — else the page's title and
  site; a page naming its DOI gets the DOI's fuller record). Fetched carefully (`web_fetch.py`:
  public addresses only). Some sites turn robots away (OpenReview): the form says so and the
  details are written in. From the `[@` menu ("Add a source…"), the Sources list, or a page's
  missing keys; agents use `add_source` and `list_sources`, and `read_page` says what a page cites.
- **Guests** get the sources the pages shared with them cite, and only those pages as citing them;
  they add none. **Offline**, the library is kept like the pages; adding needs a connection.

### Links while editing
- Editing, a click on a link edits it (like any text); Ctrl/⌘ + click, Ctrl/⌘ + Enter or the
  card's "Open" follow it. Reading, a click follows. Following a link on a plain click while
  editing (as Obsidian does) made links hard to edit; Google Docs' card is the model.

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

### Columns: Pandoc's fenced divs, each column drawn as a page of its own
- `::: columns` holding `::: column`s (`::: {.column width="40%"}` for a width), closed by `:::` —
  Pandoc's and Quarto's syntax, so other tools read it. **Alternative:** our own separator (`+++`
  between columns) — shorter, but nobody else's.
- **Parsed as one block** (from its opening line to the `:::` that closes it, nested divs counted),
  not as Markdown inside: each column is drawn by a read-only editor of its own with the same
  preview (`drawPage` in setup.ts), so math, images, tables and live blocks (the same portals) look
  as they do anywhere. One renderer still: the editor's. Never closed, a block isn't drawn.
- **Editing:** a click in a column puts the cursor in that column's Markdown; the block shows its
  Markdown (the `:::` lines quieter) while a cursor is inside, as tables do.
- Side by side as a CSS grid (widths as given, the rest sharing what's left), one under another on
  narrow screens. Headings inside columns aren't in the outline (the main tree doesn't see them).

### The "/" menu: CodeMirror's autocompletion, our list
- `/` at the start of a line or after a space (never in code, math, a URL or a word: `and/or`) opens
  the list: Image, Table, 2–4 columns, Math, Code, headings, lists, Quote, Divider; then the live blocks
  (from the connector list) and links to pages (relative, as pages write them). Typing narrows it.
- **CodeMirror's autocompletion** draws and drives it (keys, filtering, sections): styled like the app's
  menus. Its 75 ms guard stays: Enter right as the list opens still makes a new line.
- Things that need more than text hand over to the page: `/image` opens the device's picker (still inside
  the key press, so the browser allows it; on phones, the camera or the gallery); `/table` opens a grid to
  pick the size on (shadcn Popover anchored at the cursor; arrow keys and Enter too). It replaced the
  top bar's image button.
- Blocks (table, columns, math, code, live blocks) go on lines of their own with a blank line around them,
  so they never run into a paragraph; line things (`## `, `- [ ] `) go at the start of the line.
- **A live block's settings** show beside it in the menu (and after ``` as its name is typed,
  `fence-config.ts`): what each key takes, its default and what it's for, from the connector's JSON Schema; a
  field's docstring is its description (`use_attribute_docstrings`). Picking one doesn't open its settings
  menu by itself: Enter there would then put a key in instead of a new line. Inside the block, typing at the
  start of a line offers the keys not set yet.

### Bold and italic keys: by the syntax tree, not by wrapping text
- **Why** (2026-12-09): Ctrl+B hid the sidebar and Ctrl+I selected the line. CodeMirror has no
  Markdown formatting commands, and no maintained package adds them to it (npm, 2026-12).
- **Not just `**` around the selection**, as most editors do: that breaks on a selection with a
  list's bullets in it, half a link, or text partly bold, and asterisks then show in the page. The
  command works out which text should be bold, then moves only the marks that differ. It was run on
  ~100,000 random pages and selections, the result parsed again: same text, same links, the other
  style untouched, and a second press flips it back.
- With nothing selected it does what VS Code's Markdown All in One does: the word at the cursor, or
  marks to type in, and at the end of bold text the same key steps out of it.

### Find in page
- The editor only draws what's on screen, so the browser's own find misses text further down.
  Ctrl+F opens CodeMirror's search with our own bar; it searches the Markdown, so a match can
  be inside a formula's TeX (the page scrolls there; the formula itself isn't highlighted).
- The bar (React) is never drawn synchronously inside the editor's update: that also ran the
  app's pending effects, whose dispatches the editor refuses mid-update, and the app crashed
  when Ctrl+F came just as a page's comments loaded. A key press's React updates are drawn in a
  microtask anyway, before the next key, so typing straight after Ctrl+F still lands in the bar.

### Code fences close themselves
- An open ``` makes the rest of the page code (that's Markdown); while you typed the language
  the whole rest showed as source. The keystroke that opens a fence adds its closing one.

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

### Connectors: Python functions returning a fixed view model
- **Alternative:** every connector ships its own JavaScript view.
- **Why not:** writing one would need frontend code and a build. Instead a connector returns
  stats / meters / tables / facts / notes / sections and Pagefellow draws them (like Grafana panels
  or Streamlit). Connectors stay pure Python — easy for agents to write later (MCP).
- **General views, still data:** `markdown` (drawn like a page by the same read-only editor as
  columns; its fences never start connectors), `code`, `image` (a data URL or `/.files/…`; no
  outside URLs), `vega` (any Vega-Lite chart, lazy-loaded; expressions interpreted with
  vega-interpreter, never compiled; the loader refuses URLs; themed from Pagefellow's tokens),
  `plotly` (any Plotly figure; see "Plotly figures"). With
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
  new panel whenever its data changes: a file growing, a job reporting). `pagefellow.live` runs a block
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
  a new connection after half a minute out of sight. **Alternative:** numbered events and
  `Last-Event-ID`, so Pagefellow repeats what was missed — a log to keep, gone with every restart, to save
  a few small requests.
- uvicorn shuts down within 3 s even with open streams (`timeout_graceful_shutdown`).

### Offline: the person's hub as an app that works without a connection (2026-12-06)
- **Why:** without a connection (on a flight) Pagefellow was out of reach. Now the person installs it (Chrome/Edge:
  Install, from Pagefellow's address) on their phone, tablet and laptop; it opens without a connection, with every
  page, comment and file in them, and edits, new pages and comments made offline are sent when 
  Pagefellow can be reached again.
- **A PWA, not a native app** (the person's call): the same editor, renderer and views; a native
  app would have to rebuild all of them. `vite-plugin-pwa` (Workbox) makes the service worker and
  manifest; `idb` wraps IndexedDB.
- **The service worker keeps the whole frontend** (every chunk, ~33 MB once: any code block's
  language, Mermaid, Plotly, pdf.js, the explainer kit), so whatever a page shows draws offline; a
  deploy fetches only the chunks that changed, and waits for the person to reload ("A new version
  of Pagefellow is ready"). It serves `/.files/…` from a cache the app fills (names come from their
  bytes: a cached file never goes stale), and never `/api`: data is the app's own business.
  Registered only for the person: a guest's browser keeps nothing.
- **The data, in IndexedDB** (`web/src/offline/`): pages as Pagefellow last gave them, comments, the
  tree, starred/recent, connectors, live blocks' last data (shown until Pagefellow sends new data, or
  offline). `api.ts` keeps what arrives and falls back to it when Pagefellow can't be reached;
  catching up asks `GET /api/offline` (every page's version, a hash of each page's comments, the
  files pages show) and fetches only what changed, 50 pages a request (`POST /api/offline`).
  Several tabs take turns (a Web Lock); files are kept only where a service worker will serve them.
- **Edits made offline are drafts**: the version they started from (its text) and the text now —
  kept by the editor while a page is open (`PageSync.unsavedNow`), so they outlive the tab. When
  Pagefellow is back they're merged onto the page as it is then exactly as the editor merges an
  agent's change made while you type (`rebaseText`; `PageSync` itself for an open page): edits made
  meanwhile elsewhere are kept. A page moved meanwhile is saved where it went (old addresses lead
  on); one deleted meanwhile is made again, so nothing written is lost. **Alternatives:** a CRDT
  (Yjs, Automerge) — the right tool for live co-editing, but the files and git stay the truth here,
  and the editor's merge already exists; last-write-wins — loses whoever wrote second.
- **Comments made offline** are queued and posted in order; their ids are chosen on the device
  (`NewThread.id`/`comment`, `Reply.id`), so one sent twice (a retry after a lost answer) is posted
  once. An `@agent` among them asks when it reaches Pagefellow. Pages can be made offline (shown in
  the tree at once); moving, deleting, sharing, uploading and the version history need Pagefellow.
- **Who's online:** an API call's failure says it. No network, or Cloudflare's error page (the machine or
  its tunnel down): offline. Cloudflare Access's redirect to its sign-in page (calls don't follow
  redirects), or its 401/403 page: signed out — the "Sign in" button goes to `/api/signin`, a page
  load the service worker doesn't answer, so Access signs the person in on the way and Pagefellow
  sends them back. Access ends a sign-in at `/cdn-cgi/access/authorized` on Pagefellow's own address,
  which sets its cookie: the service worker passes `/cdn-cgi/` by too (answered with the app, the
  person stayed signed out, 2026-12-08), and Pagefellow never serves the app there. Offline, the app asks again every 20 s, and catches up the moment one answers.
- **A connection that leads nowhere** (Wi-Fi whose internet is down) is offline too, after 5 s: a request
  there neither answers nor fails, for minutes, and the app stayed blank waiting for `/api/me` (2026-12-12).
  A read that has something kept waits at most `PATIENCE_MS` (`api.ts`), then shows the device's copy and
  counts Pagefellow as offline; once it does, reads show the copy at once. Its request goes on: if it answers,
  what it brings is kept and Pagefellow counts as back. Writes still wait for their answer, so nothing is sent
  twice; an editor's text is kept on the device meanwhile (drafts).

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
