"""Live blocks: each connector block runs once for everyone looking at it, and sends what's new.

A block is a connector and its config text. While at least one page shows it, Pagefellow runs it:
a live connector (an async generator) for as long as it yields, any other one again every
`refresh` seconds. Every viewer gets the latest update at once and then each new one; one that
falls behind skips to the newest (an update is the whole panel, never a part of it). When the
last viewer leaves, the run lingers a while, so coming back finds it — and a chart's history —
still there.
"""

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime

from pagefellow.connectors import ConfigError, Connector, ConnectorError
from pagefellow.connectors.places import placed
from pagefellow.views import Panel

log = logging.getLogger(__name__)

LINGER = 30.0  # seconds a run goes on after its last viewer left
RETRY = 10.0  # seconds before a live connector that failed starts again


@dataclass(frozen=True)
class Problem:
    message: str
    problems: list[str] = field(default_factory=list)  # one per config mistake: nothing to retry until the page changes


@dataclass(frozen=True)
class Update:
    panel: Panel | None  # the latest data; kept when a later run fails
    problem: Problem | None
    at: datetime  # when the panel came (or, failing, when that was)


class Run:
    """One block being run, and the latest thing it produced."""

    def __init__(self, connector: Connector, source: str):
        self.connector = connector  # replaced when its code changes (`LiveRuns.reload`)
        self.source = source
        self.latest: Update | None = None
        self.version = 0  # bumped by every update
        self._changed = asyncio.Condition()
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        self._task = asyncio.create_task(self._produce())

    def cancel(self) -> None:
        if self._task:
            self._task.cancel()

    async def stop(self) -> None:
        self.cancel()
        if self._task:
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    async def restart(self) -> None:
        await self.stop()
        self.start()

    async def updates(self) -> AsyncIterator[Update]:
        """The latest update (if any), then each new one."""
        seen = 0
        while True:
            async with self._changed:
                while self.version <= seen:
                    await self._changed.wait()
            seen = self.version
            assert self.latest
            yield self.latest

    async def _publish(self, panel: Panel | None = None, problem: Problem | None = None) -> None:
        if panel is None and self.latest:
            panel = self.latest.panel  # a failed refresh keeps showing the last data
        self.latest = Update(panel, problem, datetime.now(UTC))
        self.version += 1
        async with self._changed:
            self._changed.notify_all()

    async def _produce(self) -> None:
        connector = self.connector
        try:
            config = connector.parse(self.source)
        except ConfigError as error:
            return await self._publish(problem=Problem(error.message, error.problems))
        while True:
            try:
                if connector.streams:
                    async for panel in connector.updates(config):
                        await self._publish(panel)
                    return None  # it ended: the last panel stays
                await self._publish(await asyncio.to_thread(connector.once, config))
            except ConfigError as error:  # found where the config is read (a connector of its own process)
                return await self._publish(problem=Problem(error.message, error.problems))
            except ConnectorError as error:
                await self._publish(problem=Problem(str(error)))
            except Exception as error:  # a bug in a connector shows on its block; Pagefellow goes on
                log.exception("connector %s failed", connector.name)
                await self._publish(problem=Problem(f"The connector failed: {error!r}"))
            wait = RETRY if connector.streams else connector.refresh
            if not wait:
                return None
            await asyncio.sleep(wait)


class LiveRuns:
    """Every block being run, by connector and config."""

    def __init__(self, connectors: dict[str, Connector], linger: float = LINGER):
        self.connectors = connectors
        self.linger = linger
        self.where: Callable[[str], str] = lambda address: address  # a page's address as it is now (`PageStore.where_now`)
        self._runs: dict[tuple[str, str], Run] = {}
        self._viewers: dict[tuple[str, str], int] = {}
        self._ending: dict[tuple[str, str], asyncio.TimerHandle] = {}  # runs nobody looks at, until they end

    def placed(self, name: str, source: str, page: str | None) -> str:
        """A block's config with the pages it names as they are now, from `page`, the page it's on
        (`pagefellow.connectors.places`): what it runs with. Raises KeyError for an unknown connector, ConfigError for
        an address that can't be."""
        return placed(source, self.connectors[name].schema, page, self.where)

    async def follow(self, name: str, source: str) -> AsyncIterator[Update]:
        """The block's updates, for as long as the caller listens. Raises KeyError for an unknown connector."""
        key = (name, source)
        run = self._runs.get(key)
        if run is None:
            run = self._runs[key] = Run(self.connectors[name], source)
            run.start()
        if ending := self._ending.pop(key, None):
            ending.cancel()
        self._viewers[key] = self._viewers.get(key, 0) + 1
        try:
            async for update in run.updates():
                yield update
        finally:
            self._viewers[key] -= 1
            if self._viewers[key] == 0:
                self._ending[key] = asyncio.get_running_loop().call_later(self.linger, self._end, key)

    async def refresh(self, name: str, source: str) -> None:
        """Runs the block again now (a live one starts over)."""
        if run := self._runs.get((name, source)):
            await run.restart()

    async def reload(self, name: str) -> None:
        """A connector's code changed: its blocks start over with the new one (if it's still there)."""
        for (runs_name, _), run in list(self._runs.items()):
            if runs_name == name and name in self.connectors:
                run.connector = self.connectors[name]
                await run.restart()

    def _end(self, key: tuple[str, str]) -> None:
        del self._ending[key], self._viewers[key]
        self._runs.pop(key).cancel()

    async def stop(self) -> None:
        """Stops every run (Pagefellow is shutting down)."""
        for ending in self._ending.values():
            ending.cancel()
        runs, self._runs, self._viewers, self._ending = list(self._runs.values()), {}, {}, {}
        for run in runs:
            await run.stop()
