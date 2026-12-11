"""Titles of web pages, for links pasted into a page: Ctrl+V on a URL puts in `[Its title](url)`
(the editor's `paste-links.ts`), and this finds the title.

Pagefellow loads the page itself, carefully (`pagefellow.web_fetch`: only the public internet, never this
machine or its network): only HTML, only the start of it, and not for more than a few seconds. What it
finds (also "this page has no title") is remembered for a while; failures aren't, so they're tried again.
"""

import asyncio
import time
from collections import OrderedDict
from html.parser import HTMLParser

import httpx2

from pagefellow.web_fetch import Resolve, WebFetch, public, resolve, user_agent

__all__ = ["LinkTitles", "public", "title_in"]

MAX_BYTES = 2 * 1024 * 1024  # the title is in the <head>, which some fill with scripts (YouTube: ~800 KB)
TIMEOUT = 5.0  # seconds, for the whole lookup
LONGEST = 120  # characters; longer titles are cut, with "…"
REMEMBERED = 512  # titles
REMEMBERED_FOR = 6 * 3600.0  # seconds

# Named: Wikipedia, for one, refuses robots that look like browsers or say nothing (with a contact: `user_agent`).
USER_AGENT = "pagefellow-link-titles/1.0"

# What some sites show a robot instead of the page: no title is better than these.
NOT_TITLES = {
    "just a moment...",
    "attention required! | cloudflare",
    "access denied",
    "sign in ・ cloudflare access",
    "403 forbidden",
    "404 not found",
}


class LinkTitles:
    def __init__(self, transport: httpx2.AsyncBaseTransport | None = None, resolve: Resolve = resolve):
        self._web = WebFetch(user_agent(USER_AGENT), transport, resolve)
        self._known: OrderedDict[str, tuple[float, str | None]] = OrderedDict()

    async def title(self, url: str) -> str | None:
        """The title of the page at `url`, or None: it has none, isn't HTML, or can't (or mayn't) be reached."""
        known = self._known.get(url)
        if known and time.monotonic() - known[0] < REMEMBERED_FOR:
            return known[1]
        try:
            async with asyncio.timeout(TIMEOUT):
                fetched = await self._web.get(url, accept="text/html", max_bytes=MAX_BYTES, until=b"</head>")
        except (httpx2.HTTPError, OSError, TimeoutError, ValueError, UnicodeError):
            return None
        # Parsed in a thread: a big page's head (2 MB of tags) takes the parser half a second on a small machine.
        found = await asyncio.to_thread(title_in, fetched.text) if fetched and "html" in fetched.content_type else None
        self._known[url] = (time.monotonic(), found)
        self._known.move_to_end(url)
        while len(self._known) > REMEMBERED:
            self._known.popitem(last=False)
        return found


class _Titles(HTMLParser):
    """The titles a page gives itself: for sharing (Open Graph, Twitter) and its <title>."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.meta: dict[str, str] = {}
        self.titles: list[str] = []
        self._title: list[str] | None = None  # inside <title>

    def handle_starttag(self, tag, attrs):
        given = dict(attrs)
        if tag == "meta":
            key = (given.get("property") or given.get("name") or "").lower()
            if key in ("og:title", "twitter:title") and given.get("content"):
                self.meta.setdefault(key, given["content"])
        elif tag == "title":
            self._title = []

    def handle_endtag(self, tag):
        if tag == "title" and self._title is not None:
            self.titles.append("".join(self._title))
            self._title = None

    def handle_data(self, data):
        if self._title is not None:
            self._title.append(data)


def title_in(html: str) -> str | None:
    """The best title in a page's HTML: what it says to show when shared, else its <title>."""
    parser = _Titles()
    parser.feed(html)
    for found in (parser.meta.get("og:title"), parser.meta.get("twitter:title"), *parser.titles):
        title = " ".join((found or "").split())
        if title and title.lower() not in NOT_TITLES:
            return title if len(title) <= LONGEST else title[: LONGEST - 1].rstrip() + "…"
    return None
