# The page editor — `web/src/editor/`

The live-preview Markdown editor every page is (CodeMirror 6): rendered Markdown, the source showing where the
cursor is. How a kind of Markdown shows is one rule in `render-rules.ts`; block views are plain React
(`../blocks/`), drawn in by portals.

## In the app

| Path                  | Job                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `markdown.ts`         | The Markdown dialect (CommonMark + GitHub's tables, task lists, autolinks + math) and helpers that read the syntax tree; `safeHref` (no `javascript:` links).                                                                                                                                                                                                                                                                                      |
| `columns-syntax.ts`   | Columns as Pandoc/Quarto fenced divs (`::: columns` / `::: column`): a block for the parser, split into its columns (`columnsOf`) for the widget.                                                                                                                                                                                                                                                                                                  |
| `math-syntax.ts`      | `$…$`, `\(…\)`, `$$…$$`, `\[…\]` for the lezer Markdown parser.                                                                                                                                                                                                                                                                                                                                                                                    |
| `citation-syntax.ts`  | Citations for the parser, Pandoc's syntax: `[@a; see @b, p. 3]` (`Citation`) and `@key` in a sentence (`NarrativeCitation`); the keys a page cites. `testdata/citations.json` holds it and `citations.py` to the same cases.                                                                                                                                                                                                                       |
| `citations.ts`        | The library as editor state (citations redraw when it changes), and the `[@` menu: sources by key, author, year or title, and "Add a source…".                                                                                                                                                                                                                                                                                                     |
| `preview.ts`          | When the page is redrawn and where cursors count: only for someone editing, never while the mouse is down.                                                                                                                                                                                                                                                                                                                                         |
| `interaction.ts`      | Whether someone is editing (focused, editable) and whether the mouse is down.                                                                                                                                                                                                                                                                                                                                                                      |
| `links.ts`            | Links: when a click follows one (reading always; editing with Ctrl/⌘), the card above a link the cursor is in.                                                                                                                                                                                                                                                                                                                                     |
| `find.tsx`            | Find in page (Ctrl+F) over the whole page, with our own bar; the shortcut lives as long as the editor.                                                                                                                                                                                                                                                                                                                                             |
| `comments.ts`         | Comments in the editor: highlights kept on their text, "Comment" on a selection, a click opening a thread.                                                                                                                                                                                                                                                                                                                                         |
| `anchors.ts`          | Finding a comment's text again (the same rule as `src/pagefellow/comments/anchors.py`; both run `testdata/anchors.json`).                                                                                                                                                                                                                                                                                                                          |
| `close-fences.ts`     | Typing ``` adds the closing fence.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `tab-key.ts`          | Tab and Shift+Tab: nesting list items, a table's cells, indenting code.                                                                                                                                                                                                                                                                                                                                                                            |
| `bold-italic.ts`      | Ctrl+B and Ctrl+I, on and off, by the syntax tree; in a comment's text field too.                                                                                                                                                                                                                                                                                                                                                                  |
| `uploads.ts`          | Files into a page: paste, drop, `/image`, `/file`; uploaded, then their Markdown on a line of their own (an "Uploading…" note holds the place meanwhile, as a decoration).                                                                                                                                                                                                                                                                         |
| `outline.ts`          | The page's headings from the syntax tree (not its title, nothing in code), kept current as it changes; where a heading is on screen, and scrolling one to the top.                                                                                                                                                                                                                                                                                 |
| `figure.ts`           | An image's size and caption, Obsidian's way (`![alt\|50%](src "caption")`): read from its alt text and title, and written by the buttons under an image being edited.                                                                                                                                                                                                                                                                              |
| `slash.ts`            | The "/" menu (CodeMirror's autocompletion): what can go in the page, live blocks, links to pages; blocks land on lines of their own. The table's size comes from `TableSizePicker`.                                                                                                                                                                                                                                                                |
| `fence-config.ts`     | A live block's settings while it's written: after `its name (from two letters on, by start:`c and Enter still makes C code), each with its settings beside it (key, what it takes, default, docstring, from the connector's JSON Schema); inside the block, at the start of a line, the keys not set yet. The "/" menu's live blocks show the same panel.                                                                                          |
| `latex-completion.ts` | The "\\" menu in math: also in a formula still being typed (it closes the formula and re-parses to tell), never after `\\` (a line break in TeX). The page's macros first; each option drawn by KaTeX beside its name; arguments as snippet fields. Matches names by start, then by containing what's typed: not CodeMirror's fuzzy matching, noisy on short TeX names. Shares the editor's one `autocompletion()` with the "/" menu (`setup.ts`). |
| `latex-commands.ts`   | The commands offered: the common ones, written compactly (`frac{#}{#}`, `mathbb{#R}`); a test has KaTeX draw each. Not all ~900 KaTeX knows (KaTeX has no public list, and rare ones crowd the menu); `codemirror-lang-latex` has a list, but for whole LaTeX documents and under the AGPL.                                                                                                                                                        |
| `bionic.ts`           | Bionic reading: the start of each word in running text drawn bold (a setting; never in the Markdown).                                                                                                                                                                                                                                                                                                                                              |
| `render-rules.ts`     | How each kind of Markdown shows: one small rule per syntax node; a pure function of the document and the cursors.                                                                                                                                                                                                                                                                                                                                  |
| `widgets.ts`          | What rendered Markdown becomes: formulas, tables, bullets, checkboxes, and the elements block views are drawn into. Clicking one shows its source; in a table, code or a diagram a drag or double-click selects text instead.                                                                                                                                                                                                                      |
| `table.ts`            | A table's Markdown as an HTML table, cells built from the syntax tree as DOM nodes (images too).                                                                                                                                                                                                                                                                                                                                                   |
| `math.ts`             | KaTeX, and macros a page defines with `\gdef` (for the whole page).                                                                                                                                                                                                                                                                                                                                                                                |
| `portals.ts`          | The elements in the editor that React fills with block views.                                                                                                                                                                                                                                                                                                                                                                                      |
| `sync.ts`             | `PageSync`: autosave, and merging changes made elsewhere into the editor.                                                                                                                                                                                                                                                                                                                                                                          |
| `setup.ts`            | The editor's extensions in one place; `#L12` line targets.                                                                                                                                                                                                                                                                                                                                                                                         |

## Tests

Unit tests beside each module (`*.test.ts`); in a browser, `web/e2e/editing.spec.ts`, `slash.spec.ts`,
`latex.spec.ts`, `collapse.spec.ts`, `paste-links.spec.ts` and others.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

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

### Links while editing

- Editing, a click on a link edits it (like any text); Ctrl/⌘ + click, Ctrl/⌘ + Enter or the
  card's "Open" follow it. Reading, a click follows. Following a link on a plain click while
  editing (as Obsidian does) made links hard to edit; Google Docs' card is the model.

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
