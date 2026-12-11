"""Sources: the papers, books and web pages Pagefellow's pages cite.

One library for the whole hub, `.sources/library.json` in the content folder — in its history like
the pages, hidden from the page tree — as CSL-JSON, the format Pandoc, Zotero and citeproc read
(`pandoc --citeproc --bibliography .sources/library.json` works on any page). Each source has a key
(its CSL `id`, like `sokota2026`), made once when it's added and never changed, and pages cite it
with Pandoc's syntax: `[@sokota2026]`, `[@a; @b]`, `[see @a, p. 3]`, `[-@a]` (the year only), or `@a`
in a sentence (`pagefellow.citations` reads them; the index knows which pages cite which key). The browser
draws citations and the references under a page (`web/src/sources/`); here: the library, and
finding a source's details online from a DOI, an arXiv link or a web page (`SourceLookup`).
"""

import asyncio
import json
import re
import threading
import unicodedata
from dataclasses import dataclass
from html import unescape
from html.parser import HTMLParser
from typing import Any

import httpx2

from pagefellow.citations import KEY
from pagefellow.history import Author
from pagefellow.pages import PageStore, write_whole
from pagefellow.web_fetch import WebFetch, user_agent

FOLDER = ".sources"
FILE = "library.json"

# The CSL fields a source keeps (others, from a DOI's record, are left out); all optional but the title.
TEXT_FIELDS = ("title", "container-title", "publisher", "volume", "issue", "page", "DOI", "URL", "abstract", "note")
TYPES = (
    "article-journal",  # a journal article
    "paper-conference",  # a conference paper
    "article",  # a preprint (arXiv) or another article
    "book",
    "chapter",
    "report",
    "thesis",
    "webpage",
    "post-weblog",
    "software",
    "dataset",
    "motion_picture",  # a video or a talk
)

# Other names records give types (Crossref's own, BibTeX's): the CSL type they are.
_OTHER_TYPES = {
    "journal-article": "article-journal",
    "proceedings-article": "paper-conference",
    "inproceedings": "paper-conference",
    "book-chapter": "chapter",
    "posted-content": "article",
    "preprint": "article",
    "dissertation": "thesis",
    "web": "webpage",
}

# ---- Sources -------------------------------------------------------------------------------


class SourceNotFound(LookupError):
    def __init__(self, key: str):
        super().__init__(f"No source '{key}' in the sources")


class AlreadyThere(ValueError):
    def __init__(self, key: str):
        self.key = key
        super().__init__(f"It's in the sources already: cite it as [@{key}]")


class InvalidSource(ValueError):
    pass


class LookupFailed(ValueError):
    pass


def _text(value: Any) -> str | None:
    if isinstance(value, list):  # some records give a list of titles
        value = next((v for v in value if isinstance(v, str) and v.strip()), None)
    if not isinstance(value, str | int | float) or isinstance(value, bool):
        return None
    text = " ".join(unescape(str(value)).split())  # Crossref writes `&amp;` in some names
    return text or None


def _names(value: Any) -> list[dict[str, str]]:
    names = []
    for name in value if isinstance(value, list) else []:
        if not isinstance(name, dict):
            continue
        kept = {part: text for part in ("family", "given", "literal") if (text := _text(name.get(part)))}
        if "family" in kept or "literal" in kept:
            names.append(kept)
    return names


