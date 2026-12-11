"""The index: what's in the content folder, in SQLite, so questions about all the pages — the
page tree, search, whether any page shows an image, which pages cite a source — don't read every file.

The files stay the truth; the index is derived from them. Before each question it's brought up
to date by comparing every page file's inode, modification time and size with what it last read
(one `stat` per file, no reads), so it's right whoever changed the files — Pagefellow, an agent,
VS Code — without waiting for a file watcher. It lives in memory and is built when Pagefellow
starts; there's nothing on disk to go stale or to migrate.

Folders' settings (`.folder.yaml`: their order, spaces) are kept here too, read the same way.

Also here: what counts as a page (`scan`, the same rule for the tree and for paths) and what a
page is called (`title_of`, `name_of`).
"""

import os
import re
import sqlite3
import threading
import time
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from pagefellow import folders as settings_file
from pagefellow.citations import citations_in
from pagefellow.folders import FolderSettings
from pagefellow.properties import icon_of, is_locked, split

# Lowercase-friendly but permissive: letters, digits, `-`, `_`, `.` per segment.
SEGMENT = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]*")
_HEADING = re.compile(r"^#[ \t]+(.+?)[ \t]*#*[ \t]*$", re.MULTILINE)  # [ \t], not \s: stay on one line

# A file changed this recently may change again within the same timestamp, keeping its size:
# read it again next time (git's "racy" files).
RACY_NS = 2_000_000_000

SCHEMA = """
CREATE TABLE pages (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    locked INTEGER NOT NULL,  -- locked for agents (`pagefellow.properties`)
    icon TEXT,  -- shown before its title (`pagefellow.properties`)
    content TEXT NOT NULL,
    seen TEXT  -- the file as it was read (inode:mtime:size); NULL: read it again next time
);
-- Full-text search: case-folded text in trigrams, so any piece of text is found, as a substring.
CREATE VIRTUAL TABLE page_text USING fts5(text, tokenize = 'trigram case_sensitive 1');
-- The sources each page cites (`pagefellow.citations`), by key.
CREATE TABLE citations (page INTEGER NOT NULL, key TEXT NOT NULL);
CREATE INDEX citations_by_page ON citations (page);
"""


def title_of(markdown: str, fallback: str) -> str:
    """The first `# Heading` (after its front matter, whose `# comments` aren't headings), else `fallback` (`name_of`)."""
    match = _HEADING.search(split(markdown)[1])
    return match.group(1) if match else fallback


def name_of(path: str) -> str:
    """What a page without a `# Title` is called: the last part of its address. A page with pages
    inside lives in its folder's `index` file, which is never its name: it's called after the folder."""
    if path == "index":
        return "Home"
    return path.removesuffix("/index").rpartition("/")[2]


@dataclass(frozen=True)
class Scan:
    folders: list[str]
    pages: dict[str, os.stat_result]  # page path -> its file's stat
    settings: dict[str, os.stat_result]  # folder path ("" for the top) -> its `.folder.yaml`'s stat


def scan(root: Path) -> Scan:
    """The content folder's folders and pages. Skipped: hidden or oddly named entries, folder links
    (one pointing at a parent would never end) and file links that lead outside the folder."""
    folders: list[str] = []
    pages: dict[str, os.stat_result] = {}
    settings: dict[str, os.stat_result] = {}

    def walk(directory: str, path: str) -> None:
        try:
            entries = list(os.scandir(directory))
        except (FileNotFoundError, NotADirectoryError):
            return  # gone meanwhile
        for entry in entries:
            child = f"{path}/{entry.name}" if path else entry.name
            if entry.is_dir(follow_symlinks=False):
                if SEGMENT.fullmatch(entry.name):
                    folders.append(child)
                    walk(entry.path, child)
            elif entry.name.endswith(".md") and SEGMENT.fullmatch(entry.name[:-3]) and entry.is_file():
                if entry.is_symlink() and not Path(entry.path).resolve().is_relative_to(root):
                    continue
                try:
                    pages[child[:-3]] = entry.stat()
                except FileNotFoundError:
                    continue
            elif entry.name == settings_file.FILE and entry.is_file(follow_symlinks=False):
                try:
                    settings[path] = entry.stat()
                except FileNotFoundError:
                    continue

    walk(str(root), "")
    return Scan(folders, pages, settings)


def _seen(stat: os.stat_result, now: int) -> str | None:
    """How the file was when read (None: changed so lately that it's read again next time)."""
    return None if now - stat.st_mtime_ns < RACY_NS else f"{stat.st_ino}:{stat.st_mtime_ns}:{stat.st_size}"


def _same(stat: os.stat_result, seen: str | None) -> bool:
    return seen == f"{stat.st_ino}:{stat.st_mtime_ns}:{stat.st_size}"


