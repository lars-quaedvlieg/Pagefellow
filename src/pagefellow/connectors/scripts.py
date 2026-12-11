"""Connectors from files: `.connectors/<name>.py` in the content folder, each run in a process of its own.

Agents write them (the MCP server's `write_connector`), or the person does: the same code as a
built-in connector (`pagefellow.connectors`), with a PEP 723 header for the packages it needs:

    # /// script
    # dependencies = ["requests"]
    # ///
    from pagefellow.connectors import ConnectorConfig, connector
    ...

Why a process of its own (`runner.py`, started with `uv run`): a connector can use any package
without touching Pagefellow's environment (uv makes and caches an environment per set of packages);
one that hangs, crashes or eats memory takes only itself down; and changed code is simply the
next process, with no restart and no stale modules. The cost is ~0.3 s to start; a block's
process stays while the block is shown, also between refreshes.

A file is described when it appears or changes (its name, title, config schema), then offered
like any other connector, and blocks showing it start over with the new code. The files are in
the content folder's history, so every change is attributed and can be undone.
"""

import asyncio
import contextlib
import functools
import inspect
import json
import logging
import os
import re
import shutil
import signal
import sys
import tempfile
from collections import deque
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from importlib.metadata import version
from pathlib import Path
from typing import Any

from watchfiles import awatch

from pagefellow.connectors import ConfigError, Connector, ConnectorConfig, ConnectorError, config_data
from pagefellow.history import Author, History
from pagefellow.views import Panel

log = logging.getLogger(__name__)

FOLDER = ".connectors"
NAME = re.compile(r"[a-z][a-z0-9-]{0,40}")
DESCRIBE_TIMEOUT = 600.0  # the first time, uv may be installing the file's packages
LINE_LIMIT = 64 * 1024 * 1024  # one panel per line, images and all
SRC = Path(__file__).resolve().parents[2]  # where the `pagefellow` package is: the runner imports this hub's own code


class InvalidName(ValueError):
    def __init__(self, name: str):
        super().__init__(f"'{name}' can't be a connector's name: lowercase letters, digits and dashes, starting with a letter")


def uv() -> str:
    """The uv program: `UV` (which `uv run` sets), else the one on PATH, else where uv's installer puts it
    (a service's PATH often leaves that out)."""
    return os.environ.get("UV") or shutil.which("uv") or str(Path.home() / ".local" / "bin" / "uv")


HEADER = re.compile(r"^# /// script$", re.MULTILINE)  # PEP 723: the packages a file needs


def command(file: Path, action: str) -> list[str]:
    python = f"{sys.version_info.major}.{sys.version_info.minor}"
    packages = (
        ("--with-requirements", str(file)) if HEADER.search(file.read_text(encoding="utf-8")) else ()
    )  # uv refuses a file without one
    return [
        *(uv(), "run", "--no-project", "--quiet", "--python", python),
        *packages,
        *("--with", f"pydantic=={version('pydantic')}", "--with", f"pyyaml=={version('pyyaml')}"),  # what pagefellow.connectors needs
        *("python", "-m", "pagefellow.connectors.runner", str(file), action),
    ]


def environment() -> dict[str, str]:
    """Pagefellow's environment, minus its own virtualenv (the runner gets one of its own)."""
    env = {key: value for key, value in os.environ.items() if key not in ("VIRTUAL_ENV", "PYTHONPATH", "PYTHONHOME")}
    return env | {"PYTHONPATH": str(SRC)}


async def answers(file: Path, action: str, stdin: str = "") -> AsyncGenerator[dict[str, Any]]:
    """The runner's answers, as they come. Closing this ends its process (and anything it started)."""
    try:
        process = await asyncio.create_subprocess_exec(
            *command(file, action),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=environment(),
            cwd=Path.home(),  # as the guide says: relative paths in a connector start from the home folder
            start_new_session=True,  # its own process group: ended together
            limit=LINE_LIMIT,
        )
    except (FileNotFoundError, PermissionError) as error:  # no uv here: the file is left out, Pagefellow goes on
        raise ConnectorError(f"Connector files run with uv, which can't be run here ({error}): install it, or set UV to it") from None
    assert process.stdin and process.stdout and process.stderr
    errors: deque[str] = deque(maxlen=30)  # uv's own complaints (a package that won't install), the connector's prints

    async def collect(stream: asyncio.StreamReader) -> None:
        async for line in stream:
            errors.append(line.decode(errors="replace").rstrip())

    collecting = asyncio.create_task(collect(process.stderr))
    try:
        process.stdin.write(stdin.encode())
        await process.stdin.drain()
        process.stdin.close()
        answered = False
        async for line in process.stdout:
            answered = True
            yield json.loads(line)
        code = await process.wait()
        await collecting
        if code and not answered:
            raise ConnectorError(f"The connector's process ended with code {code}:\n" + "\n".join(errors))
    finally:
        if process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            await process.wait()
        collecting.cancel()


def raise_problem(problem: dict[str, Any]) -> None:
    if problem.get("config"):
        raise ConfigError(problem["message"], problem.get("problems", []))
    raise ConnectorError(problem["message"])


async def stream(file: Path, source: str) -> AsyncGenerator[Panel]:
    """A block of this file's connector: each panel as its process sends it."""
    async with contextlib.aclosing(answers(file, "run", source)) as lines:
        async for answer in lines:
            if "problem" in answer:
                raise_problem(answer["problem"])
            yield Panel.model_validate(answer["panel"])