def _issued(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    parts = value.get("date-parts")
    if isinstance(parts, list) and parts and isinstance(parts[0], list):
        numbers = [int(n) for n in parts[0][:3] if isinstance(n, int | str) and str(n).isdigit()]
        if numbers:
            return {"date-parts": [numbers]}
    literal = _text(value.get("literal"))
    return {"literal": literal} if literal else None


_JATS = re.compile(r"<[^>]+>")


def clean(entry: dict[str, Any]) -> dict[str, Any]:
    """A source as the library keeps it: the CSL fields it knows, tidied; raises InvalidSource without a title."""
    kept: dict[str, Any] = {}
    if key := _text(entry.get("id")):
        kept["id"] = key
    kind = entry.get("type")
    kept["type"] = kind if kind in TYPES else _OTHER_TYPES.get(kind, "article") if isinstance(kind, str) else "article"
    for field in TEXT_FIELDS:
        if text := _text(entry.get(field)):
            kept[field] = text
    if "abstract" in kept:  # a DOI's record writes it in JATS XML
        kept["abstract"] = " ".join(unescape(_JATS.sub(" ", kept["abstract"])).split()).removeprefix("Abstract ")
    if authors := _names(entry.get("author")):
        kept["author"] = authors
    if issued := _issued(entry.get("issued")):
        kept["issued"] = issued
    if "DOI" in kept:
        kept["DOI"] = kept["DOI"].removeprefix("https://doi.org/").removeprefix("doi:")
    if "title" not in kept:
        raise InvalidSource("A source needs a title")
    return kept


def year_of(entry: dict[str, Any]) -> int | None:
    parts = entry.get("issued", {}).get("date-parts")
    return parts[0][0] if parts else None


_STOPWORDS = {"a", "an", "the", "on", "of", "for", "in", "to", "and", "with", "from", "towards", "toward", "via", "is", "are", "by", "at"}


def _ascii(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text) if c.isascii() and c.isalnum()).lower()


def key_for(entry: dict[str, Any], taken: set[str]) -> str:
    """A new source's key: its first author's family name and its year (`sokota2026`); taken, the
    first word of its title too (`sokota2026scalable`), then a number."""
    first = entry.get("author", [{}])[0] if entry.get("author") else {}
    name = _ascii(first.get("family") or (first.get("literal") or "").split(" ")[0])
    words = [_ascii(word) for word in re.split(r"[\s\-\u2013\u2014:/]+", entry.get("title", ""))]
    words = [word for word in words if word]
    word = next((w for w in words if w not in _STOPWORDS), words[0] if words else "source")
    base = f"{name or word}{year_of(entry) or ''}"
    for key in (base, f"{base}{word}" if name else base, *(f"{base}{word if name else ''}{n}" for n in range(2, 1000))):
        if key and key not in taken:
            return key
    raise InvalidSource("No free key for it")  # 1000 sources by the same author in the same year


def authors_short(entry: dict[str, Any]) -> str:
    """`Sokota`, `Sokota and Farina`, `Sokota et al.`, as author-year citations name them."""
    names = [n.get("family") or n.get("literal") or "" for n in entry.get("author", [])]
    if not names:
        return entry.get("container-title") or entry.get("publisher") or entry.get("title", "")
    return names[0] if len(names) == 1 else f"{names[0]} and {names[1]}" if len(names) == 2 else f"{names[0]} et al."


def summary(entry: dict[str, Any]) -> str:
    """One line about a source, for agents: `[@key] Sokota et al. (2026). Title. Venue. URL (its note)`."""
    year = year_of(entry) or "n.d."
    venue = entry.get("container-title") or entry.get("publisher")
    link = f"https://doi.org/{entry['DOI']}" if entry.get("DOI") else entry.get("URL")
    return " ".join(
        part
        for part in (
            f"[@{entry.get('id', '')}]",
            f"{authors_short(entry)} ({year}).",
            f"{entry['title'].rstrip('.')}.",
            f"{venue}." if venue else "",
            link,
            f"({entry['note'].rstrip('.')})" if entry.get("note") else "",
        )
        if part
    )


@dataclass(frozen=True)
class _Kept:
    seen: tuple[int, int] | None  # the file's mtime and size when read
    sources: list[dict[str, Any]]


