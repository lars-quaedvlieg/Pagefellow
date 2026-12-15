# Security

What Pagefellow protects and how, what it deliberately doesn't, what you must get right when you run it,
and how to tell us about a hole. How it's built: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

```
your browser, a guest's ─→ the sign-in (Cloudflare Access) ─→ tunnel ─→ 127.0.0.1:PAGEFELLOW_PUBLIC_PORT
                                                                          asks who every request is from:
                                                                          you → the whole hub
                                                                          a guest → only what's shared with them
                                                                          nobody → refused
agents, tools, any program on this machine ───────────────────────────→ 127.0.0.1:PAGEFELLOW_PORT
                                                                          no sign-in: whoever reaches it is you
```

## What it protects, and how

**The machine.** Pagefellow listens on `127.0.0.1` only, never on the network. Its own port (`PAGEFELLOW_PORT`) has
no sign-in: everything that reaches it is you. That's how agents and tools on the machine use it. So it
answers only to this machine's names, `localhost`, `127.0.0.1` and `[::1]` (and those `PAGEFELLOW_HOSTS` adds,
below), HTTP and WebSockets alike. A web page in a browser on the machine could otherwise reach it: its
site's DNS answers `127.0.0.1` a moment after the page loaded (DNS rebinding), and the browser, taking 
Pagefellow for that site, lets the page read and send anything. But its requests still name that site in `Host`,
which no page can change, and are refused (421, with what to set to reach Pagefellow by another name). Its
MCP server (`/api/mcp`) refuses any name but `localhost` and `127.0.0.1` even then.

**The sign-in's port.** With a sign-in (`PAGEFELLOW_SIGNIN`), traffic from outside comes in on a second port
(`PAGEFELLOW_PUBLIC_PORT`). Every request and WebSocket there is asked who it's from before anything else is
answered, files and the app included. Your email (`PAGEFELLOW_OWNER`) gets the whole hub, any other email the
guest routes, and a request without one is refused (401), never taken for you. A hub whose sign-in is
set up only halfway doesn't start. Emails are compared exactly, except for the case of A to Z: Unicode's
case rules would make other addresses equal to yours (`straße` and `strasse`).

With Cloudflare Access, Pagefellow checks each token itself rather than trusting that it's there: signed
with your team's keys (RS256 only), meant for your Access app (its AUD tag), issued by your team, not
expired. It reads the `Cf-Access-Jwt-Assertion` header Cloudflare sets, never the cookie. It fetches the
team's keys again when a token names a key it doesn't know, so keys can rotate. Without keys it could
fetch, nobody gets in.

The sign-in's port answers to any name, since the proxy's `Host` is the public one. A page that renames
itself to `127.0.0.1` reaches this port too, but the browser sends it none of Pagefellow's cookies, so the only
token it can send is its author's own: it gets no more than they have anyway. A sign-in that believes a
plain header is another matter (below).

**Guests.** A guest reaches an app of its own (`src/pagefellow/sharing/guests.py`) with a short list of routes, each
checking their shares. Everything else is not there for them: settings, sharing, the MCP server, the
history of pages they can't see, other pages' comments, recordings, agents' runs and logs. A page they
can't see answers exactly as a page that doesn't exist. A file (`/.files/…`) is served to them only if a
page they can see shows it. Links (symlinks) in the content folder aren't followed for them. They comment,
edit the text, add pages and ask `@agent` only where a share allows it, and never add, change or remove a
live block (a block in a shared page runs for them), never add files, never move or delete pages. Shares
are kept in Pagefellow's state database, not in the pages, so nobody who can edit pages (an agent, a guest)
can share anything.