@dataclass(frozen=True)
class PageInfo:
    path: str
    title: str
    locked: bool = False  # for agents: they may read it, not change it
    icon: str | None = None  # an emoji, or an image's /.files/ address


@dataclass(frozen=True)
class Match:
    line: int  # 1-based, in the page's file
    text: str


@dataclass(frozen=True)
class SearchHit:
    path: str
    title: str
    matches: list[Match]
    icon: str | None = None


@dataclass(frozen=True)
class Folder:
    name: str
    path: str  # "" for the content folder itself
    title: str  # its `index` page's title, else its name
    space: bool  # a space: a project with a page tree of its own
    icon: str | None  # its `index` page's icon
    folders: list["Folder"]  # by title
    pages: list[PageInfo]  # its `index` page first, then by title
    order: list[str]  # its folders (`name/`) and pages (not its `index`), in the order they show


def _parent(path: str) -> str:
    return path.rpartition("/")[0]


def _name(path: str) -> str:
    return path.rpartition("/")[2]


def _phrase(text: str) -> str:
    """`text` as an FTS5 string: matched as it is, quotes and all."""
    return '"' + text.replace('"', '""') + '"'


class Index:
    def __init__(self, root: Path):
        self.root = root.resolve()
        # Routes run in threads: one connection, used under the lock.
        self._db = sqlite3.connect(":memory:", check_same_thread=False, isolation_level=None)
        self._db.executescript(SCHEMA)
        self._folders: list[str] = []
        self._settings: dict[str, tuple[str | None, FolderSettings]] = {}  # folder -> (seen, settings)
        self._lock = threading.Lock()

    # ---- Questions (each brings the index up to date first) ---------------------------------

    def refresh(self) -> None:
        """Brings the index up to date with the files (Pagefellow does this once when it starts)."""
        with self._lock:
            self._refresh()

    def tree(self) -> Folder:
        """The pages as a tree of folders: in each, its `index` page first, then by title; folders by name."""
        with self._lock:
            self._refresh()
            return self._tree()

    def pages(self) -> list[PageInfo]:
        """Every page, in tree order."""
        return self._walk(self.tree())

    def unwritten(self) -> list[str]:
        """The folders without a page of their own (no `index.md`), each as the path that page would have."""
        with self._lock:
            self._refresh()
            written = {path for (path,) in self._db.execute("SELECT path FROM pages")}
            return [own for folder in self._folders if (own := f"{folder}/index") not in written]

    def search(self, query: str, *, per_page: int = 5, limit: int = 50) -> list[SearchHit]:
        """Pages whose text contains `query` (ignoring case), with the matching lines. Pages whose
        title matches come first, then pages with more matches, then in tree order."""
        needle = query.strip().casefold()
        if not needle:
            return []
        with self._lock:
            self._refresh()
            order = {page: n for n, page in enumerate(p.path for p in self._walk(self._tree()))}
            hits = []
            for path, title, icon, content in self._containing(needle):
                lines = [Match(n, line.strip()) for n, line in enumerate(content.splitlines(), 1) if needle in line.casefold()]
                if lines:
                    hit = SearchHit(path, title, lines[:per_page], icon)
                    hits.append((needle not in title.casefold(), -len(lines), order[path], hit))
        hits.sort(key=lambda hit: hit[:3])
        return [hit[-1] for hit in hits[:limit]]

    def folder_settings(self) -> dict[str, FolderSettings]:
        """The folders that have settings (`.folder.yaml`), and what they say."""
        with self._lock:
            self._refresh()
            return {folder: settings for folder, (_, settings) in self._settings.items()}

    def containing(self, text: str) -> list[str]:
        """The pages whose text contains `text`, exactly as it is (which pages show an image, say)."""
        with self._lock:
            self._refresh()
            return [path for path, *_, content in self._containing(text.casefold()) if text in content]

    def mentioned(self, texts: Iterable[str]) -> set[str]:
        """Which of `texts` appear, exactly as they are, in some page (an image's address, say)."""
        with self._lock:
            self._refresh()
            return {text for text in texts if any(text in content for *_, content in self._containing(text.casefold()))}

    def cited(self) -> dict[str, list[str]]:
        """Each key some page cites, and the pages citing it (in tree order)."""
        with self._lock:
            self._refresh()
            order = {page.path: n for n, page in enumerate(self._walk(self._tree()))}
            rows = self._db.execute("SELECT key, path FROM citations JOIN pages ON pages.id = citations.page").fetchall()
        cited: dict[str, list[str]] = defaultdict(list)
        for key, path in sorted(rows, key=lambda row: order.get(row[1], len(order))):
            cited[key].append(path)
        return dict(cited)

    # ---- Keeping up with the files ----------------------------------------------------------

    def _refresh(self) -> None:
        found = scan(self.root)
        known = dict(self._db.execute("SELECT path, seen FROM pages"))
        now = time.time_ns()
        self._db.execute("BEGIN")
        try:
            for path in known.keys() - found.pages.keys():
                self._forget(path)
            for path, stat in found.pages.items():
                if not _same(stat, known.get(path)):
                    self._read(path, _seen(stat, now))
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        self._folders = found.folders
        self._settings = {
            folder: kept if (kept := self._settings.get(folder)) and _same(stat, kept[0]) else self._read_settings(folder, stat, now)
            for folder, stat in found.settings.items()
        }

    def _read_settings(self, folder: str, stat: os.stat_result, now: int) -> tuple[str | None, FolderSettings]:
        try:
            text = (self.root / folder / settings_file.FILE).read_text(encoding="utf-8", errors="replace")
        except FileNotFoundError:
            text = None
        return _seen(stat, now), settings_file.parse(text)

    def _read(self, path: str, seen: str | None) -> None:
        # Read after the stat: if the file changed in between, `seen` is older than the text, and
        # the next refresh reads it again.
        try:
            content = (self.root / f"{path}.md").read_text(encoding="utf-8", errors="replace")
        except FileNotFoundError:
            self._forget(path)
            return
        (rowid,) = self._db.execute(
            "INSERT INTO pages (path, title, locked, icon, content, seen) VALUES (?, ?, ?, ?, ?, ?)"
            " ON CONFLICT (path) DO UPDATE SET title = excluded.title, locked = excluded.locked, icon = excluded.icon,"
            " content = excluded.content, seen = excluded.seen RETURNING id",
            (path, title_of(content, name_of(path)), is_locked(content), icon_of(content), content, seen),
        ).fetchone()
        self._db.execute("DELETE FROM page_text WHERE rowid = ?", (rowid,))
        self._db.execute("INSERT INTO page_text (rowid, text) VALUES (?, ?)", (rowid, content.casefold()))
        self._db.execute("DELETE FROM citations WHERE page = ?", (rowid,))
        self._db.executemany("INSERT INTO citations (page, key) VALUES (?, ?)", [(rowid, key) for key in citations_in(content)])

    def _forget(self, path: str) -> None:
        for (rowid,) in self._db.execute("DELETE FROM pages WHERE path = ? RETURNING id", (path,)).fetchall():
            self._db.execute("DELETE FROM page_text WHERE rowid = ?", (rowid,))
            self._db.execute("DELETE FROM citations WHERE page = ?", (rowid,))

    # ---- Reading the index (lock held, up to date) ------------------------------------------

    def _containing(self, folded: str) -> list[tuple[str, str, str | None, str]]:
        """Pages (path, title, icon, content) whose case-folded text may contain `folded`: the full-text
        index narrows it down from three characters on (trigrams); shorter, it's every page."""
        if len(folded) < 3:
            return self._db.execute("SELECT path, title, icon, content FROM pages").fetchall()
        return self._db.execute(
            "SELECT path, title, icon, content FROM page_text JOIN pages ON pages.id = page_text.rowid WHERE page_text MATCH ?",
            (_phrase(folded),),
        ).fetchall()

    def _tree(self) -> Folder:
        subfolders: dict[str, list[str]] = defaultdict(list)
        for sub in self._folders:  # not `folder`: that's the function below, which calls itself
            subfolders[_parent(sub)].append(sub)
        pages: dict[str, list[PageInfo]] = defaultdict(list)
        for path, title, locked, icon in self._db.execute("SELECT path, title, locked, icon FROM pages"):
            pages[_parent(path)].append(PageInfo(path, title, bool(locked), icon))

        def folder(path: str) -> Folder:
            in_it = sorted(pages[path], key=lambda p: (_name(p.path) != "index", p.title.lower(), p.path))
            index = next((p for p in in_it if _name(p.path) == "index"), None)
            subs = sorted((folder(sub) for sub in subfolders[path]), key=lambda f: (f.title.lower(), f.name))
            settings = self._settings.get(path, (None, FolderSettings()))[1]
            names = [f"{f.name}/" for f in subs] + [_name(p.path) for p in in_it if p is not index]
            listed = list(dict.fromkeys(n for name in settings.order for n in (name, f"{name}/") if n in names))
            return Folder(
                name=_name(path),
                path=path,
                title=index.title if index else _name(path),
                space=settings.space,
                icon=index.icon if index else None,
                folders=subs,
                pages=in_it,
                order=listed + [name for name in names if name not in listed],
            )

        return folder("")

    @staticmethod
    def _walk(folder: Folder) -> list[PageInfo]:
        return [*folder.pages, *(page for sub in folder.folders for page in Index._walk(sub))]