class SourceStore:
    def __init__(self, pages: PageStore):
        self.pages = pages
        self.file = pages.root / FOLDER / FILE
        self._lock = threading.Lock()  # read-change-write mustn't interleave
        self._kept = _Kept(None, [])

    def all(self) -> list[dict[str, Any]]:
        """Every source, by key."""
        try:
            stat = self.file.stat()
        except FileNotFoundError:
            return []
        seen = (stat.st_mtime_ns, stat.st_size)
        if self._kept.seen != seen:
            try:
                data = json.loads(self.file.read_text(encoding="utf-8"))
            except (ValueError, OSError):
                data = []  # half written by hand: nothing, rather than an error on every page
            sources = []
            for entry in data if isinstance(data, list) else []:
                try:
                    if isinstance(entry, dict) and entry.get("id"):
                        sources.append(clean(entry))
                except InvalidSource:
                    continue
            self._kept = _Kept(seen, sorted(sources, key=lambda s: s["id"]))
        return list(self._kept.sources)

    def get(self, key: str) -> dict[str, Any]:
        for entry in self.all():
            if entry["id"] == key:
                return entry
        raise SourceNotFound(key)

    def same_as(self, entry: dict[str, Any]) -> str | None:
        """The key of a source already in the library that's the same one (by its DOI, or its URL)."""
        doi = (entry.get("DOI") or "").lower()
        url = (entry.get("URL") or "").rstrip("/")
        for kept in self.all():
            if (doi and (kept.get("DOI") or "").lower() == doi) or (url and (kept.get("URL") or "").rstrip("/") == url):
                return kept["id"]
        return None

    def add(self, entry: dict[str, Any], *, key: str | None = None, by: Author | None = None) -> dict[str, Any]:
        """A new source, with a key of its own — `key` if one's asked for (a page cites it already),
        else one made from its author and year; AlreadyThere if it's in the library already."""
        new = clean({**entry, "id": None})
        if key is not None and not re.fullmatch(KEY, key):
            raise InvalidSource(f"'{key}' can't be a key: letters, digits and _, with : . - / inside")
        with self._lock:
            if there := self.same_as(new):
                raise AlreadyThere(there)
            sources = self.all()
            taken = {s["id"] for s in sources}
            if key in taken:
                raise InvalidSource(f"Another source has the key '{key}'")
            new = {"id": key or key_for(new, taken), **new}
            self._write([*sources, new], f"Add source {new['id']}", by)
        return new

    def update(self, key: str, entry: dict[str, Any], *, by: Author | None = None) -> dict[str, Any]:
        """A source's details changed (its key stays: pages cite it by its key)."""
        changed = clean({**entry, "id": key})
        with self._lock:
            sources = self.all()
            if not any(s["id"] == key for s in sources):
                raise SourceNotFound(key)
            self._write([changed if s["id"] == key else s for s in sources], f"Change source {key}", by)
        return changed

    def delete(self, key: str, *, by: Author | None = None) -> None:
        """Takes a source out of the library (pages citing it then cite a source that isn't there)."""
        with self._lock:
            sources = self.all()
            if not any(s["id"] == key for s in sources):
                raise SourceNotFound(key)
            self._write([s for s in sources if s["id"] != key], f"Remove source {key}", by)

    def _write(self, sources: list[dict[str, Any]], change: str, by: Author | None) -> None:
        history = self.pages.history
        if history:
            history.begin(by)
        self.file.parent.mkdir(parents=True, exist_ok=True)
        # One source a line: diffs in the history show which changed.
        lines = ",\n".join(json.dumps(s, ensure_ascii=False) for s in sorted(sources, key=lambda s: s["id"]))
        write_whole(self.file, f"[\n{lines}\n]\n" if sources else "[]\n")
        if history:
            history.record(change, self.file, by=by)


# ---- Finding a source's details online -----------------------------------------------------

_DOI = re.compile(r"\b(10\.\d{4,9}/[^\s\"<>]+)", re.IGNORECASE)
_ARXIV_URL = re.compile(r"arxiv\.org/(?:abs|pdf|html)/(\d{4}\.\d{4,5}|[a-z\-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d+)?", re.IGNORECASE)
_ARXIV_ID = re.compile(r"^(?:arxiv:\s*)?(\d{4}\.\d{4,5})(?:v\d+)?$", re.IGNORECASE)
CSL_JSON = "application/vnd.citationstyles.csl+json"
USER_AGENT = "pagefellow-sources/1.0"  # with a contact: `user_agent`
MAX_JSON = 2 * 1024 * 1024
MAX_HTML = 2 * 1024 * 1024
# What some sites show a robot instead of the page (OpenReview, Cloudflare's checks): not a source.
_ROBOT_CHECKS = (
    "verifying your browser",
    "checking your browser",
    "just a moment",
    "attention required",
    "access denied",
    "are you a robot",
)
_PARTICLES = {"van", "von", "de", "der", "den", "da", "di", "du", "la", "le", "del", "della", "dos", "das", "ten", "ter"}


