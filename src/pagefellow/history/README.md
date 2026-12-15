# History — `src/pagefellow/history/`

Every change made through Pagefellow is a commit in the content folder's git, one per editing session, under its
author's name (an agent's marked); a page's versions are read back from it. The app's half is
`web/src/history/`.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | `History`: changes made through the store become commits in the content folder's git, one per editing session. |
| `versions.py` | A page's versions from the history (newest first, through moves), what each changed, and restoring one. |
| `routes.py`, `schemas.py` | `/api/history…` (the page is a query parameter): a page's versions, one's text, restoring one. |
| `tools.py` | The agents' MCP tools for it: `page_history`, `read_page_version`, `restore_page_version`. Added to the server by `mcp_server.build`. |

## In the app

| Path | Job |
|---|---|
| `web/src/history/` | A page's versions, opened from the save status: the list (`PageHistory`), what a version changed (`VersionDiff`, @codemirror/merge's unified view), restore. |

## Tests

`tests/test_history.py`, `test_versions.py`; in a browser, `web/e2e/history.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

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
