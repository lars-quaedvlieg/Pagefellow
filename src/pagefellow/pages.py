"""Pages are Markdown files in a content folder; a page's path is its file path
without the `.md` suffix (`notes/fourier` -> `<content>/notes/fourier.md`).

Any page can have pages inside. Such a page lives in its folder, as `index.md`
(`notes/fourier/index.md`, path `notes/fourier/index`, address `/notes/fourier/`); a page gets
its folder when the first page goes inside (`_make_room`). A folder always has its page: until
it's written, a blank one with the folder's name (`_blank`).

A page's address is made from its title (`address_of`) and follows it when it changes
(`follow_title`); its old addresses still lead to it (`forward`, kept by `pagefellow.state`).

A deleted page goes into the trash (`pagefellow.trash`), with the pages inside it, and can be restored
from there for a week (`restore`)."""

import contextlib
import hashlib
import re
import threading
import unicodedata
from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from pagefellow.folders import FILE as SETTINGS
from pagefellow.folders import child, followed, updated
from pagefellow.history import Author, History
from pagefellow.index import SEGMENT, Index, name_of, title_of
from pagefellow.links import retarget
from pagefellow.properties import icon_of, is_locked, with_lock
from pagefellow.trash import FOLDER as TRASH
from pagefellow.trash import Trash, Trashed

# Refusals carry a message for the person (or agent) who asked; the API passes it on.


class PageNotFound(Exception):
    def __init__(self, path: str):
        super().__init__(f"Nothing at '{path}'")


class InvalidPath(ValueError):
    def __init__(self, path: str, why: str = "names are letters, digits, '-', '_' and '.'"):
        super().__init__(f"Can't use '{path}': {why}")


class AlreadyExists(Exception):
    def __init__(self, path: str):
        super().__init__(f"'{path}' already exists")


class EditConflict(Exception):
    """The page changed since the version an edit started from."""

    def __init__(self, current: "Page"):
        super().__init__(current.path)
        self.current = current


@dataclass(frozen=True)
class Page:
    path: str
    title: str
    content: str  # Markdown
    version: str  # changes whenever the content does; an edit names the version it started from

    @property
    def locked(self) -> bool:
        """Locked for agents (`locked: true` in its front matter): they may read it, not change it."""
        return is_locked(self.content)

    @property
    def icon(self) -> str | None:
        """Shown before its title (`icon:` in its front matter): an emoji, or an image's /.files/ address."""
        return icon_of(self.content)


def address_of(title: str) -> str:
    """The last part of the address a title makes (as the web app's `slugify`): `Fourier séries`
    → `fourier-series`. Never `index`, a page's own file."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", title) if not "\u0300" <= c <= "\u036f")
    slug = re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")[:80].rstrip("-") or "untitled"
    return "index-page" if slug == "index" else slug


def version_of(content: str) -> str:
    return hashlib.sha256(content.encode()).hexdigest()[:16]


def read_page(file: Path) -> str:
    """A page file's text. One that isn't UTF-8 (copied in from elsewhere) is read as the index reads it, its
    odd bytes as �: it opens, and is saved as UTF-8 if it's edited, instead of failing every request that reads it."""
    return file.read_text(encoding="utf-8", errors="replace")


def write_whole(file: Path, content: str | bytes) -> None:
    """Replaces the file in one step, so nobody (the watcher, an agent) reads half a page."""
    temp = file.with_name(f".{file.name}.saving")  # hidden: the tree and the watcher skip it
    if isinstance(content, bytes):
        temp.write_bytes(content)
    else:
        temp.write_text(content, encoding="utf-8")
    temp.replace(file)


def _own(path: str) -> str:
    """A folder's own page, by the folder's path or its own."""
    return path if path.endswith("/index") else f"{path}/index"


def _addressable(path: str, *, own: bool = False) -> None:
    """`index` is a page's own file, never part of an address: refused (but a folder's own page, `own`)."""
    names = path.split("/")
    if "index" in (names[:-1] if own else names):
        raise InvalidPath(path, "'index' is the name of a page's own file")