**Other sites open in your browser.** The sign-in's cookie goes along with requests other sites' pages
make to Pagefellow (Cloudflare's `SameSite=None`, which explainers need). So Pagefellow refuses, on both ports,
anything from another site that could change something (every method but GET, HEAD and OPTIONS) and any
WebSocket from one: browsers say where a request comes from (`Sec-Fetch-Site`, else `Origin`). Programs
send neither, and get in. No other site may show Pagefellow in a frame (`X-Frame-Options`), where your click
could land on its buttons.

**What's in pages.** Pagefellow never turns Markdown into HTML: the editor in your browser draws it, and
runs no HTML written in a page. A file is served as what its bytes are, never what its name says,
with `nosniff`. HTML (an explainer) and SVG are served sandboxed (`Content-Security-Policy: sandbox`): an
explainer runs its scripts in an origin of its own, in a frame, with no network at all, so it can't read
your pages or act as you; an SVG runs nothing. Text is shown as text, and anything Pagefellow doesn't
recognise is only offered to download. Files may be kept by your browser, never by a cache in between.

**Pagefellow fetching from the web.** Link titles and sources' details come from the public internet only,
on ports 80 and 443: never this machine, its network or another private address, checked again at every
redirect, and only so much, for so long. Each request goes to the very address that was checked, never to
the name looked up a second time, which could answer this machine's address then (DNS rebinding); the
name goes along in `Host` and TLS, so the site's certificate must still be the name's.

## What it deliberately doesn't protect

- **`@agent` runs as you.** An ask runs the agent program (Claude Code, unless `PAGEFELLOW_AGENT_PROGRAM` names
  another) on this machine with everything you have there (the shell, your files, your other tools), with
  no permission checks. A guest a share lets ask `@agent` gets
  all of that too, through the agent: share it only with people you'd give your account. An agent also
  reads what's in the page and the thread, so text a guest or a web page put there can steer it.
- **Connectors written in Pagefellow run Python as you.** Agents write them (`write_connector`).
- **Everything on this machine is you.** Any program and any user account on it that can reach
  `127.0.0.1:PAGEFELLOW_PORT` reads and changes everything, and can start agents.
- **What guests see of each other.** A guest who may see comments, or who edited, sees the email
  addresses of the other people who wrote them. "Who edited" includes every earlier version of a page,
  from before you shared it too.
- **What a guest who may edit can put in a page.** Links and pictures from other sites: your browser
  loads such a picture when you open the page, which tells that site you did.
- **Connectors' names.** Guests see the list of Pagefellow's connectors and what each says it does, so their
  app can show a block they may not run as one.

## What you must get right

- **Never point anything public at `PAGEFELLOW_PORT`**: no tunnel, proxy, port forward or `0.0.0.0` in front of
  it. Whatever reaches it is you. The one exception is a tunnel or proxy with a sign-in of its own that
  lets only you through, keeping its public name in `Host`: name it in `PAGEFELLOW_HOSTS`, the one case that
  needs that setting. Such a hub has that sign-in as its only guard: whoever it lets through is you, with
  no guests and no checks of Pagefellow's own. With `PAGEFELLOW_RELOAD=1` (for working on Pagefellow) it serves its own
  port only, never the sign-in's, so such a hub behind a tunnel is always this case.
- **Put `PAGEFELLOW_PUBLIC_PORT` only behind the sign-in**: the tunnel or proxy whose every address the sign-in
  guards. A sign-in that believes a header (a proxy's `X-Forwarded-Email`) is safe only where nothing but
  that proxy reaches the port. A browser on the same machine reaches it too: a page that renames itself to
  `127.0.0.1` (DNS rebinding) can send that header as well, and be you. Run such a hub only where nobody
  browses the web, or have the proxy prove itself to Pagefellow (a signed token, as Cloudflare's).
- **Let the sign-in vouch only for emails it has checked.** Whoever it says is `PAGEFELLOW_OWNER` gets the whole
  hub. With Cloudflare Access: a one-time code sent to the address, or an identity provider that verifies
  emails; your own policy only for your email; the guests' policy only for the group Pagefellow keeps.
- Keep the content folder and `~/.config/pagefellow` readable only by you: the pages, the shares and the
  sign-in's settings are there. A content folder Pagefellow makes on its first run is (mode 700); one you made
  yourself may not be: `chmod 700` it. Keep tokens
  (`PAGEFELLOW_CLOUDFLARE_TOKEN`) in a file only you can read.
- Links (symlinks) in the content folder lead wherever they point for you and your agents. Guests never
  follow them.

## Reporting a vulnerability

Please report it privately through GitHub: on the repository, **Security**, then **Report a
vulnerability**. Don't open a public issue for it. Say what an attacker can do, who that attacker is (a
guest, another site, someone on the machine), and how to reproduce it; we'll answer there. Fixes go into
the newest version only.
