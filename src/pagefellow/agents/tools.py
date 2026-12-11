"""The agents' own tools on Pagefellow's MCP server: scheduled tasks (`pagefellow.agents.schedules`), so the
person can ask an agent in words ("every Monday at 9, look through the week's changes and tidy up") and it
sets the task up; and how much of the plan's usage limits is used, for an agent that asks other agents. Only
on a hub with agents: without, nothing would run them."""

import functools
import time
from collections.abc import Callable
from datetime import datetime
from typing import TYPE_CHECKING, Any

from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError

from pagefellow.agents.program import UnknownChoice
from pagefellow.agents.schedules import BadSchedule, ScheduleNotFound
from pagefellow.agents.schemas import ScheduledTask
from pagefellow.mcp_server import READS, REPLACES, WRITES, agent_of, page_path

if TYPE_CHECKING:
    from mcp_types import ToolAnnotations

    from pagefellow.agents.runs import AgentRuns

REFUSALS = (BadSchedule, ScheduleNotFound, UnknownChoice)


def refusing(tool: Callable) -> Callable:
    """The tool, with what the schedules refuse passed to the agent as a tool error it can act on."""

    @functools.wraps(tool)
    def run(*args: Any, **kwargs: Any) -> Any:
        try:
            return tool(*args, **kwargs)
        except REFUSALS as error:
            raise ToolError(str(error)) from error

    return run


def add_tools(tool: "Callable[[ToolAnnotations], Callable[[Callable], Callable]]", runs: "AgentRuns") -> None:
    schedules = runs.schedules

    def choice(model: str, effort: str):
        if not model and not effort:
            return None
        default = runs.defaults()["person"]
        return runs.program.choice(model or default.model, effort or default.effort)

    @tool(WRITES)
    @refusing
    def schedule_task(
        name: str,
        prompt: str,
        page: str,
        ctx: Context,
        cron: str = "",
        at: str = "",
        timezone: str = "",
        model: str = "",
        effort: str = "",
    ) -> ScheduledTask:
        """Sets up a scheduled task: an agent run that comes by itself, again and again (`cron`) or
        once (`at`). Use it when the person asks for something done later or regularly: a daily digest,
        a weekly tidy-up, a reminder on Friday.

        Each time it comes due, Pagefellow starts a new comment thread on `page` (a new one each time)
        whose first comment is `prompt`, and an agent answers it there, in a new conversation. That run is
        told when it came due, and when and in which thread the previous run answered, so "since the
        previous run" needs no more. Otherwise it knows only the prompt: write it to stand alone (what to
        do, what to look at, what to report). The answer shows in the person's inbox.

        `cron`: five fields, minute hour day-of-month month weekday, e.g. `0 9 * * 1` (Mondays at
        09:00), `30 7 * * 1-5` (weekdays at 07:30), `0 8 1 * *` (the 1st of each month); at most once
        an hour. `at`: a local time, e.g. `2026-12-18T15:00`. `timezone`: an IANA name (the
        machine's if not given). `model` and `effort`: what each run runs with (the person's default
        then, if not given). `name`: a few words. Say back to the person when it comes due (`when`,
        `next`) and where its answers will be."""
        made = schedules.add(
            name,
            prompt,
            page_path(page),
            made_by=agent_of(ctx).name,
            cron=cron or None,
            at=at or None,
            timezone=timezone or None,
            choice=choice(model, effort),
        )
        return schedules.sent(made)

    @tool(READS)
    @refusing
    def list_scheduled_tasks() -> list[ScheduledTask]:
        """The person's scheduled tasks: what each asks, when it comes due (`when` in words, `next`
        and `last` in UTC), whether it's paused, its page, and how its last run went (`last_status`,
        and `last_thread`, its thread on the page)."""
        return [schedules.sent(task) for task in schedules.all()]

    @tool(WRITES)
    @refusing
    def change_scheduled_task(
        task: str,
        name: str | None = None,
        prompt: str | None = None,
        page: str | None = None,
        cron: str | None = None,
        at: str | None = None,
        timezone: str | None = None,
        model: str | None = None,
        effort: str | None = None,
        paused: bool | None = None,
    ) -> ScheduledTask:
        """Changes a scheduled task (`task`: its id, from list_scheduled_tasks): only what's given; a new `cron`
        or `at` replaces the other (as in schedule_task). `paused`: true stops it coming due until it's
        resumed (false). Only when the person asks: a task's own run doesn't change its task."""
        changed = schedules.change(
            task,
            name=name,
            prompt=prompt,
            page=page_path(page) if page else None,
            cron=cron or None,
            at=at or None,
            timezone=timezone or None,
            choice=choice(model or "", effort or ""),
            paused=paused,
        )
        return schedules.sent(changed)

    @tool(REPLACES)
    @refusing
    def delete_scheduled_task(task: str) -> str:
        """Deletes a scheduled task (`task`: its id, from list_scheduled_tasks): it comes due no more. The
        threads of its past runs stay. Only when the person asks; to stop it for a while, pause it."""
        name = schedules.get(task).name
        schedules.remove(task)
        return f"Deleted the scheduled task '{name}'"

    @tool(READS)
    def usage_limits() -> str:
        """How much of the plan's usage limits is used, and when each resets, as the latest agent run reported
        it. Look before asking many other agents (@agent in a comment), or starting other big work: when a limit is reached, every run
        stops until it resets (then goes on by itself, if the person lets it)."""
        windows, seen = runs.usage()
        if not windows or seen is None:
            return "Not known yet: no agent run has reported the plan's usage limits."
        at = lambda t: datetime.fromtimestamp(t).astimezone().strftime("%a %H:%M")
        lines = [
            f"- {w.name} limit: {w.used:.0%} used{' (reached)' if w.reached else ''}, resets {at(w.resets)}"
            f" (in {max(0, (w.resets - time.time()) / 3600):.1f} h)"
            for w in windows
        ]
        ago = max(0, (time.time() - seen) / 60)
        return f"As of {ago:.0f} min ago (local time {at(time.time())}):\n" + "\n".join(lines)
