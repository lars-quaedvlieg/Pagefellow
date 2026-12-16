"""What every feature's MCP tools share (`pagefellow.mcp_server` builds the server): how a tool says what it
does to the page (`READS`, `WRITES`, `REPLACES`), the stores' refusals passed on to the agent, who's calling,
and how a page an agent changed is told back."""

import functools
import inspect
from collections.abc import Callable
from typing import Any

from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import BaseModel

from pagefellow.brand import AGENT_HEADER, RUN_HEADER
from pagefellow.comments import AmbiguousQuote, QuoteNotFound, ThreadNotFound, UnknownParent
from pagefellow.connectors import ConfigError, ConnectorError
from pagefellow.connectors.scripts import InvalidName
from pagefellow.files import FileTooBig, NotAnImage
from pagefellow.history import Author
from pagefellow.history.versions import VersionNotFound
from pagefellow.pages import AlreadyExists, EditConflict, InvalidPath, Page, PageNotFound
from pagefellow.sources import InvalidSource, LookupFailed, SourceNotFound

# How a feature adds its tools: `tool(READS)` is a decorator that registers the function under it.
Tool = Callable[[ToolAnnotations], Callable[[Callable], Callable]]


READS = ToolAnnotations(read_only_hint=True, destructive_hint=False, open_world_hint=False)


WRITES = ToolAnnotations(read_only_hint=False, destructive_hint=False, open_world_hint=False)


REPLACES = ToolAnnotations(read_only_hint=False, destructive_hint=True, open_world_hint=False)


# What the stores refuse with a message meant for whoever asked: passed on to the agent as is.
REFUSALS = (
    PageNotFound,
    InvalidPath,
    AlreadyExists,
    QuoteNotFound,
    ThreadNotFound,
    UnknownParent,
    AmbiguousQuote,
    VersionNotFound,
    ConnectorError,
    InvalidName,
    FileTooBig,
    NotAnImage,
    SourceNotFound,
    InvalidSource,
    LookupFailed,
)


def explained(tool: Callable) -> Callable:
    """The tool, with the stores' refusals passed to the agent as tool errors it can act on
    (anything else would reach it only as "Error executing tool")."""

    def explain(error: Exception) -> ToolError:
        if isinstance(error, EditConflict):
            return ToolError(f"'{error.current.path}' changed since you read it (now version {error.current.version}): read it again")
        if isinstance(error, ConfigError):
            return ToolError("\n".join([error.message, *error.problems]))
        return ToolError(str(error))

    if inspect.iscoroutinefunction(tool):

        @functools.wraps(tool)
        async def run_async(*args: Any, **kwargs: Any) -> Any:
            try:
                return await tool(*args, **kwargs)
            except (*REFUSALS, EditConflict, ConfigError) as error:
                raise explain(error) from error

        return run_async

    @functools.wraps(tool)
    def run(*args: Any, **kwargs: Any) -> Any:
        try:
            return tool(*args, **kwargs)
        except (*REFUSALS, EditConflict, ConfigError) as error:
            raise explain(error) from error

    return run


def agent_of(ctx: Context) -> Author:
    """Who's calling, for comments and the history."""
    headers = ctx.headers or {}
    name = headers.get(AGENT_HEADER.lower(), "").strip()
    if not name:
        params = ctx.session.client_params
        given = params.client_info.name if params and params.client_info else ""
        name = given.replace("-", " ").replace("_", " ").strip().title()  # claude-code → Claude Code
    return Author(name or "An agent", agent=True)


def run_key_of(ctx: Context) -> str:
    """The key an @agent run's agent comes with (`RUN_HEADER`): what it writes is known to be its run's ("" if none)."""
    return (ctx.headers or {}).get(RUN_HEADER.lower(), "").strip()


def page_path(path: str) -> str:
    """Forgiving about how agents write paths: `/notes/fourier.md` is `notes/fourier`."""
    return path.strip().strip("/").removesuffix(".md")


class Written(BaseModel):
    """A page after a change: `version` is what write_page needs next."""

    path: str
    title: str
    version: str
    note: str | None = None  # something it should know: it went somewhere else than asked, and why


def written(page: Page, note: str | None = None) -> Written:
    return Written(path=page.path, title=page.title, version=page.version, note=note)


def unlocked(page: Page) -> Page:
    """The page, if agents may change it."""
    if page.locked:
        raise ToolError(f"'{page.path}' is locked: agents can read it, not change it. Propose the change with suggest_edit instead.")
    return page