@dataclass(frozen=True)
class ScriptConnector(Connector):
    """A connector from a file, run in a process of its own (`run` streams what it sends, refreshing
    or live alike; `live` says which it is, as the file declares)."""

    file: Path
    declared_live: bool
    config_schema: dict[str, Any]

    @property
    def live(self) -> bool:
        return self.declared_live

    @property
    def schema(self) -> dict[str, Any]:
        return self.config_schema

    def parse(self, source: str) -> str:
        config_data(source)  # not YAML at all: said at once; the rest is checked in its process
        return source


async def describe(file: Path) -> ScriptConnector:
    """The connector a file defines: run once to say what it is (raises ConnectorError if it can't)."""
    async with asyncio.timeout(DESCRIBE_TIMEOUT), contextlib.aclosing(answers(file, "describe")) as lines:
        async for answer in lines:
            if "problem" in answer:
                raise_problem(answer["problem"])
            about = answer["describe"]
            if about["name"] != file.stem:
                raise ConnectorError(
                    f"{file.name} defines a connector named {about['name']!r}: the file's name and the connector's must match"
                )
            return ScriptConnector(
                name=about["name"],
                title=about["title"],
                description=about["description"],
                config=ConnectorConfig,  # the real one lives in its process: `config_schema`
                refresh=about["refresh"],
                run=functools.partial(stream, file),
                file=file,
                declared_live=about["live"],
                config_schema=about["config"],
            )
    raise ConnectorError(f"{file.name} said nothing about itself")


class ScriptConnectors:
    """The connectors in the content folder's `.connectors/`, kept in `connectors` (Pagefellow's own
    dict, which the API, MCP server and live runs share) as their files come, change and go."""

    def __init__(
        self,
        content: Path,
        connectors: dict[str, Connector],
        history: History | None = None,
        changed: Callable[[str], Awaitable[None]] | None = None,
    ):
        self.folder = content.resolve() / FOLDER
        self.connectors = connectors
        self.builtin = {name for name, c in connectors.items() if not isinstance(c, ScriptConnector)}  # names a file can't take
        self.history = history
        self.changed = changed  # told a connector's name once it's (re)loaded or gone
        self.problems: dict[str, str] = {}  # files that don't make a connector: why
        self._texts: dict[str, bytes] = {}  # each file as it was last described
        self._locks: dict[str, asyncio.Lock] = {}
        self._task: asyncio.Task | None = None

    def file(self, name: str) -> Path:
        if not NAME.fullmatch(name):
            raise InvalidName(name)
        return self.folder / f"{name}.py"

    async def start(self) -> None:
        self.folder.mkdir(exist_ok=True)
        await asyncio.gather(*(self._load_logged(file.stem) for file in sorted(self.folder.glob("*.py"))))
        self._task = asyncio.create_task(self._watch())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    async def load(self, name: str) -> ScriptConnector | None:
        """(Re)describes `name`'s file if it changed: the connector, None if the file is gone, or
        ConnectorError saying why it doesn't load."""
        async with self._locks.setdefault(name, asyncio.Lock()):
            file = self.file(name)
            if name in self.builtin:
                raise ConnectorError(f"'{name}' is a built-in connector's name: {file.name} is left out")
            text = file.read_bytes() if file.exists() else None
            if text is not None and text == self._texts.get(name):
                if name in self.problems:
                    raise ConnectorError(self.problems[name])
                loaded = self.connectors.get(name)
                return loaded if isinstance(loaded, ScriptConnector) else None
            if text is None:
                self._texts.pop(name, None)
                self.problems.pop(name, None)
                found = self.connectors.pop(name, None)
                if found and self.changed:
                    await self.changed(name)
                return None
            self._texts[name] = text
            try:
                loaded = await describe(file)
            except (ConnectorError, ConfigError, TimeoutError) as error:
                message = "Describing it took too long" if isinstance(error, TimeoutError) else str(error)
                self.problems[name] = message
                if self.connectors.pop(name, None) and self.changed:
                    await self.changed(name)
                raise ConnectorError(message) from None
            self.problems.pop(name, None)
            self.connectors[name] = loaded
            if self.changed:
                await self.changed(name)
            return loaded

    async def _load_logged(self, name: str) -> None:
        try:
            await self.load(name)
        except (ConnectorError, InvalidName) as error:
            log.warning("connector file %s: %s", name, error)

    async def _watch(self) -> None:
        async for changes in awatch(self.folder):
            for name in sorted({Path(file).stem for _, file in changes if file.endswith(".py")}):
                await self._load_logged(name)

    async def write(self, name: str, code: str, by: Author | None = None) -> ScriptConnector:
        """Saves a connector's code (new or changed) and loads it: the connector, or ConnectorError
        saying why it doesn't load (the file is saved either way, so it can be fixed)."""
        file = self.file(name)
        if name in self.builtin:
            raise ConnectorError(f"'{name}' is a built-in connector: choose another name")
        await asyncio.to_thread(self._save, file, code, by)  # the history may commit someone else's changes first: git, off the loop
        loaded = await self.load(name)
        assert loaded
        return loaded

    def _save(self, file: Path, code: str, by: Author | None) -> None:
        existed = file.exists()
        if self.history:
            self.history.begin(by)
        self.folder.mkdir(exist_ok=True)
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=self.folder, suffix=".tmp", delete=False) as temporary:
            temporary.write(code if code.endswith("\n") else f"{code}\n")
        Path(temporary.name).replace(file)
        if self.history:
            self.history.record(f"{'Change' if existed else 'Add'} connector {file.stem}", file, by=by)

    def source(self, name: str) -> str:
        """A connector's code: its file's, or a built-in one's module."""
        if name in self.connectors and not isinstance(self.connectors[name], ScriptConnector):
            module = inspect.getmodule(self.connectors[name].run)
            assert module
            return inspect.getsource(module)
        file = self.file(name)
        if not file.exists():
            raise ConnectorError(f"No connector '{name}'")
        return file.read_text(encoding="utf-8")
