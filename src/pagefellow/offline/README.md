# Offline — `src/pagefellow/offline/`

The person's hub is an installable app that works without a connection. Most of it is the app's
(`web/src/offline/`); the server's part is what a device asks for to catch up.

## On the server

| Module | Job |
|---|---|
| `routes.py`, `schemas.py` | `/api/offline`: every page's version and a hash of its comments, so a device fetches only what changed; `POST /api/offline`: many pages and comments in one answer. |

## In the app

| Path | Job |
|---|---|
| `web/src/offline/` | The offline app (the person's): `store.ts` (IndexedDB through `idb`: pages, comments, tree, drafts, the outbox, live blocks' last data), `connection.ts` (online, offline or signed out; what waits), `drafts.ts` (edits not yet saved), `sync.ts` (sending what waits, fetching what changed, files into the service worker's cache), `search.ts` (searching what's kept), `service-worker.ts` (registering it; a new version waits for a reload). `api.ts` is where reads fall back to what's kept and comments and new pages are kept. |
| `components/ConnectionBadge.tsx` | Offline, signed out (a "Sign in" button) or syncing, in the top bar; nothing while all's well. |

## Tests

`tests/test_offline.py`; in a browser, `web/e2e/offline.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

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
  the tree at once); moving, deleting, sharing, uploading and the version history need Pagefellow
  (a comment with files waits in its box, and says so).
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
