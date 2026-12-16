"""Connectors: Python that turns live data into views inside a page.

A page embeds one with a fence named after it; the fence's body is the
connector's config, in YAML:

    ```git
    repo: hub/dev
    commits: 5
    ```

Writing one:

    class GitConfig(ConnectorConfig):
        repo: str
        commits: int = 5

    @connector("git", title="Git repository", refresh=30)
    def git(config: GitConfig) -> Panel:
        ...

Pagefellow runs it again every `refresh` seconds while a page shows it. A connector
whose data arrives by itself (a file growing, a job reporting progress) is an
async generator instead, yielding a new Panel whenever there's something new:

    @connector("metrics", title="Metrics")
    async def metrics(config: MetricsConfig) -> AsyncIterator[Panel]:
        async for change in watch(config.file):
            yield Panel(...)

Either way Pagefellow runs a block once for everyone looking at it (`pagefellow.connectors.live`).

Where connectors come from:
- a package's pyproject.toml, under the `pagefellow.connectors` entry point group (the
  built-in ones; a project can ship its own), run inside Pagefellow;
- a file in the content folder's `.connectors/`, written by an agent (or by hand):
  the same code, run in a process of its own with the packages it asks for
  (`pagefellow.connectors.scripts`).
"""

import asyncio
import inspect
import os
import typing
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from dataclasses import dataclass
from importlib.metadata import entry_points
from pathlib import Path
from typing import Annotated

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from pagefellow.views import Panel

ENTRY_POINT_GROUP = "pagefellow.connectors"


class ConnectorConfig(BaseModel):
    """Base for a connector's config: unknown keys are an error, so typos don't pass silently. A field's
    docstring (the string under it) is its description: the editor shows it while a block is written."""

    model_config = ConfigDict(extra="forbid", use_attribute_docstrings=True)


PAGE = "page"  # the JSON Schema `format` of a field that holds a page's address (`PagePath`)

PagePath = Annotated[str, Field(json_schema_extra={"format": PAGE})]
"""A page's address in a block's config, a page or a folder of pages: `.` is the page the block is on, `..` the page
it's inside (and `./day-one`, `../other` from there); anything else is from the top (`notes/fourier`). The
connector gets the address as it is now — from the top, without `/index`, after any move — and a block that
names a page is updated when the page moves, as links are (`pagefellow.connectors.places`). So a block that
shows "the pages inside this page" says `.`, or has it as its default, and keeps working wherever it goes:

    class LibraryConfig(ConnectorConfig):
        folder: PagePath = "."
        \"\"\"The pages to show: those inside this one (`.`), or another's.\"\"\"
"""


class ConfigError(Exception):
    """The block's config is wrong: shown to the reader so they can fix the page."""

    def __init__(self, message: str, problems: list[str] | None = None):
        super().__init__(message)
        self.message = message
        self.problems = problems or []


class ConnectorError(Exception):
    """The connector ran but couldn't get its data (a missing repo, a command that failed)."""


def projects_root() -> Path:
    """Files and folders a page may show: only under this folder, `PAGEFELLOW_PROJECTS` (else `~/projects`). A
    folder of projects, not the whole home folder: a block on a page that's shared shows what it reads."""
    return Path(os.environ.get("PAGEFELLOW_PROJECTS", Path.home() / "projects")).resolve()


def project_path(relative: str, key: str) -> Path:
    """A path from a block's config, refused unless it's inside the projects folder (links included)."""
    root = projects_root()
    path = (root / Path(relative).expanduser()).resolve()
    if not path.is_relative_to(root):
        raise ConfigError(f"`{key}` must be under {root}")
    return path


Once = Callable[[typing.Any], Panel]  # returns a panel each time it's run
Live = Callable[[typing.Any], AsyncIterator[Panel]]  # an async generator: yields a new panel whenever there's one
Run = Once | Live


def yields(run: Run) -> typing.TypeIs[Live]:
    """Whether `run` yields its panels as they come (an async generator function) rather than returning one."""
    return inspect.isasyncgenfunction(run)


