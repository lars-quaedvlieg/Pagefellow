# Sharing — `src/pagefellow/sharing/`

A folder or a page shared with guests, and what they may do there. **The security boundary:** guests reach only
the routes in `guests.py`, each checking their shares; a route for the person goes in a feature's `routes.py` or
`api.py`, which guests never get. The app's half is `web/src/sharing/`.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | Shares (a folder or page, its people, its settings) in the state database; what a guest may see and do on a page; the guest's tree; a page's blocks, as the editor reads them. |
| `guests.py` | The guest app: a short list of routes, each checking the guest's shares. |
| `guest_list.py` | Who may sign in as a guest: the sign-in, told of the people the shares name (never the person), right after a share changes and every minute. |
| `routes.py`, `schemas.py` | `/api/shares…`: the person's list of shares, sharing and unsharing, and the live blocks guests would see. |

## In the app

| Path | Job |
|---|---|
| `web/src/sharing/` | `ShareDialog` (share a folder or page: its people, what they may do), `SharesDialog` (everything shared), `shared-context.ts`. |

## Tests

`tests/test_sharing.py` (above all, that guests can't reach what they shouldn't), `test_guest_list.py`,
`test_security.py`; in a browser, `web/e2e/sharing.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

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
  sign-in here, one of what could be several: "Sign-in" in `../signin/README.md`.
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
  the most generous setting counts; shares follow moves. A page's share goes when the page is deleted; a
  folder's stays while its folder is in the trash, and is live again if it's restored. Meanwhile, or when its
  pages went some other way, the list of shares says "Gone" (`Shared.gone`), with Stop sharing (2026-12-16:
  a share of a folder the person had emptied stayed for days, with nothing to say so).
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
