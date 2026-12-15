"""The MCP tools for a page's versions (`pagefellow.history`), added to the server by `pagefellow.mcp_server.build`."""

import difflib
from typing import Literal

from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import BaseModel

from pagefellow.history.versions import NOW, PageVersions
from pagefellow.pages import PageStore
from pagefellow.tooling import READS, WRITES, Tool, Written, agent_of, page_path, unlocked, written


class VersionEntry(BaseModel):
    version: str  # for read_page_version and restore_page_version
    at: str
    author: str
    agent: bool  # made by an agent
    change: Literal["created", "edited", "moved"]
    moved_from: str | None = None


class PageHistory(BaseModel):
    path: str
    unrecorded: bool  # changed since the newest version (recorded after a minute of quiet); version `now` shows the page as it is
    versions: list[VersionEntry]  # newest first


def unified_diff(before: str | None, after: str, path: str, version: str) -> str:
    """What a change did, as a unified diff ("" when it changed nothing)."""
    lines = difflib.unified_diff(
        (before or "").splitlines(keepends=True),
        after.splitlines(keepends=True),
        fromfile=f"{path} (before)" if before is not None else "/dev/null",
        tofile=f"{path} ({version})",
    )
    return "".join(lines)


def add_tools(tool: Tool, store: PageStore, versions: PageVersions) -> None:
    @tool(READS)
    def page_history(path: str, limit: int = 30) -> PageHistory:
        """A page's versions, newest first: when, by whom (agents marked) and what kind of change.
        Look at one with read_page_version; go back to one with restore_page_version."""
        page = store.get(page_path(path))
        listed = versions.list(page.path)
        return PageHistory(
            path=page.path,
            unrecorded=listed.pending,
            versions=[
                VersionEntry(
                    version=v.id[:12],
                    at=v.at.isoformat(timespec="seconds"),
                    author=v.author.name,
                    agent=v.author.agent,
                    change=v.change,
                    moved_from=v.moved_from.removesuffix(".md") if v.moved_from else None,
                )
                for v in listed.versions[:limit]
            ],
        )

    @tool(READS)
    def read_page_version(path: str, version: str, diff: bool = False, against: str | None = None) -> str:
        """A version of a page (`version` from page_history; `now` is the page as it is, with
        changes not yet recorded): its Markdown, or with `diff` what that change did — a unified
        diff against the version before it, or against the version `against` (any two compared)."""
        page = store.get(page_path(path))
        text = versions.text(page.path, version, against)
        if diff:
            same = "The two versions have the same text." if against else "This version changed nothing in the text."
            return unified_diff(text.previous, text.content, page.path, version) or same
        return f"path: {page.path}\nversion: {version}\n\n{text.content}"

    @tool(WRITES)
    def restore_page_version(path: str, version: str, ctx: Context) -> Written:
        """Puts a page back to the text of an earlier version (from page_history). That's a new change
        on top, recorded under your name, so it can be undone the same way."""
        if version == NOW:
            raise ToolError("`now` is the page as it is; restore one of the versions from page_history")
        unlocked(store.get(page_path(path)))
        page = versions.restore(page_path(path), version, by=agent_of(ctx))
        return written(store.follow_title(page.path, by=agent_of(ctx)))