def _moving(path: str, to: str, *, folder: bool) -> Callable[[str], str]:
    """Where each page path goes when `path` (a page, or a folder with its pages) moves to `to`."""

    def moved(page: str) -> str:
        if page == path:
            return to
        if folder and page.startswith(f"{path}/"):
            return to + page[len(path) :]
        return page

    return moved


class PageObserver(Protocol):
    """Something kept beside pages (their comments), told about changes made through the store.
    Each returns the files it changed, so they're in the same history entry as the change."""

    def saved(self, page: str, before: str, after: str) -> list[Path]: ...
    def moved(self, pages: list[str], moved: Callable[[str], str]) -> list[Path]: ...

    def deleted(self, pages: list[str], trash: Path) -> list[Path]:
        """The pages went into the trash, to the item folder `trash` (laid out like the content folder):
        what should come back with them goes there too."""
        ...

    def restored(self, pages: list[str], trash: Path, moved: Callable[[str], str]) -> list[Path]:
        """The pages came back from the trash's item folder `trash`, each to `moved(page)`."""
        ...


class PageStore:
    def __init__(self, root: Path, history: History | None = None):
        self.root = root.resolve()
        self.history = history  # where changes made through the store are recorded, if anywhere
        self.observers: list[PageObserver] = []
        self.forward: Callable[[str], str | None] = lambda path: None  # where a page that moved went (`pagefellow.state`)
        self.forward_folder: Callable[[str], str | None] = lambda folder: None  # and a folder (with its pages, or by them)
        # A page's text with the pages its blocks name (a connector's `PagePath`) where a move took them
        # (`pagefellow.connectors.places`); its links are the store's own (`pagefellow.links`).
        self.relocate: Callable[[str, Callable[[str], str]], str] = lambda markdown, moved: markdown
        self.index = Index(self.root)  # questions about all the pages: the tree, search
        # Routes run in threads: check-then-write must not interleave. Reentrant, as observers look pages up meanwhile.
        self._writing = threading.RLock()
        self.trash = Trash(self.root / TRASH, history, self._writing)  # where deleted pages wait a week

    def _location(self, path: str, suffix: str = ".md") -> Path:
        """Where `path` lives, whether or not it exists. Every path from outside becomes a file here."""
        segments = path.split("/")
        if not all(SEGMENT.fullmatch(s) for s in segments):
            raise InvalidPath(path)
        # Not `with_suffix`: that would turn `v1.2` into `v1.md`.
        location = self.root.joinpath(*segments[:-1], segments[-1] + suffix)
        # Symlinks could still point outside the content folder.
        if not location.resolve().is_relative_to(self.root):
            raise InvalidPath(path, "it leads outside Pagefellow's pages")
        return location

    def _file(self, path: str) -> Path:
        try:
            file = self._location(path)
        except InvalidPath:
            raise PageNotFound(path) from None
        if not file.is_file():
            raise PageNotFound(path)
        return file

    def _directory(self, path: str) -> Path:
        directory = self._location(path, suffix="")
        if not directory.is_dir() or directory.is_symlink():
            raise PageNotFound(path)
        return directory

    def _read(self, path: str, file: Path) -> Page:
        content = read_page(file)
        return Page(path, title_of(content, name_of(path)), content, version_of(content))

    def _blank(self, path: str) -> Page | None:
        """A folder's own page before it's written (the folder is there, its `index.md` isn't):
        titled with the folder's name, as a new page is. Saving it writes it."""
        folder = path.removesuffix("/index")
        if folder == path or not self._is_folder(folder) or self._location(path).exists():
            return None
        content = f"# {name_of(path)}\n\n"
        return Page(path, name_of(path), content, version_of(content))

    def unwritten(self) -> list[Page]:
        """The folders' own pages that aren't written yet, as `get` gives them. They're in no list of pages
        (`index.pages`), but they open like any other, and can have comments."""
        return [blank for path in self.index.unwritten() if (blank := self._blank(path))]

    def still(self) -> AbstractContextManager:
        """While it's held, no page is written, moved or deleted (by another thread): what's kept beside a page is
        found and changed in it, or a move in between would leave it behind."""
        return self._writing

    def where_now(self, address: str) -> str:
        """The address of the page or folder that was at `address` (without `/index`) as it is now: itself if
        something's there, else where it moved (`forward`), else itself. May wait, as `get`."""
        here = lambda: self._location(address).is_file() or self._is_folder(address)
        try:
            if here():
                return address
        except InvalidPath:
            return address
        with self._writing:  # a move under way ends first (`get`)
            moved = None if here() else self.forward(address) or self.forward_folder(address)
        return ("" if moved == "index" else moved.removesuffix("/index")) if moved else address

    def in_moved_folder(self, path: str) -> str:
        """`path`, or, if a folder it's in moved away and nothing is where it was, the same path in the folder's
        new place: a page made at an old address goes where its folder is now, not into a new folder of the
        old name (agents keep addresses from before a move). Only a folder (a page that moved by itself
        leaves its old address free for a new one), and only one that's gone: one still there (or a page in
        its place) is where it's made."""
        parts = path.split("/")
        with self._writing:  # a move under way ends first (`get`)
            for depth in range(len(parts) - 1, 0, -1):
                folder = "/".join(parts[:depth])
                try:
                    there = self._is_folder(folder) or self._location(folder).is_file()
                except InvalidPath:
                    return path
                if there:
                    return path
                if (now := self.forward_folder(folder)) and now != folder and self._is_folder(now):
                    return "/".join([now, *parts[depth:]])
        return path

    def _is_folder(self, path: str) -> bool:
        try:
            directory = self._location(path, suffix="")
        except InvalidPath:
            return False
        return directory.is_dir() and not directory.is_symlink()

    def _taken(self, path: str) -> bool:
        """Whether a page has that address already: a page's file, or a folder (whose page it is)."""
        return self._location(path).exists() or self._location(path, suffix="").exists()

    def get(self, path: str) -> Page:
        """The page at `path`; a folder's path gives its own page (`<folder>/index`), an old address the page
        that was there. May wait (`_writing`): not for the event loop's own thread."""
        if page := self._here(path):
            return page
        # Nothing there, or it's moving right now: its file goes first, and where it went is noted last, once
        # every page's links are updated. In between, its old address led nowhere, or to a page that had it
        # earlier. So this waits for a move under way, and looks again.
        with self._writing:
            if page := self._here(path):
                return page
            moved = self.forward(path) or self.forward(_own(path))
            if moved and moved != path:
                with contextlib.suppress(PageNotFound):
                    return self.get(moved)  # it moved: its old address leads to it
        raise PageNotFound(path)  # about what was asked for, not its folder's page

    def _here(self, path: str) -> Page | None:
        """The page at `path` itself, or a folder's own page (`_blank`, if nobody wrote it yet)."""
        for candidate in (path, _own(path)):
            with contextlib.suppress(PageNotFound, FileNotFoundError):  # not there, or just gone
                return self._read(candidate, self._file(candidate))
        return self._blank(_own(path))

    def create(self, path: str, content: str, *, by: Author | None = None) -> Page:
        """A new page (and the folders it needs); inside a page without pages in it yet, that page
        gets its folder first (`_make_room`)."""
        file = self._location(path)
        _addressable(path, own=True)
        if not path.endswith("/index") and self._taken(path):
            raise AlreadyExists(path)
        self._make_room(path, by)
        with self._writing:
            if file.exists():
                raise AlreadyExists(path)
            self._begin(by)
            file.parent.mkdir(parents=True, exist_ok=True)
            write_whole(file, content)
        self._record(f"Create {path}", file, by=by)
        return self._read(path, file)

    def save(self, path: str, content: str, *, base: str, by: Author | None = None) -> Page:
        """Replaces the page's content, unless it changed since version `base` (`EditConflict`)."""

        def replace_if_unchanged(current: Page) -> str:
            if current.version != base:
                raise EditConflict(current)
            return content

        return self.update(path, replace_if_unchanged, by=by)

    def update(self, path: str, change: Callable[[Page], str], *, by: Author | None = None, summary: str | None = None) -> Page:
        """Rewrites the page as `change` says, given it as it is now — nothing can change it in
        between (how agents edit a page someone may be typing in). `change` may refuse by raising.
        `summary` says what happened, for the history (default: "Edit <path>"). A folder's blank
        page (`_blank`) is written by its first change."""
        with self._writing:  # from finding it to writing it, it doesn't move
            try:
                file = self._file(path)
            except PageNotFound:
                grown = f"{path}/index"  # it got pages inside meanwhile (an editor still has its old path)
                if self._location(grown).is_file():
                    path, file = grown, self._location(grown)
                elif self._blank(path):
                    file = self._location(path)
                elif (moved := self.forward(path)) and moved != path:
                    return self.update(moved, change, by=by, summary=summary)  # it moved meanwhile: to where it is
                else:
                    raise
            current = self._read(path, file) if file.is_file() else self._blank(path)
            if current is None:
                raise PageNotFound(path)  # its folder went meanwhile
            content = change(current)
            self._begin(by)
            write_whole(file, content)
            alongside = [f for observer in self.observers for f in observer.saved(path, current.content, content)]
        self._record(summary or f"Edit {path}", file, *alongside, by=by)
        return self._read(path, file)

    def delete(self, path: str, *, by: Author | None = None) -> Trashed:
        """Moves the page into the trash, with its comments (`pagefellow.trash`)."""
        file = self._file(path)
        return self._to_trash(path, file, lambda: [path], f"Delete {path}", by)

    def delete_folder(self, path: str, *, by: Author | None = None) -> Trashed:
        """Moves the folder and everything in it into the trash."""
        directory = self._directory(path)
        inside = lambda: [page for page in self._all_paths() if page.startswith(f"{path}/")]
        return self._to_trash(path, directory, inside, f"Delete folder {path}", by)

    def _all_paths(self) -> list[str]:
        """Every page's path, and the own page's of every folder nobody wrote one for (`unwritten`): what's
        kept beside a page (comments, agent runs) can be on one of those too."""
        return [*(page.path for page in self.index.pages()), *self.index.unwritten()]

    def _to_trash(self, path: str, source: Path, pages_in: Callable[[], list[str]], change: str, by: Author | None) -> Trashed:
        with self._writing:
            pages = pages_in()
            folder = source.is_dir()
            own = source / "index.md" if folder else source
            title = title_of(read_page(own), name_of(path)) if own.is_file() else name_of(path)
            self._begin(by)
            # Pages that go, itself included (a folder without a page of its own as one, as it shows as one); not the
            # unwritten own pages of the folders inside it, which are only there for their comments.
            written = [page for page in pages if self._location(page).is_file()]
            item = self.trash.make(path, title, folder=folder, pages=max(len(written) + (folder and not own.is_file()), 1))
            item.source.parent.mkdir(parents=True, exist_ok=True)
            source.rename(item.source)
            alongside = [f for observer in self.observers for f in observer.deleted(pages, item.root)]
            reordered = self._tidy_orders()
        self._record(change, source, item.root, *alongside, *reordered, by=by)
        return item

    def restore(self, id_: str, *, by: Author | None = None) -> str:
        """Brings a page back from the trash, with the pages inside it and their comments: where it was, or
        numbered beside it if that address is taken now (`notes-2`). Returns its page's path."""
        item = self.trash.get(id_)
        to = self._free(item.path)
        self._make_room(to, by)
        with self._writing:
            item = self.trash.get(id_)  # still there (not restored or deleted meanwhile)
            if self._taken(to):
                raise AlreadyExists(to)
            target = self._location(to, suffix="" if item.folder else ".md")
            pages = item.page_paths()
            self._begin(by)
            target.parent.mkdir(parents=True, exist_ok=True)
            item.source.rename(target)
            moved = _moving(item.path, to, folder=item.folder)
            alongside = [f for observer in self.observers for f in observer.restored(pages, item.root, moved)]
            self.trash.remove(item)
        self._record(f"Restore {to} from the trash", item.root, target, *alongside, by=by)
        return f"{to}/index" if item.folder else to

    def _free(self, path: str) -> str:
        """`path`, or the first numbered address beside it nobody has (`notes-2`)."""
        if path.endswith("/index"):  # a folder's own page, deleted by itself: back in its folder, if that has none now
            _addressable(path, own=True)
            if self._location(path).exists():
                raise AlreadyExists(path)
            return path
        _addressable(path)
        for n in range(1, 1000):
            candidate = path if n == 1 else f"{path}-{n}"
            if not self._taken(candidate):
                return candidate
        raise AlreadyExists(path)

    def move(self, path: str, to: str, *, by: Author | None = None) -> None:
        """Moves (or renames) a page, and the pages inside it; links to it, and its own relative
        links, are updated. Into a page without pages in it yet, that page gets its folder first."""
        folder = path.removesuffix("/index")
        if folder != path or (self._is_folder(path) and not self._location(path).exists()):
            return self.move_folder(folder, to.removesuffix("/index"), by=by)  # a page with pages inside
        source = self._file(path)
        _addressable(to)
        if self._taken(to):
            raise AlreadyExists(to)
        if to.startswith(f"{path}/"):
            raise InvalidPath(to, "a page can't move inside itself")
        self._make_room(to, by)
        self._move(source, self._location(to), to, _moving(path, to, folder=False), f"Move {path} to {to}", by)

    def move_folder(self, path: str, to: str, *, by: Author | None = None) -> None:
        """Moves (or renames) a folder: a page with pages inside, with them. Links to its pages, and
        theirs, are updated."""
        source = self._directory(path)
        _addressable(to)
        if self._taken(to):
            raise AlreadyExists(to)
        if self._location(to, suffix="").is_relative_to(source):
            raise InvalidPath(to, "a page can't move inside itself")
        self._make_room(to, by)
        target = self._location(to, suffix="")
        self._move(source, target, to, _moving(path, to, folder=True), f"Move {path} to {to}", by)

    def follow_title(self, path: str, *, by: Author | None = None) -> Page:
        """Gives the page the address its title makes (`address_of`), in the same place — with the
        pages inside it, if any; numbered if another page has it (`notes-2`). Not Home's, and not a
        page without a title. Returns the page, where it is now."""
        page = self.get(path)
        at = page.path.removesuffix("/index")
        heading = title_of(page.content, "")
        if page.path == "index" or not heading:
            return page
        parent, _, current = at.rpartition("/")
        wanted = address_of(heading)
        for n in range(1, 1000):
            name = wanted if n == 1 else f"{wanted}-{n}"
            if name == current:
                return page  # already there
            if not self._taken(f"{parent}/{name}" if parent else name):
                break
        to = f"{parent}/{name}" if parent else name
        self.move(page.path, to, by=by)
        return self.get(to)

    def _make_room(self, path: str, by: Author | None) -> None:
        """Before `path` goes inside a page with no pages in it yet, that page gets its folder:
        `notes/fourier.md` becomes `notes/fourier/index.md` — the same page at the same address, its
        relative links rewritten for their new base, its comments, stars and shares along."""
        parts = path.split("/")[:-1]
        for depth in range(1, len(parts) + 1):
            page = "/".join(parts[:depth])
            own = f"{page}/index"
            try:
                file = self._file(page)
            except PageNotFound:
                continue  # a folder already, or nothing yet (the folder is made with what goes in)
            if self._location(own).exists():
                continue  # a page beside a folder of the same name, made outside Pagefellow: left as they are
            self._move(file, self._location(own), own, _moving(page, own, folder=False), f"{page} gets pages inside", by)

    def _move(self, source: Path, target: Path, to: str, moved: Callable[[str], str], change: str, by: Author | None) -> None:
        with self._writing:
            if target.exists():
                raise AlreadyExists(to)
            if target.is_relative_to(source):
                raise InvalidPath(to, "a folder can't move into itself")
            written = [page.path for page in self.index.pages()]  # where they were
            pages = [*written, *self.index.unwritten()]  # and folders' own pages nobody wrote: their comments go along too
            self._begin(by)
            target.parent.mkdir(parents=True, exist_ok=True)
            source.rename(target)
            relinked = self._update_links(written, moved)
            alongside = [f for observer in self.observers for f in observer.moved(pages, moved)]
            reordered = self._tidy_orders(moved)
        self._record(change, source, target, *relinked, *alongside, *reordered, by=by)

    def _update_links(self, pages: list[str], moved: Callable[[str], str]) -> list[Path]:
        """After a move, every page's links lead where their pages went; returns the files changed."""
        changed = []
        for before in pages:
            after = moved(before)
            file = self._file(after)
            content = read_page(file)
            relinked = self.relocate(retarget(content, before, after, moved), moved)
            if relinked != content:
                write_whole(file, relinked)
                changed.append(file)
        return changed

    # ---- How folders show (`.folder.yaml`, see `pagefellow.folders`) ---------------------------------

    def lock(self, path: str, locked: bool, *, by: Author | None = None) -> Page:
        """Locks a page for agents, or unlocks it: its front matter's `locked`, as a change of its own."""
        page = self.get(path)
        return self.update(
            page.path, lambda current: with_lock(current.content, locked), by=by, summary=f"{'Lock' if locked else 'Unlock'} {page.path}"
        )

    def arrange(self, folder: str, *, order: list[str] | None = None, space: bool | None = None, by: Author | None = None) -> None:
        """Changes how a folder ("" for the top) shows: the order of what's in it (`name` for a
        page, `name/` for a folder), and whether it's a space. None leaves a setting as it is."""
        directory = self.root if folder == "" else self._directory(folder)
        for name in order or []:
            if not SEGMENT.fullmatch(name.removesuffix("/")):
                raise InvalidPath(name)
        where = folder or "the top folder"
        change = "; ".join(
            [
                *([f"Reorder {where}"] if order is not None else []),
                *([f"Make {where} a space" if space else f"{where} is no longer a space"] if space is not None else []),
            ]
        )
        file = directory / SETTINGS
        with self._writing:
            current = file.read_text(encoding="utf-8") if file.exists() else None
            text = updated(current, order=order, space=space)
            if text == current:
                return
            self._begin(by)
            self._write_settings(file, text)
        self._record(change or f"Arrange {where}", file, by=by)

    def _tidy_orders(self, moved: Callable[[str], str] = lambda path: path) -> list[Path]:
        """Folders' orders after a move or a delete: what was renamed in place keeps its place; what
        moved away or went leaves the list. Returns the files changed."""
        changed = []
        for folder, settings in self.index.folder_settings().items():
            order = [name for name in followed(settings, folder, moved) if self._exists(child(folder, name))]
            if tuple(order) != settings.order:
                file = self.root / folder / SETTINGS
                self._write_settings(file, updated(file.read_text(encoding="utf-8"), order=order))
                changed.append(file)
        return changed

    def _exists(self, path: str) -> bool:
        """Whether a page or (`name/`) folder is there."""
        place = self.root / path.removesuffix("/")
        return place.is_dir() if path.endswith("/") else place.with_name(place.name + ".md").is_file() or place.is_dir()

    @staticmethod
    def _write_settings(file: Path, text: str | None) -> None:
        if text is None:
            file.unlink(missing_ok=True)  # nothing left to say
        else:
            write_whole(file, text)

    def _begin(self, by: Author | None) -> None:
        if self.history:
            self.history.begin(by)

    def _record(self, change: str, *files: Path, by: Author | None = None) -> None:
        if self.history:
            self.history.record(change, *files, by=by)
