"""Live updates: tells open pages when files in the content folder change, or Pagefellow's state (wherever it's kept)."""

import asyncio
import contextlib
import os
from collections.abc import AsyncIterator, Iterable
from pathlib import Path

from watchfiles import awatch

from pagefellow.comments import FOLDER as COMMENTS
from pagefellow.folders import FILE as FOLDER_SETTINGS
from pagefellow.sources import FOLDER as SOURCES
from pagefellow.state import FOLDER as STATE
from pagefellow.trash import FOLDER as TRASH

CONNECTORS_CHANGED = ".connectors"  # what open pages are told when a connector comes, changes or goes
SOURCES_CHANGED = SOURCES  # … and when the sources (`pagefellow.sources`) change
TRASH_CHANGED = TRASH  # … and when something goes into the trash (`pagefellow.trash`), or out of it


class ContentWatcher:
    """One watcher on the content folder, shared by every open page."""

    def __init__(self, root: Path, state: Path | None = None):
        self.root = root.resolve()
        self.state = (state or root / STATE).resolve()  # the state's folder (`pagefellow.state.locate`): told as `.pagefellow`
        self._subscribers: set[asyncio.Queue[list[str]]] = set()
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        self._task = asyncio.create_task(self._watch())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    def path_of(self, file: Path) -> str | None:
        """The page (or folder) path a changed file stands for — a page's comments stand for the
        page, a folder's settings for the folder ("" for the top), Pagefellow's state for `.pagefellow`, the sources for `.sources`,
        the trash for `.trash`; None for other hidden files, like .git/, and for anything outside the folder."""
        # As the watcher names it, links not followed: a page that's a link to a file elsewhere is still that
        # page (resolved, it was outside the folder, and the error ended the watcher for everyone).
        absolute = Path(os.path.abspath(file))  # noqa: PTH100  # resolve() follows links
        if absolute.is_relative_to(self.state):
            return STATE
        try:
            relative = absolute.relative_to(self.root)
        except ValueError:
            return None
        if relative.parts[:1] == (COMMENTS,) and relative.suffix == ".json":
            return relative.relative_to(COMMENTS).with_suffix("").as_posix()
        if relative.parts[:1] == (SOURCES,):
            return SOURCES_CHANGED
        if relative.parts[:1] == (TRASH,):
            return TRASH_CHANGED
        if relative.name == FOLDER_SETTINGS:
            return relative.parent.as_posix().removeprefix(".")
        if not relative.parts or any(part.startswith(".") for part in relative.parts):
            return None
        return relative.with_suffix("").as_posix() if relative.suffix == ".md" else relative.as_posix()

    def paths_of(self, files: Iterable[Path]) -> list[str]:
        """The paths a batch of changed files stands for (`path_of`). A new folder of comments stands for every page
        whose comments are in it: the system watches a folder from just after it's made, so a file made in it at
        once (the first comment on a page, where no page beside it had any) can go unheard."""
        found: list[Path] = []
        for file in files:
            found.append(file)
            if file.is_relative_to(self.root / COMMENTS) and file.is_dir():
                found += file.rglob("*.json")
        return sorted({path for file in found if (path := self.path_of(file)) is not None})

    def announce(self, paths: list[str]) -> None:
        """Tells open pages about something that isn't a file change as such (a connector loaded)."""
        for queue in self._subscribers:
            queue.put_nowait(paths)

    async def _watch(self) -> None:
        elsewhere = [] if self.state.is_relative_to(self.root) else [self.state]
        async for changes in awatch(self.root, *elsewhere):
            paths = self.paths_of(Path(file) for _, file in changes)
            for queue in self._subscribers:
                if paths:
                    queue.put_nowait(paths)

    async def subscribe(self) -> AsyncIterator[list[str]]:
        """Each batch of changed paths, for as long as the caller listens. First an empty one, at once: from there
        on nothing is missed. An open page needs it (`/api/events`): a proxy may hold back that Pagefellow answered until
        the answer's first bytes, and those came with the next change, or the ping after 15 s. Until then a page that
        was back didn't load what it had missed."""
        queue: asyncio.Queue[list[str]] = asyncio.Queue()
        self._subscribers.add(queue)
        try:
            yield []
            while True:
                yield await queue.get()
        finally:
            self._subscribers.discard(queue)
