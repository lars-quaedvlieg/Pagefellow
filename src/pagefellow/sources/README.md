# Sources and citations — `src/pagefellow/sources/`

The library pages cite from, and finding a source's details. Reading citations in a page is the core's
(`citations.py`, which the page index uses too); the app's half is `web/src/sources/`, and in the editor
`citation-syntax.ts` and `citations.ts`.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | `SourceStore`: the sources pages cite, `.sources/library.json` (CSL-JSON), each with a key made once; `SourceLookup`: a source's details from a DOI (doi.org), an arXiv link (its DataCite DOI) or a page's `citation_*` tags. |
| `routes.py`, `schemas.py` | `/api/sources…`: the library (`library_view`: a guest's, only what their pages cite), looking one up, adding, changing, removing. |
| `tools.py` | The agents' MCP tools for it: `add_source`, `list_sources`. Added to the server by `mcp_server.build`. |

## In the app

| Path | Job |
|---|---|
| `web/src/sources/` | Sources: `store.ts` (the library on this device, for every editor and list), `References.tsx` (a page's references, under it), `SourcesDialog.tsx` (every source: search, by space, who cites it), `SourceForm.tsx` (add one, looked up or written in; change one), `SourcesUi.tsx` (opening them: the person's). How sources read is `lib/citations.ts`. |

## Tests

`tests/test_sources.py`; in a browser, `web/e2e/sources.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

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
