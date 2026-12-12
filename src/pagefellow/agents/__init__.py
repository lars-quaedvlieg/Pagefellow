"""Agents in Pagefellow: `@agent` in a comment asks one, which answers in the thread. An optional part.

This module is all the rest of Pagefellow knows of it: `Agents`, what Pagefellow asks of its agents. As it is
here, that's a hub without any: `@agent` is just text, nothing runs, its routes aren't there.
`pagefellow.agents.runs.AgentRuns` is the one with agents. Only what puts Pagefellow together (`pagefellow.app`) reaches
past this module, to pick one by how Pagefellow is set up (`pagefellow.agents.config`): a test sees to that.

Pagefellow's MCP server isn't part of it: that's how an agent, started anywhere, works with the pages.
"""

from collections.abc import Callable
from contextlib import AbstractContextManager, nullcontext
from typing import TYPE_CHECKING

from pagefellow.agents.schemas import AgentAsk, AgentChoice, AgentRun, Effort

if TYPE_CHECKING:
    from fastapi import FastAPI

    from pagefellow.comments import Origin

__all__ = ["CHANGED", "AgentAsk", "AgentChoice", "AgentRun", "Agents", "Effort", "NotAnAnswer"]

CHANGED = ".agent:"  # what's announced (+ its id) when an ask moves on (`ContentWatcher.announce`)


class NotAnAnswer(ValueError):
    def __init__(self, page: str, thread: str, comment: str):
        super().__init__(f"Comment '{comment}' in thread '{thread}' on '{page}' isn't an agent's answer with a conversation to go on from")


class Agents:
    """What Pagefellow asks of its agents; as it is, a hub without any."""

    on = False  # comments can ask @agent: the app offers it (`schemas.Me.agents`)

    def mount(self, app: "FastAPI", *, guests: bool = False) -> None:
        """Adds its routes under /api to Pagefellow's app, or the guests' ones to the guests' app. Before
        the API's own: the last of those takes every path."""

    def add_tools(self, tool: Callable) -> None:
        """Adds the agents' own tools to Pagefellow's MCP server, each with `tool(annotations)` (scheduled
        tasks: `pagefellow.agents.tools`). A hub without agents has none: nothing would run what they set up."""

    def start(self) -> None:
        """Pagefellow has started."""

    async def stop_working(self) -> None:
        """Pagefellow is stopping."""

    def asked_on(self, page: str, seen_by: str | None = None) -> dict[str, list[AgentRun]]:
        """What the comments on a page asked, by thread, oldest first; as a guest may see it (`seen_by`: their email)."""
        return {}

    def moved_on(self, news: list[str], seen_by: str | None = None) -> list[AgentAsk]:
        """The asks among what's announced (`CHANGED`), each as it is now; as a guest may see it (`seen_by`)."""
        return []

    def ran_with(self, run: str) -> AgentChoice | None:
        """What the agent of an ask ran with, if that's known."""
        return None

    def asking_with(self, comment: str, choice: AgentChoice | None) -> AbstractContextManager[None]:
        """While comment `comment` is posted: if it asks @agent, the agent runs with `choice` (None: what
        the answer it follows ran with, or the asker's default)."""
        return nullcontext()

    def to_approve(self, comment: str) -> AbstractContextManager[None]:
        """While comment `comment` is posted: if it asks @agent, the ask waits for the person's OK, as a guest's
        may. For an ask made for them rather than typed: one heard in a recording (`pagefellow.recordings`)."""
        return nullcontext()

    def asked_by(self, key: str) -> AbstractContextManager[None]:
        """While an agent's comment is posted through Pagefellow's MCP server: `key`, the key it came with
        (its run's, if Pagefellow runs it), so a comment of one that asks @agent asks another (here nothing does)."""
        return nullcontext()

    def origin_of(self, page: str, thread: str, comment: str) -> "Origin":
        """An agent's answer, for a new thread to go on from; NotAnAnswer if it isn't one (here nothing is)."""
        raise NotAnAnswer(page, thread, comment)
