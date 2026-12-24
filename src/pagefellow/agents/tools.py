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

from pagefellow.agents.program import BadServer, UnknownChoice
from pagefellow.agents.schedules import BadSchedule, ScheduleNotFound
from pagefellow.agents.schemas import ScheduledTask
from pagefellow.tooling import READS, REPLACES, WRITES, agent_of, page_path, run_key_of

if TYPE_CHECKING:
    from mcp_types import ToolAnnotations

    from pagefellow.agents.runs import AgentRuns

# To a run that may only read, asking for a task that may do more (`within`).
READS_ONLY = (
    "You may only read with the person's MCP servers, so a task you set up or change may only read with them too: give"
    " `read_only` true. If it has to do more, say so in your answer: the person can switch that on (Scheduled, on the task's card)."
)
REFUSALS = (BadSchedule, ScheduleNotFound, UnknownChoice, BadServer)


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

    def known(servers: list[str] | None) -> list[str] | None:
        """The servers an agent names, refused if one isn't the person's: a name it got wrong would give the task nothing."""
        there = [server.name for server in runs.servers()]
        if servers and there and (wrong := [name for name in servers if name not in there]):
            raise BadSchedule(f"The person has no MCP server {', '.join(map(repr, wrong))}: theirs are {', '.join(map(repr, there))}")
        return servers

    def within(ctx: Context, read_only: bool) -> bool:
        """A task's `read_only`, refused if the run that asks may do less itself (`Choice.read_only`): else a mail it
        read could have it set up a run that sends one. (A run given no servers has nothing to be held to, but a helper is
        held to what the agent that asked it is.)"""
        run = runs.by_key(run_key_of(ctx))
        if not read_only and run and run.read_only and (run.lead or run.servers != ()):
            raise BadSchedule(READS_ONLY)
        return read_only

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
        servers: list[str] | None = None,
        read_only: bool = True,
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
        then, if not given). `servers`: which of the person's MCP servers each run gets, by name (their
        mail, calendar, …; the person's default's if not given, usually none): only those the task needs
        and the person agreed to. With `read_only` (unless false) it gets only those of their
        tools that read, none that send, change or delete: false only when the person wants the task to. `name`: a few words. Say back to
        the person when it comes due (`when`, `next`), where its answers will be, and what it can reach."""
        made = schedules.add(
            name,
            prompt,
            page_path(page),
            made_by=agent_of(ctx).name,
            cron=cron or None,
            at=at or None,
            timezone=timezone or None,
            choice=choice(model, effort),
            servers=known(servers),
            read_only=within(ctx, read_only),
        )
        return schedules.sent(made)

    @tool(READS)
    @refusing
    def list_scheduled_tasks() -> list[ScheduledTask]:
        """The person's scheduled tasks: what each asks, when it comes due (`when` in words, `next`
        and `last` in UTC), whether it's paused, its page, which of the person's MCP servers its runs get
        (`servers`; null: the person's default's) and whether only to read with (`read_only`), and how its
        last run went (`last_status`, and `last_thread`, its thread on the page)."""
        return [schedules.sent(task) for task in schedules.all()]

    @tool(WRITES)
    @refusing
    def change_scheduled_task(
        task: str,
        ctx: Context,
        name: str | None = None,
        prompt: str | None = None,
        page: str | None = None,
        cron: str | None = None,
        at: str | None = None,
        timezone: str | None = None,
        model: str | None = None,
        effort: str | None = None,
        paused: bool | None = None,
        servers: list[str] | None = None,
        read_only: bool | None = None,
    ) -> ScheduledTask:
        """Changes a scheduled task (`task`: its id, from list_scheduled_tasks): only what's given; a new `cron`
        or `at` replaces the other, and new `servers` the ones it had (`[]`: none), as in schedule_task;
        a task that had none of its own only reads with them, unless `read_only` is false.
        `paused`: true stops it coming due until it's resumed (false). Only when the person asks: a task's
        own run doesn't change its task."""
        within(ctx, schedules.get(task).read_only if read_only is None else read_only)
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
            servers=known(servers),
            read_only=read_only,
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
