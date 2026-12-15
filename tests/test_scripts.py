"""Connectors from files (`.connectors/`), each run in a process of its own through uv."""

import asyncio
import contextlib
import subprocess
from pathlib import Path

import pygit2
import pytest
from conftest import eventually, retrying

from pagefellow.connectors import ConfigError, ConnectorConfig, ConnectorError, connector
from pagefellow.connectors.scripts import InvalidName, ScriptConnector, ScriptConnectors, stream
from pagefellow.history import Author, History
from pagefellow.views import Note, Panel

AGENT = Author("Claude Code", agent=True)

COUNTER = '''
from pagefellow.connectors import ConnectorConfig, ConnectorError, connector
from pagefellow.views import Panel, Stat, Stats


class CounterConfig(ConnectorConfig):
    start: int = 1
    """Where it starts."""
    fail: bool = False


@connector("counter", title="Counter", refresh=1)
def counter(config: CounterConfig) -> Panel:
    """Counts, a number a second."""
    if config.fail:
        raise ConnectorError("It was told to fail")
    print("printing doesn't get in the way")
    return Panel(views=[Stats(items=[Stat(label="n", value=config.start)])])
'''

LIVE = """
import asyncio

from pagefellow.connectors import ConnectorConfig, connector


class TicksConfig(ConnectorConfig):
    count: int = 3


@connector("ticks", title="Ticks")
async def ticks(config: TicksConfig):
    for n in range(config.count):
        yield {"views": [{"kind": "note", "text": f"tick {n}"}]}  # a dict shaped like a Panel is fine
        await asyncio.sleep(0.05)
"""


@connector("echo", title="Echo")
def echo(config: ConnectorConfig) -> Panel:
    return Panel(views=[Note(text="built in")])


def run(coroutine):
    return asyncio.run(coroutine)


@pytest.fixture
def content(tmp_path: Path) -> Path:
    repo = pygit2.init_repository(str(tmp_path), initial_head="main")
    repo.config["user.name"] = "Ada"
    repo.config["user.email"] = "ada@example.com"
    return tmp_path


def folder(content: Path, **files: str) -> ScriptConnectors:
    (content / ".connectors").mkdir(exist_ok=True)
    for name, code in files.items():
        (content / ".connectors" / f"{name}.py").write_text(code)
    return ScriptConnectors(content, {"echo": echo})


async def take(updates, n: int) -> list[Panel]:
    taken = []
    async with contextlib.aclosing(updates) as stream:
        async for panel in stream:
            taken.append(panel)
            if len(taken) == n:
                break
    return taken


def runners(file: Path) -> int:
    """How many runner processes are running this file."""
    found = subprocess.run(["pgrep", "-fc", f"pagefellow.connectors.runner {file}"], check=False, capture_output=True, text=True)
    return int(found.stdout.strip() or 0)


def test_a_file_is_described_and_runs_in_its_own_process(content: Path):
    scripts = folder(content, counter=COUNTER)

    async def go():
        found = await scripts.load("counter")
        assert isinstance(found, ScriptConnector) and scripts.connectors["counter"] is found
        assert (found.title, found.description, found.refresh, found.live) == ("Counter", "Counts, a number a second.", 1, False)
        assert set(found.schema["properties"]) == {"start", "fail"}
        assert found.schema["properties"]["start"]["description"] == "Where it starts."  # shown while a block is written
        panel = await found.first("start: 7")
        assert panel.views[0].items[0].value == 7  # type: ignore[union-attr]
        # Refreshing: the same process sends a panel each second, until the block is closed.
        assert len(await take(found.run("start: 2"), 2)) == 2
        await eventually(lambda: runners(found.file) == 0)  # its process ends with the block

    run(go())


def test_config_mistakes_and_failures_explain_themselves(content: Path):
    scripts = folder(content, counter=COUNTER)

    async def go():
        found = await scripts.load("counter")
        with pytest.raises(ConfigError) as wrong:
            await found.first("starts: 3")
        assert wrong.value.problems == ["starts: Extra inputs are not permitted"]
        with pytest.raises(ConfigError, match="isn't valid YAML"):
            found.parse("start: [")  # said at once, without starting a process
        with pytest.raises(ConnectorError, match="It was told to fail"):
            await found.first("fail: true")

    run(go())


