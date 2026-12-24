# Comments — `src/pagefellow/comments/`

Comment threads on a passage or a whole page, by the person, guests and agents, with replies that can branch;
suggestions, an agent's proposed change; and the inbox, every thread on every page in one place. The app's half
is `web/src/comments/` (the panel beside the page) and `web/src/inbox/`; in the editor,
`web/src/editor/comments.ts` and `anchors.ts`.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | `CommentStore`: threads (on a passage or a page) with replies, by a person or an agent; `.comments/<page>.json` beside the page. A page observer: comments follow saves, moves and deletes. Tells its listeners of each new comment. |
| `anchors.py` | Where a comment sits (its text, context, a position hint): found again, and kept on its text through an edit. |
| `routes.py`, `schemas.py` | `/api/comments…` (the page is a query parameter), `/api/inbox…`, and what they say. `ThreadLinks`: which answers threads go on from, worked out once for many threads. |
| `tools.py` | The agents' MCP tools for it: `list_comments`, `add_comment`, `suggest_edit`, `reply_to_comment`, `resolve_comment`. Added to the server by `mcp_server.build`. |

## In the app

| Path | Job |
|---|---|
| `web/src/comments/` | The panel beside the page (`CommentsPanel`, `ThreadCard`, `CommentBox`, with what's attached in `Attachments` while it's written, `AttachmentStrip` once it's sent, and `attachments.ts`; replying: `ReplyBox`; a thread as a tree: `branches.ts`, `BranchParts`); `use-comments.ts` loads and changes a page's threads, and keeps them as Pagefellow has them while they show. |
| `web/src/inbox/` | The inbox at `/.inbox` (`/.inbox/<thread>/<page>` with one open): `inbox.ts` (which group a thread is in, and why; its addresses), `store.ts` (loaded once for the inbox, the sidebar's count and the pages that mark threads read; follows Pagefellow), `InboxView` (list and thread side by side; on a phone, one at a time), `InboxList` (the groups; rows that swipe), `use-at-end.ts` (an open thread shows its end and follows), `NeedsYouDot` (the sidebar's entry, and a dot on its button). |

## Tests

`tests/test_comments.py`, `test_anchors.py`, `test_inbox.py`; in a browser, `web/e2e/comments.spec.ts`,
`branches.spec.ts`, `continue.spec.ts`, `suggestions.spec.ts`, `inbox.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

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
  once. Folds are per device (`web/src/comments/folded.ts`, the browser's storage) and keep when
  the thread's latest comment was: anything newer unfolds it, so a reply is never hidden in a folded
  thread (GitHub's collapsed resolved threads do hide them). The inbox shows threads whole.
- **Their text is Markdown**, drawn like a page (`RenderedMarkdown`: the page's own renderer, so
  math, code, tables, diagrams and links look as they do there), never with connectors: a guest's
  comment mustn't start one. **Alternative:** a Markdown library for React (react-markdown) —
  lighter, but a second renderer that would disagree with pages (math syntaxes, macros, diagrams).
- **Pictures and files go with a comment** (2026-12-21, the person's ask: to show an agent a screenshot), by
  the paperclip, a paste or a drop on the box. They're ordinary embeds after its words,
  `![hers front](/.files/hers-front-0a1b2c3d.png)`, one on each line: kept in the
  history and swept up like a page's ([files](../files/README.md)). While it's written they're small under the
  box, never Markdown in it. They're uploaded when it's sent, so one that's removed never leaves the device; if
  one fails, nothing is sent and everything stays in the box; Cancel stops the upload and the comment. Text
  pasted from a spreadsheet or a word processor stays text, though it brings a picture of itself. An agent is told
  where the files are and opens them itself (`agents/instructions.md`). Guests can't add any: they may not add
  files anywhere, and a file that only a comment links to isn't sent to them. **Alternative:** a list of
  attachments on the comment — a second way to say what an embed says, which every reader of the comments
  (the inbox, agents, notifications) would have to learn.
- **What's attached shows small, under the words** (2026-12-24; drawn as in a page, each picture took the
  whole width: two photos made a comment 1,000 px tall). `splitAttachments` takes the embeds a comment ends
  with off its words, and `AttachmentStrip` draws them: pictures side by side, equally tall, none cut off, up to
  three in a row (`picture-rows.ts`), one alone at most 320 px long; any other file as a card with its type and
  size. A click opens a picture full size, with the comment's others to go through, or the file. Below a long
  comment that's cut, they still show. Only the drawing: what a comment says is unchanged, so older ones show so
  too. An agent's answer shows as a page does, its pictures as wide as the text and at most 36rem tall: there
  they're part of what it says. So is a person's between their words, or with a size or a caption.
  **Alternatives:** drawing it so in the page's renderer (it lays out lines, and these want a row); a
  carousel library (embla, through shadcn) for the full-size view, which needs only "next" and "previous".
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
