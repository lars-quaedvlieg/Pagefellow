"""Links between pages, so a move can update them: links to a moved page (or into a moved folder)
lead to its new address, and a moved page's own relative links still lead where they did.

Each link keeps its style — relative stays relative, absolute stays absolute, `#section` and
`.md` stay — and a link that still leads to the right page is left exactly as written. Code
(fenced blocks, `inline code`) holds examples, not links, and is never changed.
"""

import posixpath
import re
from collections.abc import Callable
from urllib.parse import urljoin, urlsplit

_FENCE = re.compile(r"^[ \t>]*(`{3,}|~{3,})")
_CODE_SPAN = re.compile(r"(`+)(?:(?!\1).)+?\1")
# Where an inline link or image leads: `](target` — `<…>`, or no spaces with balanced ( ).
_INLINE_TARGET = re.compile(r"\]\([ \t]*(<[^>\n]*>|[^\s()<>]*(?:\([^\s()]*\)[^\s()<>]*)*)")
# A reference definition: `[label]: target`.
_REFERENCE_TARGET = re.compile(r"^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*(<[^>\n]*>|\S+)")

_HOST = "http://hub"  # any origin: only paths matter


def url_of(path: str) -> str:
    """A page's address (as the web app makes it): a folder's index page gets the folder's, with a slash."""
    if path == "index":
        return "/"
    url = f"/{path}"
    return url.removesuffix("index") if url.endswith("/index") else url


def resolve(href: str, page: str) -> str | None:
    """The page path `href` leads to from `page`; None for anything that isn't a hub page."""
    parts = urlsplit(href)
    if parts.scheme or parts.netloc or not parts.path:
        return None  # another site, mail, or `#section` on the same page
    path = urlsplit(urljoin(_HOST + url_of(page), parts.path)).path
    if path.startswith(("/api/", "/assets/")):
        return None
    return path.strip("/").removesuffix(".md") or "index"


def _href_to(target: str, page: str, like: str) -> str:
    """A link from `page` to `target`, written in the style of `like`."""
    parts = urlsplit(like)
    url = url_of(target)
    if parts.path.endswith("/") and not url.endswith("/"):
        url += "/"  # it pointed at a folder: keep its address's slash
    elif parts.path.endswith(".md") and not url.endswith("/"):
        url += ".md"
    if not parts.path.startswith("/"):
        relative = posixpath.relpath(url, posixpath.dirname(url_of(page)))
        url = relative + "/" if url.endswith("/") and relative != "." else relative
    return url + (f"?{parts.query}" if parts.query else "") + (f"#{parts.fragment}" if parts.fragment else "")


def retarget(markdown: str, before: str, after: str, moved: Callable[[str], str]) -> str:
    """`markdown` — the page that was at `before` and is now at `after` — with every link leading
    where its page went. `moved` gives a page path's new path (itself if it didn't move)."""

    def update(href: str) -> str:
        target = resolve(href, before)
        if target is None or _same_page(resolve(href, after), moved(target)):
            return href  # not a hub page, or still right as written
        return _href_to(moved(target), after, like=href)

    return _rewrite_targets(markdown, update)


def _same_page(a: str | None, b: str) -> bool:
    """A folder's path is its own page's (`notes/fourier` is `notes/fourier/index`): a link to a page
    that just got pages inside still leads to it."""
    return a is not None and a.removesuffix("/index") == b.removesuffix("/index")


def _rewrite_targets(markdown: str, update: Callable[[str], str]) -> str:
    """Applies `update` to every link target outside code."""
    out = []
    fence: str | None = None  # the fence of the code block we're in
    for line in markdown.splitlines(keepends=True):
        opening = _FENCE.match(line)
        if fence:
            if opening and opening.group(1)[0] == fence[0] and len(opening.group(1)) >= len(fence):
                fence = None
            out.append(line)
            continue
        if opening:
            fence = opening.group(1)
            out.append(line)
            continue
        out.append(_rewrite_line(line, update))
    return "".join(out)


def _rewrite_line(line: str, update: Callable[[str], str]) -> str:
    # Code spans are masked (same length, so positions hold) before looking for links.
    masked = _CODE_SPAN.sub(lambda m: " " * len(m.group()), line)
    spans = [m.span(1) for m in _INLINE_TARGET.finditer(masked)]
    if reference := _REFERENCE_TARGET.match(masked):
        spans.append(reference.span(1))
    for start, end in sorted(spans, reverse=True):  # from the end, so earlier positions hold
        target = line[start:end]
        bracketed = target.startswith("<")
        href = target[1:-1] if bracketed else target
        new = update(href)
        if new != href:
            line = line[:start] + (f"<{new}>" if bracketed else new) + line[end:]
    return line