def test_a_live_file_streams_and_may_return_dicts(content: Path):
    scripts = folder(content, ticks=LIVE)

    async def go():
        found = await scripts.load("ticks")
        assert found.live
        panels = await take(found.run("count: 3"), 3)
        assert [p.views[0].text for p in panels] == ["tick 0", "tick 1", "tick 2"]  # type: ignore[union-attr]

    run(go())


@pytest.mark.parametrize(
    ("code", "problem"),
    [
        ("this isn't python", "SyntaxError"),
        ("x = 1\n", "should define one @connector function; it defines 0"),
        (COUNTER.replace('connector("counter"', 'connector("other"'), "the file's name and the connector's must match"),
        (COUNTER.replace("refresh=1)", "refresh=1)\nraise RuntimeError('boom')"), "boom"),
    ],
)
def test_a_file_that_doesnt_make_a_connector_says_why(content: Path, code: str, problem: str):
    scripts = folder(content, counter=code)
    with pytest.raises(ConnectorError, match=problem):
        run(scripts.load("counter"))
    assert "counter" not in scripts.connectors and problem in scripts.problems["counter"]


def test_without_uv_a_file_is_left_out_saying_why_and_pagefellow_goes_on(content: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("UV", str(content / "no-uv-here"))
    scripts = folder(content, counter=COUNTER)

    async def go():
        await scripts.start()  # it used to fail, and Pagefellow with it
        await scripts.stop()
        with pytest.raises(ConnectorError, match="Connector files run with uv"):
            await take(stream(content / ".connectors" / "counter.py", ""), 1)

    run(go())
    assert "counter" not in scripts.connectors and "install it, or set UV to it" in scripts.problems["counter"]


def test_writing_one_is_attributed_and_loads_it(content: Path):
    history = History(pygit2.Repository(str(content)), quiet=3600)
    changes: list[str] = []

    async def changed(name: str) -> None:
        changes.append(name)

    scripts = ScriptConnectors(content, {"echo": echo}, history, changed=changed)

    async def go():
        found = await scripts.write("counter", COUNTER, by=AGENT)
        assert found.name == "counter" and changes == ["counter"]
        assert scripts.source("counter") == COUNTER
        assert "def echo" in scripts.source("echo")  # a built-in one's module, as an example
        with pytest.raises(ConnectorError, match="built-in connector"):
            await scripts.write("echo", COUNTER, by=AGENT)
        with pytest.raises(InvalidName):
            await scripts.write("../escape", COUNTER, by=AGENT)
        with pytest.raises(ConnectorError, match="SyntaxError"):
            await scripts.write("counter", "def broken(:", by=AGENT)
        assert "counter" not in scripts.connectors and (content / ".connectors" / "counter.py").read_text() == "def broken(:\n"

    run(go())
    history.commit()
    commit = next(history.repo.walk(history.repo.head.target))
    assert commit.author.name == "Claude Code"
    assert commit.message.splitlines()[-2:] == ["Add connector counter", "Change connector counter"]


async def _title_is(scripts: ScriptConnectors, title: str) -> None:
    await eventually(lambda: scripts.connectors["counter"].title == title)


def test_files_changed_by_hand_are_picked_up(content: Path):
    changes: list[str] = []

    async def changed(name: str) -> None:
        changes.append(name)

    async def go():
        scripts = folder(content, counter=COUNTER)
        scripts.changed = changed
        await scripts.start()  # loads what's there, then watches
        try:
            assert changes == ["counter"]
            # Written again until it's heard: the watcher doesn't say when it's up.
            edit = (content / ".connectors" / "counter.py").write_text
            await retrying(lambda: edit(COUNTER.replace('title="Counter"', 'title="Count"')), _title_is(scripts, "Count"))
            (content / ".connectors" / "counter.py").unlink()
            async with asyncio.timeout(10):
                while "counter" in scripts.connectors:
                    await asyncio.sleep(0.05)
            assert set(changes) == {"counter"} and len(changes) >= 3  # each time it's heard: added once, then changed, then gone
        finally:
            await scripts.stop()

    run(go())
