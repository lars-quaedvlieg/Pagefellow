"""The trash: a deleted page waits in `.trash/` in the content folder for a week, then goes for good.

Each deleted page (or page with pages inside) is an item of its own, a folder laid out like the content
folder: `.trash/<id>/notes/fourier.md`, its comments in `.trash/<id>/.comments/notes/fourier.json`
(what's kept beside a page goes along: `PageObserver.deleted`), and `trashed.json` saying where it was,
what it was called and when it went. Restoring moves it back (`PageStore.restore`); deleting it for good,
emptying the trash, or a week passing removes the item (`Trash.purge`, `empty`, `expire`). The content
folder's history (`pagefellow.history`) still has a copy, as of anything deleted: an item is committed before
it goes.

Hidden like `.comments/`: the tree, search, agents' tools and guests never see what's in it. Stars, shares
and read marks don't wait in it: they go when the page goes (`pagefellow.state`). Its scheduled tasks do, but
in the state, not in the item (`Trash.kept`): they come back with it, and go when it goes for good."""

import asyncio
import json
import logging
import shutil
from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from pagefellow.history import Author, History
from pagefellow.index import SEGMENT

FOLDER = ".trash"
ABOUT = "trashed.json"  # in each item: where it was, what it was called, when it went
KEEP = timedelta(days=7)  # how long an item waits before it goes for good
TIDY_SECONDS = 3600  # how often Pagefellow looks for items whose week is up

log = logging.getLogger(__name__)


class NotInTrash(LookupError):
    def __init__(self, id_: str):
        super().__init__(f"Nothing in the trash is '{id_}' (restored or deleted for good meanwhile?)")


@dataclass(frozen=True)
class Trashed:
    """A page (and the pages inside it, if any) in the trash."""

    id: str  # its folder in `.trash/`
    path: str  # where it was: a page's path, or a folder's for a page with pages inside
    title: str
    folder: bool  # a page with pages inside, which went with it
    pages: int  # how many pages went, the page itself included
    at: datetime  # when it was deleted
    root: Path  # its folder

    @property
    def until(self) -> datetime:
        """When it goes for good."""
        return self.at + KEEP

    @property
    def source(self) -> Path:
        """The page's file, or its folder, in the item."""
        place = self.root.joinpath(*self.path.split("/"))
        return place if self.folder else place.with_name(f"{place.name}.md")

    def page_paths(self) -> list[str]:
        """The paths the item's pages had, and the own page's of each folder in it without one (`folder/index`,
        a page nobody wrote, which can have comments all the same)."""
        if not self.folder:
            return [self.path]
        found = [file.relative_to(self.root).with_suffix("").as_posix() for file in self.source.rglob("*.md")]
        folders = [self.source, *(place for place in self.source.rglob("*") if place.is_dir())]
        found += [f"{place.relative_to(self.root).as_posix()}/index" for place in folders if not (place / "index.md").is_file()]
        return sorted(path for path in found if not any(part.startswith(".") for part in path.split("/")))


class Trash:
    """The items in `.trash/`. Changes to pages (into the trash, out of it) are `PageStore`'s, under its lock
    (`lock`); this makes and reads the items, and removes them for good."""

    def __init__(self, root: Path, history: History | None, lock: AbstractContextManager):
        self.root = root  # `<content>/.trash`
        self.history = history
        self.lock = lock  # the page store's: an item isn't restored and removed at once
        # Told which items are still here after any go for good, and every hour: what waits with an item outside
        # it (its pages' scheduled tasks, `pagefellow.state`) goes with it.
        self.kept: Callable[[set[str]], None] = lambda items: None

    def items(self) -> list[Trashed]:
        """What's in the trash, newest first."""
        if not self.root.is_dir():
            return []
        found = [item for folder in self.root.iterdir() if (item := self._read(folder))]
        return sorted(found, key=lambda item: item.at, reverse=True)

    def get(self, id_: str) -> Trashed:
        if not SEGMENT.fullmatch(id_) or not (item := self._read(self.root / id_)):
            raise NotInTrash(id_)
        return item

    def make(self, path: str, title: str, *, folder: bool, pages: int) -> Trashed:
        """A new, empty item for `path`, which is about to go in (the store's lock held)."""
        at = datetime.now(UTC)
        stem = f"{at:%Y%m%d-%H%M%S}-{path.rsplit('/', 1)[-1]}"
        root = self.root / stem
        for n in range(2, 1000):
            if not root.exists():
                break
            root = self.root / f"{stem}-{n}"
        root.mkdir(parents=True)
        about = {"path": path, "title": title, "folder": folder, "pages": pages, "at": at.isoformat()}
        (root / ABOUT).write_text(json.dumps(about, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return Trashed(root.name, path, title, folder, pages, at, root)

    def remove(self, item: Trashed) -> None:
        """What's left of an item, gone (the store's lock held)."""
        shutil.rmtree(item.root, ignore_errors=True)  # another hub on the same pages may have just removed it

    def purge(self, id_: str, *, by: Author | None = None) -> None:
        """Deletes an item for good."""
        item = self.get(id_)
        if not self._purge_all([item], f"Delete {item.path} from the trash for good", by):
            raise NotInTrash(id_)

    def empty(self, *, by: Author | None = None) -> int:
        """Deletes everything in the trash for good; returns how many items went."""
        return self._purge_all(self.items(), "Empty the trash", by)

    def expire(self, now: datetime | None = None) -> int:
        """Deletes for good what's been in the trash a week (`KEEP`); returns how many items went."""
        now = now or datetime.now(UTC)
        gone = self._purge_all([item for item in self.items() if item.until <= now], "Delete what's been in the trash a week", None)
        with self.lock:
            self.kept({item.id for item in self.items()})  # also what another hub on these pages deleted, or a hand
        return gone

    def _purge_all(self, items: list[Trashed], change: str, by: Author | None) -> int:
        with self.lock:
            items = [item for item in items if item.root.is_dir()]  # not restored or removed meanwhile
            if not items:
                return 0
            if self.history:
                self.history.commit()  # each is in the history before it goes (as an image no page links to)
            self._begin(by)
            for item in items:
                self.remove(item)
            self.kept({item.id for item in self.items()})
        self._record(change, *(item.root for item in items), by=by)
        return len(items)

    def _read(self, folder: Path) -> Trashed | None:
        try:
            about = json.loads((folder / ABOUT).read_text(encoding="utf-8"))
            at = datetime.fromisoformat(about["at"])
            item = Trashed(folder.name, about["path"], about["title"], bool(about["folder"]), int(about["pages"]), at, folder)
        except (OSError, ValueError, KeyError, TypeError):
            return None  # not an item (half made, or something else put there)
        return item if item.source.exists() else None

    def _begin(self, by: Author | None) -> None:
        if self.history:
            self.history.begin(by)

    def _record(self, change: str, *files: Path, by: Author | None) -> None:
        if self.history:
            self.history.record(change, *files, by=by)


async def keep_tidy(trash: Trash, every: float = TIDY_SECONDS) -> None:
    """Deletes for good what's been in the trash a week: at start, then every hour, for as long as Pagefellow runs."""
    while True:
        try:
            if gone := await asyncio.to_thread(trash.expire):
                log.info("Deleted %d item(s) from the trash for good: their week was up", gone)
        except Exception:
            log.exception("Couldn't tidy the trash")  # tried again in an hour
        await asyncio.sleep(every)