def arxiv_id(identifier: str) -> str | None:
    found = _ARXIV_URL.search(identifier) or _ARXIV_ID.match(identifier.strip())
    return found.group(1) if found else None


def doi_in(identifier: str) -> str | None:
    if arxiv := arxiv_id(identifier):
        return f"10.48550/arXiv.{arxiv}" if "/" not in arxiv else None
    found = _DOI.search(identifier)
    return found.group(1).rstrip(".,;)]") if found else None


def name_of(written: str) -> dict[str, str]:
    """A name as pages write it — `Samuel Sokota`, `Sokota, Samuel`, `Bart de Vylder` — as CSL's parts."""
    written = " ".join(written.split())
    if "," in written:
        family, given = (part.strip() for part in written.split(",", 1))
        return {"family": family, "given": given} if given else {"family": family}
    words = written.split(" ")
    if len(words) == 1:
        return {"family": words[0]}
    at = len(words) - 1
    while at > 1 and words[at - 1].lower() in _PARTICLES:
        at -= 1
    return {"family": " ".join(words[at:]), "given": " ".join(words[:at])}


def names_in(written: str) -> list[str]:
    """The names in one author tag: a list ("Stephan Zheng, Sunil Srinivasa and Tian Lan") when every
    part is a whole name; else one name, which may be "Sokota, Samuel" (a comma after a surname)."""
    parts = [part.strip() for part in re.split(r",|\band\b|&", written) if part.strip()]
    if len(parts) > 1 and all(len(part.split()) >= 2 for part in parts):
        return parts
    return [written.strip()] if written.strip() else []


def _without_site(title: str | None, site: str | None) -> str | None:
    """A page's title without the site's name tacked on ("… - Silicon Canals", "… | Nature")."""
    if not title or not site:
        return title
    for separator in (" - ", " | ", " \u2013 ", " \u2014 ", " · "):
        if title.endswith(separator + site) and len(title) > len(separator + site):
            return title[: -len(separator + site)]
    return title


def date_parts(written: str) -> dict[str, Any] | None:
    numbers = [int(n) for n in re.findall(r"\d+", written)[:3]]
    if numbers and 1000 <= numbers[0] <= 2999:
        return {"date-parts": [[numbers[0], *[n for n in numbers[1:] if n <= 31]]]}
    return None


