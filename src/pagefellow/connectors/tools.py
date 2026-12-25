"""The MCP tools for connectors (`pagefellow.connectors`): listing, trying, reading and writing them. Added to the
server by `pagefellow.mcp_server.build`."""

import asyncio
import inspect
from collections.abc import Callable
from pathlib import Path
from typing import Any

from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import BaseModel

from pagefellow import views
from pagefellow.connectors import Connector
from pagefellow.connectors.places import placed
from pagefellow.connectors.scripts import ScriptConnector, ScriptConnectors
from pagefellow.tooling import READS, REPLACES, Tool, agent_of
from pagefellow.views import Panel


class ConnectorEntry(BaseModel):
    name: str  # the fence language that embeds it
    title: str
    description: str
    live: bool  # sends new data by itself
    config: dict[str, Any]  # JSON Schema of the YAML in its fence
    written: bool  # a file in Pagefellow (`.connectors/<name>.py`): read_connector, then write_connector to change it
    problem: str | None = None  # its file doesn't make a connector (yet): why


TRY_TIMEOUT = 120.0  # seconds try_connector waits for a first panel


GUIDE = Path(__file__).parent / "guide.md"


def guide() -> str:
    """How to write a connector, and every view, from Pagefellow's code (so it's never out of date)."""
    return f"{GUIDE.read_text(encoding='utf-8')}\n```python\n{inspect.getsource(views)}```\n"


def entry(c: Connector) -> ConnectorEntry:
    written = isinstance(c, ScriptConnector)
    return ConnectorEntry(name=c.name, title=c.title, description=c.description, live=c.live, config=c.schema, written=written)


def add_tools(tool: Tool, connectors: dict[str, Connector], scripts: ScriptConnectors | None, where: Callable[[str], str]) -> None:
    @tool(READS)
    def list_connectors() -> list[ConnectorEntry]:
        """The connectors a page can embed: a fenced block named after one, its YAML config inside,
        shows its data. Also connector files that don't load yet, with why."""
        broken = [
            ConnectorEntry(name=name, title="", description="", live=False, config={}, written=True, problem=problem)
            for name, problem in (scripts.problems.items() if scripts else [])
        ]
        return [entry(c) for c in connectors.values()] + broken

    @tool(READS)
    async def try_connector(name: str, config: str = "", page: str | None = None) -> Panel:
        """Runs a connector once with a block's YAML config, as a page would: what it would show
        (a live one's first data), or what's wrong with the config. `page`: the page the block would be
        on, for a config that names pages from it (`.` is that page, `..` the one it's inside)."""
        if name not in connectors:
            why = scripts.problems.get(name) if scripts else None
            raise ToolError(f"'{name}' doesn't load: {why}" if why else f"No connector '{name}'; list_connectors has them all")
        try:
            async with asyncio.timeout(TRY_TIMEOUT):
                source = await asyncio.to_thread(placed, config, connectors[name].schema, page, where)  # may wait for a move
                return await connectors[name].first(source)
        except TimeoutError:
            raise ToolError(f"It showed nothing within {TRY_TIMEOUT:.0f} s") from None

    @tool(READS)
    def connector_guide() -> str:
        """How to write a connector: the file, its config, live data, packages, errors, how to check
        it, and every view it can show (from Pagefellow's code). Read it before write_connector."""
        return guide()

    @tool(READS)
    def read_connector(name: str) -> str:
        """A connector's Python code: one written in Pagefellow (to change it with write_connector),
        or a built-in one (as an example)."""
        if not scripts:
            raise ToolError("Connector files aren't available here")
        return scripts.source(name)

    @tool(REPLACES)
    async def write_connector(name: str, code: str, ctx: Context) -> ConnectorEntry:
        """Adds a connector, or replaces a written one's code: `code` is a Python file defining one
        @connector named `name` (see connector_guide), with a PEP 723 header for the packages it
        needs. It's saved and checked at once (installing its packages the first time can take a
        minute); an error says what to fix. Pages showing it start over with the new code. Then
        try_connector, and embed it in a page as a fenced block named `name`."""
        if not scripts:
            raise ToolError("Connector files aren't available here")
        return entry(await scripts.write(name, code, by=agent_of(ctx)))
