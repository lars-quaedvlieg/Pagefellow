# Sign-in — `src/pagefellow/signin/` (can be swapped)

Who a request is from. The rest of Pagefellow asks `SignIn` (`__init__.py`) and nothing else, and knows no
sign-in by name; a hub without one must keep working.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | The seam: `SignIn`, what Pagefellow asks of its sign-in (`who`, `let_in`, `waiting`, `name`). As it is, a hub without one. |
| `config.py` | Which one a hub has (`PAGEFELLOW_SIGNIN`, by its name among the installed ones: entry points `pagefellow.signin`), and the person's email (`PAGEFELLOW_OWNER`). |
| `cloudflare.py` | Cloudflare Access: its tokens checked against the team's keys; its guest group kept to the people Pagefellow lets in, and whoever leaves it signed out there. |

## Tests

`tests/test_signin.py`, `test_security.py`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

### Sign-in: one small interface, Cloudflare Access behind it (2026-12-10)
- **Why** (the person's ask: Pagefellow is to be open-sourced, and "we want to make it very very easy for
  people to change that"): sign-in was Cloudflare or nothing, in two modules (`identity.py`, `sharing/guest_list.py`)
  that five others reached into. Someone with Tailscale, or a proxy that signs people in, had to rewrite them.
- **What Pagefellow asks of a sign-in** is all of `pagefellow.signin.SignIn`: `who(visitor)`, the email a request
  (or WebSocket) comes from, or None; `let_in(guests)`, the people the shares name now, who are the only
  ones to let in as guests, and `waiting(guests)`, those it can't let in yet; `name`, for what the app says
  (`Me.signin`). Only `who` and `name` are needed: one that lets people in by rules of its own leaves the
  rest. As it is, `SignIn` is a hub without one, like `Agents`.
- **What stays Pagefellow's, the same for every sign-in:** which email is the person (`PAGEFELLOW_OWNER`; compared
  as shares keep emails, whatever case the sign-in gives), the two ports and the routing between Pagefellow
  and the guest routes (`front_door.py`), what a guest may see (`sharing/`), and when the
  sign-in is told of the shares' people (`sharing/guest_list.py`: after a change and every minute, so a sign-in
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
  100 MB a request), and the cookie's `SameSite` that explainers' frames need ("Explainers" in `../files/README.md`). A sign-in with
  addresses of its own on Pagefellow's would need the first; that's for when there is one.
- **Alternatives:** a log-in page in Pagefellow itself (passwords or emailed codes, sessions, sending email:
  much more to get wrong than checking what a proxy already vouches for; it can come later as one more
  `SignIn`); one generic "signed token" checker with settings for the header, keys and issuer (Cloudflare's
  guest group and signing out don't fit in settings); choosing by which settings are there (as before:
  nothing says which sign-in is meant, and a second one's settings could turn on the first).