@dataclass(frozen=True)
class Connector:
    name: str  # the fence language that embeds it
    title: str
    description: str
    config: type[ConnectorConfig]
    refresh: int | None  # seconds between runs while a page shows it; None: only on load
    run: Run

    @property
    def streams(self) -> bool:
        """Whether `run` yields panels as they come (else it returns one each time it's called)."""
        return yields(self.run)

    @property
    def live(self) -> bool:
        """Whether it yields new data by itself instead of being run again: what the reader is told. The
        same as `streams` here; a connector from a file streams either way and says which it is."""
        return self.streams

    @property
    def schema(self) -> dict[str, typing.Any]:
        """The JSON Schema of a block's config."""
        return self.config.model_json_schema()

    def __call__(self, source: str) -> Panel:
        """Run once with a block's raw config text (a live one yields its panels instead: see `first`)."""
        return self.once(self.parse(source))

    def once(self, config: typing.Any) -> Panel:
        """Run once with a parsed config: the panel it returns."""
        run = self.run
        if yields(run):
            raise TypeError(f"connector {self.name!r} is live: use `first`, or follow it with pagefellow.connectors.live")
        return run(config)

    def updates(self, config: typing.Any) -> AsyncGenerator[Panel]:
        """A live one's panels with a parsed config, as it yields them."""
        run = self.run
        if not inspect.isasyncgenfunction(run):  # this check also tells the type checker it's a generator, which can be closed
            raise TypeError(f"connector {self.name!r} isn't live: run it `once`")
        return run(config)

    async def first(self, source: str) -> Panel:
        """Run once with a block's raw config text: the panel it returns, or a live one's first."""
        if not self.streams:
            return await asyncio.to_thread(self, source)
        updates = self.updates(self.parse(source))
        try:
            return await anext(updates)
        except StopAsyncIteration:
            raise ConnectorError("It ended without any data") from None
        finally:
            await updates.aclose()

    def parse(self, source: str) -> typing.Any:
        """A block's config text as what `run` takes: its config model."""
        raw = config_data(source)
        try:
            return self.config.model_validate(raw)
        except ValidationError as error:
            problems = [f"{'.'.join(map(str, e['loc'])) or 'config'}: {e['msg']}" for e in error.errors()]
            raise ConfigError("The config doesn't fit this connector.", problems) from error


def config_data(source: str) -> dict[str, typing.Any]:
    """A block's config text as data: `key: value` lines of YAML (none is fine)."""
    try:
        raw = yaml.safe_load(source) if source.strip() else {}
    except yaml.YAMLError as error:
        raise ConfigError(f"The config isn't valid YAML: {error}") from error
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ConfigError("The config should be `key: value` lines.")
    return raw


def connector(name: str, *, title: str, description: str = "", refresh: int | None = None):
    """Make a function a connector. Its one parameter's type is its config."""

    def wrap(run: Run) -> Connector:
        params = list(inspect.signature(run).parameters)
        hints = typing.get_type_hints(run)
        config = hints.get(params[0]) if len(params) == 1 else None
        if not (isinstance(config, type) and issubclass(config, ConnectorConfig)):
            raise TypeError(f"connector {name!r}: take exactly one parameter typed as a ConnectorConfig")
        doc = description or inspect.getdoc(run) or ""
        return Connector(name, title, doc, config, refresh, run)

    return wrap


def discover() -> dict[str, Connector]:
    """Every connector installed in this environment, by name."""
    found: dict[str, Connector] = {}
    for entry in entry_points(group=ENTRY_POINT_GROUP):
        loaded = entry.load()
        if not isinstance(loaded, Connector):
            raise TypeError(f"entry point {entry.name!r} ({entry.value}) isn't a @connector")
        if loaded.name in found:
            raise ValueError(f"two connectors are named {loaded.name!r}")
        found[loaded.name] = loaded
    return found
