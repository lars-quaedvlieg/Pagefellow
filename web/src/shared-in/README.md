# Shared in — `web/src/shared-in/`

Anything shared to Pagefellow from another app, through a phone's Share menu: a link, text, pictures, any file. The
person picks a page, and it goes there as a comment, under a question to an agent if they write one. All of it is in
the app; what's sent is an ordinary comment and ordinary files.

| Module                         | Job                                                                                                                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `../offline/share-target.js`   | In the service worker: takes the form the phone sends (`share_target` in `vite.config.ts`) and keeps it on the device. A sound goes to [recordings](../../../src/pagefellow/recordings/README.md). |
| `store.ts`                     | What waits on the device, the latest first; letting it go.                                                                                                                                         |
| `markdown.ts`                  | What the comment says of it: a link by its name, words as a quote.                                                                                                                                 |
| `SharedIn.tsx`, `PickPage.tsx` | The dialog: what came in, which page (recent ones first), the comment box; sent, discarded, or closed for later.                                                                                   |

Tests: `markdown.test.ts`; in a browser, `web/e2e/shared-in.spec.ts`.

## Decisions

### Shared from another app: a page, a question, send (2026-12-24)

- **Why:** what the person wants to ask about is often in another app: a shop's page, a post, a screenshot. Getting it
  here meant copying a link, opening Pagefellow, finding the page and its comments, and pasting.
- **It becomes a comment, never text in the page:** that's where agents are asked, and what's shared is about a page
  more often than part of it.
- **The page is picked each time**, with the recent ones on top: a page chosen for them would now and then be the
  wrong one, with an agent already at work there. **Alternative:** one page or inbox for everything shared: a tap less,
  and a pile to sort later.
- **Nothing is sent before the person taps Send.** Another site can post to `/.share` too, and nothing tells the
  service worker that apart.
- **What was shared never asks an agent.** All of it is a quote, links too, and an `@` in it is written `\@`, which
  asks no one (`runs.mentions_agent`, `asksAgent`); agents are told that a quote is material, not an ask
  (`agents/instructions.md`). An agent has full access to the machine, and a post can say anything.
- **It waits on the device** until it's sent or discarded: signing in again reloads the app, and files need a
  connection (a comment without them is kept and sent later, like any). Closed, it comes up again the next time the app
  opens.
- **Any app, on Android, with Pagefellow installed** (Chrome's Web Share Target). A link comes in the text or the title there,
  never in a place of its own. **Types:** pictures, video, text and `application/*` (documents, archives, …), by
  wildcard. `*/*` is left out: Chromium reads it in a manifest, but whether Android's menu then offers the app isn't documented,
  and one type it won't take could cost the app its place in the menu for everything.
- **At most 25 MB a file**, as everywhere; the app says so on the file, before it's sent. A sound is a recording, up to
  1 GB; the words that come with one are dropped.
