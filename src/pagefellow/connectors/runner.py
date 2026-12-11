"""Runs a connector file in a process of its own, for Pagefellow: `python -m pagefellow.connectors.runner <file> describe|run`.

Pagefellow starts it with `uv run`, in an environment with the packages the file asks for (its
PEP 723 header) plus pydantic and PyYAML, and Pagefellow's code on PYTHONPATH (`scripts.py`). It
answers in JSON, one object per line on stdout; anything the connector prints goes to stderr.

- `describe`: {"describe": {"name", "title", "description", "refresh", "live", "config"}}
- `run`, with the block's config text on stdin: {"panel": …} for each update — once, again every
  `refresh` seconds, or as a live connector yields them — and {"problem": {"message", "problems",
  "config"}} when the config is wrong or the data can't be had; then it ends.
"""

import asyncio
import importlib.util
import json
import os
import sys
import time
import traceback
from pathlib import Path
from typing import Any, TextIO

from pydantic import ValidationError

from pagefellow.connectors import ConfigError, Connector, ConnectorError
from pagefellow.views import Panel


def load(file: Path) -> Connector:
    """The one connector a file defines."""
    spec = importlib.util.spec_from_file_location(f"pagefellow_connector_{file.stem.replace('-', '_')}", file)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    found = [value for value in vars(module).values() if isinstance(value, Connector)]
    if len(found) != 1:
        raise ConnectorError(f"{file.name} should define one @connector function; it defines {len(found)}")
    return found[0]


def panel_of(result: Any) -> Panel:
    """What `run` gave, as a Panel (a dict of the same shape is fine too)."""
    if isinstance(result, Panel):
        return result
    try:
        return Panel.model_validate(result)
    except ValidationError as error:
        problems = "\n".join(f"- {'.'.join(map(str, e['loc'])) or 'panel'}: {e['msg']}" for e in error.errors()[:20])
        raise ConnectorError(f"What the connector returned isn't a Panel:\n{problems}") from None


class Answers:
    def __init__(self, out: TextIO):
        self.out = out

    def send(self, **message: Any) -> None:
        self.out.write(json.dumps(message, default=str) + "\n")
        self.out.flush()

    def panel(self, result: Any) -> None:
        self.send(panel=panel_of(result).model_dump(mode="json"))

    def problem(self, message: str, problems: list[str] | None = None, config: bool = False) -> None:
        self.send(problem={"message": message, "problems": problems or [], "config": config})


async def follow(connector: Connector, config: Any, answers: Answers) -> None:
    async for panel in connector.updates(config):
        answers.panel(panel)


def run(connector: Connector, source: str, answers: Answers) -> None:
    try:
        config = connector.parse(source)
    except ConfigError as error:
        return answers.problem(error.message, error.problems, config=True)
    if connector.streams:
        return asyncio.run(follow(connector, config, answers))
    while True:
        answers.panel(connector.once(config))
        if not connector.refresh:
            return None
        time.sleep(connector.refresh)


def main(file: str, command: str) -> int:
    # The answers keep stdout to themselves: the connector's prints (and its child processes') go to stderr.
    answers = Answers(os.fdopen(os.dup(sys.stdout.fileno()), "w"))
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    sys.stdout = sys.stderr
    try:
        connector = load(Path(file))
        if command == "describe":
            answers.send(
                describe={
                    "name": connector.name,
                    "title": connector.title,
                    "description": connector.description,
                    "refresh": connector.refresh,
                    "live": connector.live,
                    "config": connector.schema,
                }
            )
        else:
            run(connector, sys.stdin.read(), answers)
    except ConnectorError as error:
        answers.problem(str(error))
    except Exception as error:  # noqa: BLE001  # someone's connector: whatever it raises shows on its block
        trace = traceback.format_exc(limit=-4)
        answers.problem(f"The connector failed: {error!r}\n{trace}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:3]))
