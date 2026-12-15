# The trash — `src/pagefellow/trash/`

Deleted pages wait here a week, to be put back or deleted for good. Deleting itself is the pages' own
(`PageStore.delete`, `DELETE /api/pages/…` in `api.py`); the app's half is `web/src/trash/` and, in the page
tree, `web/src/tree/trashing.ts`.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | `Trash`: deleted pages in `content/.trash/`, an item each (the page, the pages inside it, their comments, `trashed.json`); deleting one for good, emptying it, and what's been there a week going by itself (`keep_tidy`, hourly). |
| `routes.py`, `schemas.py` | `/api/trash`, `POST /api/trash/{id}/restore`, `DELETE /api/trash[/{id}]`, and what they say. |

## In the app

| Path | Job |
|---|---|
| `web/src/trash/` | The trash at `/.trash` (the sidebar's bin, beside Settings): `TrashView` (each deleted page, where it was, when it goes; Restore, Delete for good, Empty trash; follows Pagefellow), `trash.ts` (its address, "goes for good in …"). |

## Tests

`tests/test_trash.py`; in a browser, `web/e2e/trash.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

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
