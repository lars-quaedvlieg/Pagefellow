# Using Pagefellow

What you can do in a page, and how. Setting Pagefellow up is in the [README](../README.md); how it works
inside, and why, in [ARCHITECTURE.md](ARCHITECTURE.md).

## In a page

- Click anywhere to edit: the page stays rendered, and the Markdown shows where the cursor is
  (`## ` on a heading's line, `**` around the bold word you're in, a formula's TeX, a block's
  source). Text in a table, code, a diagram or columns selects as anywhere (drag, double-click);
  a plain click there shows its Markdown. Edits save by themselves; an agent's edits to the same
  page merge in while you type.
  On a phone, pages are for reading until "Edit".
- Links: editing, a click edits the link; Ctrl/⌘ + click (or Ctrl + Enter) follows it. Moving a
  page updates the links to it.
- `Ctrl/⌘+B` and `Ctrl/⌘+I` make what's selected bold or italic (or the word at the cursor, or what you
  type next), and take it back. In comments too. Outside the text, `Ctrl+B` shows or hides the sidebar.
- `Ctrl+F` finds within the page (all of it, also what's not drawn yet).
- Type `/` in a page for what can go in it: an image, a table (pick its size on a grid), columns, math,
  code, headings, lists, a live block, a link to another page.
- Columns, as Pandoc and Quarto write them: `::: columns`, a `::: column` (or `::: {.column width="40%"}`)
  for each, `:::` to close; one under another on a phone.
- Images: paste or drop one into a page, or `/image` (phones too: the camera or the gallery). A size and
  a caption, Obsidian's way: `![A chart|50%](… "The caption")` — or the buttons under an image you're
  editing (25%, 50%, 75%, Full, caption). In a table's cell, write the size as `\|50%` (a bare `|` ends the
  cell); a click shows it full size. They're
  kept in `content/.files/` and shown with `![what it shows](/.files/…)`. Delete the line and the
  image goes too (it stays in the history; undo brings it back).
- Plotly figures, interactive (hover, zoom, maps, 3D): save one from Python with `fig.write_json("x.plotly.json")`
  and put it in like an image (paste, drop, `/image`, or an agent's `add_image`). It takes Pagefellow's look,
  light or dark; its toolbar has "View full size" and, editing, "Edit its Markdown". Connectors show them
  with a `Plotly` view.
- Version history: click "Saved" (top right), or the line above the title. Every version, who
  made it (agents marked AI) and what it changed; compare any two; restore one (that's a new
  change itself, so it can be undone too). Above the title: who changed the page last, and
  "AI-generated" / "AI-assisted" when agents wrote it. The history is the content folder's git:
  without a git repository there, pages have no versions.
- Comments: select text and choose "Comment" (or "On the page" in the comments panel, the speech
  bubble in the top bar). Comments are Markdown, shown as in pages. Pictures and any other file go with a comment
  or reply: the paperclip, a paste, or a drop on the box; an agent asked there opens them. They show small under
  its words; a click opens one, and the arrow keys or a swipe go through its pictures. Replies, resolve,
  delete; comments stay on their text as the page changes. They're stored beside the page in `content/.comments/`, never
  in its Markdown. Agents can suggest a change instead of making it: it shows in the page like a
  tracked change, to accept or reject.
- From another app on an Android phone, with Pagefellow installed (Chrome's menu, "Add to Home screen"): Share → Pagefellow
  puts a link, text, pictures or files (at most 25 MB each) on a page as a comment. Pick the page, write something above it
  if you like (`@agent` asks an agent about it), and Send. Closed instead, it waits on the phone. A sound becomes a
  page, where Pagefellow records.
- Pages hold pages: "+" beside Pages makes a page, "Add page inside" in a page's "…" menu puts one
  inside it, and the page shows as a folder. A page's address follows its title (old addresses
  still open it). Rename, move and delete
  in "…" too, or drag a page onto another (long-press on a phone). "Lock for agents" in a page's
  menu makes it read-only for agents (`locked: true` in its front matter; they can still comment).
- Front matter (`---` YAML at the top of a page) shows as a row of properties above the title.
- Share a page or space with people: "Share…" in its menu or at the top of a page (a page with
  pages inside, with them). This needs a sign-in (README, "Sign-in"). With Cloudflare Access as 
  Pagefellow's sign-in, they sign in with a code sent to their email, once a month (Pagefellow adds them to
  Access's guest group itself, and signs them out there when nothing is shared with them any more), and see only
  what's shared with them; what else they may do (edit the text, comment, live blocks, see comments, see who edited) is per share,
  all off by default. The people icon in the footer lists everything shared.
- Math: `$…$`, `$$…$$`, `\(…\)`, `\[…\]` and ```` ```math ```` blocks (KaTeX); `\gdef` defines a
  macro for the whole page. Typing `\` in math lists LaTeX commands, the page's macros first, each
  drawn beside its name; a command's arguments are fields, Tab to the next. Raw HTML is shown as
  text, never run.
- Code fences are highlighted; ```` ```mermaid ```` draws a diagram.
- A fence named after a connector shows its live data, kept up to date by Pagefellow (the `/` menu
  lists them under live blocks). Charts update as data comes in: `machine-chart` for the machine Pagefellow
  runs on, `metrics` for any file of numbers that grows (a training run's log). Agents write new ones for any data:
  a Python file in `content/.connectors/`, run in a process of its own with the packages it needs,
  picked up as it changes.
- `Ctrl+P` jumps to a page, `Ctrl+Shift+F` searches all pages; `/page#L12` opens a page at line 12.
- On a wide screen, a long page has an outline beside it ("On this page"): its headings, the one you're reading marked.
- The sidebar: **Starred** and **Recent** pages (kept by Pagefellow, the same on every device), a **space
  switcher** (any page with pages inside can be a space: "…" → "Make it a space"), and the page tree;
  drag onto an item's edge to reorder; type in it to filter; right-click for its menu.
- Settings (the gear at the bottom of the sidebar, or `Ctrl+,`): light, dark or the device's theme, and
  bionic reading (the start of each word in bold). Each device keeps its own. Where the hub sends them,
  notifications on this device: when an agent answers, a guest writes or an ask fails, while the app isn't open
  there; a tap opens the thread ("Send a test" checks it works).