class _Meta(HTMLParser):
    """A page's `<meta>` tags (Highwire Press `citation_*`, Dublin Core, Open Graph), each name's values in order."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.meta: dict[str, list[str]] = {}
        self.titles: list[str] = []
        self._title: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        given = dict(attrs)
        if tag == "meta" and (name := (given.get("name") or given.get("property") or "").lower()) and given.get("content"):
            self.meta.setdefault(name, []).append(given["content"])
        elif tag == "title":
            self._title = []

    def handle_endtag(self, tag):
        if tag == "title" and self._title is not None:
            self.titles.append("".join(self._title))
            self._title = None

    def handle_data(self, data):
        if self._title is not None:
            self._title.append(data)


def from_meta(html: str, url: str) -> dict[str, Any]:
    """A source from a web page's tags: the ones journals and conferences give their papers
    (`citation_title`, `citation_author`, …), else what any page says about itself."""
    parser = _Meta()
    parser.feed(html)
    meta = parser.meta
    first = lambda *names: next((meta[n][0] for n in names if meta.get(n)), None)
    authors = [name for tag in meta.get("citation_author") or meta.get("dc.creator") or meta.get("author") or [] for name in names_in(tag)]
    venue = first("citation_conference_title", "citation_journal_title", "citation_inbook_title")
    date = first("citation_publication_date", "citation_date", "citation_online_date", "dc.date", "article:published_time")
    kinds = (
        ("citation_conference_title", "paper-conference"),
        ("citation_journal_title", "article-journal"),
        ("citation_title", "article"),
    )
    entry: dict[str, Any] = {
        "type": next((kind for name, kind in kinds if meta.get(name)), "webpage"),
        "title": first("citation_title", "dc.title")
        or _without_site(first("og:title", "twitter:title") or (parser.titles[0] if parser.titles else None), first("og:site_name")),
        "author": [name_of(author) for author in authors],
        "container-title": venue or first("og:site_name"),
        "publisher": first("citation_publisher", "dc.publisher"),
        "volume": first("citation_volume"),
        "issue": first("citation_issue"),
        "DOI": first("citation_doi", "dc.identifier"),
        "URL": url,
        "abstract": first("citation_abstract", "dc.description", "description", "og:description"),
    }
    if (pages := [first("citation_firstpage"), first("citation_lastpage")]) and pages[0]:
        entry["page"] = "\u2013".join(p for p in pages if p)  # an en dash, as page ranges are written
    if date and (issued := date_parts(date)):
        entry["issued"] = issued
    if entry["DOI"] and not _DOI.search(entry["DOI"]):
        entry["DOI"] = None
    return entry


class SourceLookup:
    """A source's details from a DOI, an arXiv link or id, or a web page (its `citation_*` tags)."""

    def __init__(self, web: WebFetch | None = None):
        self._web = web or WebFetch(user_agent(USER_AGENT))

    async def find(self, identifier: str) -> dict[str, Any]:
        """The details (not yet in the library); LookupFailed, saying why, if they can't be found."""
        identifier = identifier.strip()
        try:
            if (arxiv := arxiv_id(identifier)) and "/" not in arxiv:
                return clean(await self._arxiv(arxiv))
            if doi := doi_in(identifier):
                return clean({**await self._doi(doi), "id": None})  # a record's own id (DataCite's) isn't a key
            if re.match(r"^(https?://|www\.)", identifier, re.IGNORECASE):
                return clean(await self._page(identifier if "://" in identifier else f"https://{identifier}"))
        except LookupFailed:
            raise
        except InvalidSource:
            raise LookupFailed("No title found there: fill in the details") from None
        except (httpx2.HTTPError, OSError, TimeoutError, UnicodeError, ValueError) as error:
            raise LookupFailed("It couldn't be reached just now: try again, or fill in the details") from error
        raise LookupFailed("Give a DOI, an arXiv link or a web address")

    async def _doi(self, doi: str) -> dict[str, Any]:
        fetched = await self._web.get(f"https://doi.org/{doi}", accept=CSL_JSON, max_bytes=MAX_JSON)
        if not fetched:
            raise LookupFailed(f"No record for the DOI {doi}")
        try:
            record = json.loads(fetched.body)
        except ValueError:
            raise LookupFailed(f"No record for the DOI {doi}") from None
        if not isinstance(record, dict):
            raise LookupFailed(f"No record for the DOI {doi}")
        return {**record, "DOI": doi, "URL": record.get("URL") or f"https://doi.org/{doi}"}

    async def _arxiv(self, arxiv: str) -> dict[str, Any]:
        """A preprint: its DataCite DOI's record, else (DataCite is down now and then) its page's
        citation tags; either way arXiv's own page is its address."""
        page = f"https://arxiv.org/abs/{arxiv}"
        try:
            found = {**await self._doi(f"10.48550/arXiv.{arxiv}"), "id": None}
        except LookupFailed:
            found = {**await self._page(page), "DOI": f"10.48550/arXiv.{arxiv}"}
        return {**found, "type": "article", "container-title": "arXiv", "URL": page}

    async def _page(self, url: str) -> dict[str, Any]:
        fetched = await self._web.get(url, accept="text/html", max_bytes=MAX_HTML, until=b"</head>")
        if not fetched or "html" not in fetched.content_type:
            raise LookupFailed("That page can't be read from here: fill in the details")
        # In a thread, as link titles are (`pagefellow.link_titles`): a big page's head takes a while to parse.
        entry = await asyncio.to_thread(from_meta, fetched.text, fetched.url if fetched.url.startswith("http") else url)
        if any(check in (entry.get("title") or "").lower() for check in _ROBOT_CHECKS):
            raise LookupFailed(
                "That site doesn't let Pagefellow read its pages: fill in the details, or give the paper's DOI or arXiv link"
            )
        if entry.get("DOI"):  # a paper's page that names its DOI: the DOI's record is fuller
            try:
                return {**await self._doi(entry["DOI"]), "id": None, "URL": entry["URL"]}
            except LookupFailed:
                pass
        return entry
