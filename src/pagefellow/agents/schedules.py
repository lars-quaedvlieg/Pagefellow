"""Scheduled tasks: an ask of @agent that comes by itself, once at a set time or again and again ("every
Monday at 09:00, look through the week's changes and tidy up"; "each morning, a digest of …").

A task is a prompt, when it comes due, and the page its runs go on. Each time, Pagefellow starts a new
comment thread on that page whose first comment is the prompt (marked as the task's: `Comment.schedule`),
and runs it as an ask of the person's: the agent's answer is the reply, the thread shows in the inbox as
new, and the person goes on from it with @agent like from any answer.

- **A new conversation each time**, told what the task is, when it came due, and where its previous run
  answered (to read if it matters, not given whole). Going on from last time's conversation would grow it
  each time, and by the next day its cache has gone cold anyway.
- **When**: a cron expression (five fields) in a time zone, the machine's unless told; or one time.
  `cronsim` works out the times, summer time included, and says them in words. At most once an hour:
  each time is a whole agent run on the person's plan.
- **Missed times** (the hub was off or restarting): the task comes due once, late, and the agent is told
  so; the times missed meanwhile aren't made up for. Paused, it doesn't come due; resumed, from then on.
  A task whose previous run is still at work skips its time (and says so in `note`).
- **Kept in the state database** (`schedules`: a task follows its page when it moves, and waits in the trash
  with it when it's deleted, `trashed`: back with Undo or a restore, gone when the page goes for good), shared
  by the hubs on the same state. Only a hub that runs agents (with a
  `Worker`) makes them come due, so with one such hub on a state each time comes once.
- **Who**: the person, in the app or by asking an agent, which sets it up with Pagefellow's MCP tools
  (`pagefellow.agents.tools`). Guests can't. Each run runs with the task's model and effort if it has
  them, else the person's default at that time; and so with the person's MCP servers.
- **It only reads with those servers** unless the person says otherwise (`read_only`): nobody watches a run
  that comes by itself, and what it reads there (mail, messages) is others' words.
"""

import contextlib
import logging
import os
import secrets
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from cronsim import CronSim, CronSimError

from pagefellow.agents.program import Choice, servers_named
from pagefellow.agents.run import UNFINISHED, Run, RunNotFound, now, servers_from, servers_kept
from pagefellow.agents.schemas import Effort, ScheduledTask
from pagefellow.pages import PageNotFound

if TYPE_CHECKING:
    from pagefellow.agents.runs import AgentRuns

log = logging.getLogger(__name__)

CHANGED = ".schedules"  # what's announced when a task changes, comes due or goes (open apps fetch the list again)
EVERY_AT_LEAST = timedelta(hours=1)  # the shortest time between two runs of a task
LATE_AFTER = timedelta(minutes=5)  # a run this much after its time is late: the agent is told why
NAME_LENGTH = 80
PROMPT_LENGTH = 20_000


class ScheduleNotFound(LookupError):
    def __init__(self, task: str):
        super().__init__(f"No scheduled task '{task}'")


class BadSchedule(ValueError):
    """A task as given can't be: the message says why, for whoever gave it (the person, or an agent)."""


@dataclass(frozen=True)
class Schedule:
    id: str
    name: str
    prompt: str
    path: str  # the page each run's thread goes on
    cron: str | None  # again and again
    at: str | None  # once: a local time, minutes (2026-12-18T15:00)
    timezone: str  # what `cron` and `at` are in (IANA)
    model: str | None  # None: the person's default at each run
    effort: Effort | None
    paused: bool
    created: str
    made_by: str
    next: str | None  # when it comes due next (UTC); None: a one-time task that has run
    last: str | None = None  # when it last came due (UTC)
    last_run: str | None = None
    note: str = ""
    servers: tuple[str, ...] | None = None  # the person's MCP servers its runs get, by name (None: the person's default's)
    read_only: bool = False  # its runs may only read with them (`Choice.read_only`)

    @property
    def zone(self) -> ZoneInfo:
        return ZoneInfo(self.timezone)


COLUMNS = (
    *("id", "name", "prompt", "path", "cron", "at", "timezone", "model", "effort", "paused", "created", "made_by"),
    *("next", "last", "last_run", "note", "servers", "read_only"),
)


def _schedule_of(row: tuple[Any, ...]) -> Schedule:
    kept: dict[str, Any] = dict(zip(COLUMNS, row, strict=True))
    for flag in ("paused", "read_only"):  # sqlite keeps them as 0 and 1
        kept[flag] = bool(kept[flag])
    kept["servers"] = servers_from(kept["servers"])
    return Schedule(**kept)


def _row_of(task: Schedule) -> tuple[Any, ...]:
    return tuple(servers_kept(task.servers) if column == "servers" else getattr(task, column) for column in COLUMNS)


def _utc(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="seconds")


def machine_zone() -> str:
    """The machine's time zone, by its IANA name (`TZ`, else where /etc/localtime leads), else UTC."""
    candidates = [os.environ.get("TZ", "").removeprefix(":")]
    with contextlib.suppress(OSError):
        link = str(Path("/etc/localtime").resolve())
        candidates.append(link.split("zoneinfo/", 1)[1] if "zoneinfo/" in link else "")
    for name in candidates:
        with contextlib.suppress(ZoneInfoNotFoundError, ValueError):
            if name:
                ZoneInfo(name)
                return name
    return "UTC"


def zone_named(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise BadSchedule(f"'{name}' isn't a time zone: give an IANA name, like Europe/London or America/New_York") from None


def _times(cron: str, zone: ZoneInfo, after: datetime) -> Iterator[datetime]:
    """When a cron expression comes due after `after` (in `zone`'s time, summer time included)."""
    try:
        return CronSim(cron, after.astimezone(zone).replace(second=0, microsecond=0))
    except CronSimError as error:
        raise BadSchedule(
            f"'{cron}' isn't a cron expression ({error}): give five fields, minute hour day-of-month month weekday, like '0 9 * * 1'"
        ) from None


def _local(at: str, zone: ZoneInfo) -> datetime:
    """A one-time task's time: in `zone` unless it says its own offset."""
    try:
        moment = datetime.fromisoformat(at)
    except ValueError:
        raise BadSchedule(f"'{at}' isn't a time: give it like 2026-12-18T15:00") from None
    return moment.astimezone(zone) if moment.tzinfo else moment.replace(tzinfo=zone)


def check_when(cron: str | None, at: str | None, timezone: str, moment: datetime) -> str | None:
    """Refuses a time that can't be (`BadSchedule`); returns `at` as it's kept (local minutes), if given."""
    zone = zone_named(timezone)
    if bool(cron) == bool(at):
        raise BadSchedule("Give either `cron` (again and again) or `at` (once), not both")
    if cron:
        times = _times(cron, zone, moment)
        first = [time for _, time in zip(range(25), times, strict=False)]
        if not first:
            raise BadSchedule(f"'{cron}' never comes due")
        if any(b - a < EVERY_AT_LEAST for a, b in pairwise(first)):
            raise BadSchedule(f"'{cron}' comes due more often than once an hour: each time is a whole agent run")
        return None
    assert at
    local = _local(at, zone).replace(second=0, microsecond=0)
    if local < moment - timedelta(minutes=1):
        raise BadSchedule(f"{local:%Y-%m-%d %H:%M} ({timezone}) has passed")
    return local.replace(tzinfo=None).isoformat(timespec="minutes")


def next_due(task: Schedule, after: datetime) -> str | None:
    """When a task comes due next after `after` (UTC): a one-time task, at its time (later is never)."""
    if task.at:
        return _utc(max(_local(task.at, task.zone), after))
    assert task.cron
    return _utc(next(_times(task.cron, task.zone, after)))


def is_one_of_its_times(task: Schedule, moment: datetime) -> bool:
    """Whether a task comes due at `moment` (else it was run by hand)."""
    minute = moment.astimezone(task.zone).replace(second=0, microsecond=0)
    if task.at:
        return _local(task.at, task.zone) == minute
    assert task.cron
    return next(_times(task.cron, task.zone, minute - timedelta(minutes=1))) == minute


def in_words(task: Schedule) -> str:
    """When it comes due, in words: "At 09:00 on Monday", "Once, on Fri 18 Dec 2026 at 15:00"."""
    if task.at:
        return f"Once, on {spoken(_local(task.at, task.zone))}"
    assert task.cron
    try:
        return CronSim(task.cron, datetime.now(task.zone)).explain()
    except Exception:  # cronsim words most, not every one  # noqa: BLE001
        return f"cron {task.cron}"


def spoken(moment: datetime) -> str:
    """Fri 18 Dec 2026 at 15:00"""
    return f"{moment:%a} {moment.day} {moment:%b %Y} at {moment:%H:%M}"


@dataclass(frozen=True)
class Due:
    """A time a task came due, for its run's prompt."""

    task: Schedule
    planned: datetime  # in the task's time zone
    late: bool
    previous: Run | None  # the run of the time before
    by_hand: bool = False  # the person ran it now ("Run now"), not at one of its times


class Schedules:
    """The person's scheduled tasks; where Pagefellow runs agents, it makes them come due."""

    def __init__(self, runs: "AgentRuns"):
        self.runs = runs
        self.state = runs.state

    # ---- Reading them ------------------------------------------------------------------------------------

    def all(self) -> list[Schedule]:
        """The tasks, but not those waiting in the trash with their page (`pagefellow.state`, `trashed`)."""
        rows = self.state.rows(f"SELECT {', '.join(COLUMNS)} FROM schedules WHERE trashed IS NULL ORDER BY created, rowid")
        return [_schedule_of(row) for row in rows]

    def get(self, task: str) -> Schedule:
        rows = self.state.rows(f"SELECT {', '.join(COLUMNS)} FROM schedules WHERE id = ? AND trashed IS NULL", (task,))
        if not rows:
            raise ScheduleNotFound(task)
        return _schedule_of(rows[0])

    def sent(self, task: Schedule) -> ScheduledTask:
        """As the API and agents see it."""
        last = None
        with contextlib.suppress(RunNotFound):
            last = self.runs.get(task.last_run) if task.last_run else None
        try:
            title = self.runs.store.get(task.path).title
        except PageNotFound:
            title = task.path
        return ScheduledTask(
            id=task.id,
            name=task.name,
            prompt=task.prompt,
            page=task.path,
            page_title=title,
            cron=task.cron,
            at=task.at,
            timezone=task.timezone,
            when=in_words(task),
            model=task.model,
            effort=task.effort,
            servers=list(task.servers) if task.servers is not None else None,
            read_only=task.read_only,
            paused=task.paused,
            created=task.created,
            made_by=task.made_by,
            next=task.next,
            last=task.last,
            last_run=task.last_run,
            last_status=last.status if last else None,
            last_thread=last.thread if last else None,
            note=task.note,
        )

    # ---- The person sets them up -----------------------------------------------------------------------------

    def add(
        self,
        name: str,
        prompt: str,
        page: str,
        made_by: str,
        cron: str | None = None,
        at: str | None = None,
        timezone: str | None = None,
        choice: Choice | None = None,
        servers: Sequence[str] | None = None,
        read_only: bool = True,
    ) -> Schedule:
        moment = datetime.now(UTC)
        timezone = timezone or machine_zone()
        at = check_when(cron or None, at or None, timezone, moment)
        task = Schedule(
            id=secrets.token_hex(5),
            name=self._name(name),
            prompt=self._prompt(prompt),
            path=self.runs.store.get(page).path,
            cron=cron or None,
            at=at,
            timezone=timezone,
            model=choice.model if choice else None,
            effort=choice.effort if choice else None,
            paused=False,
            created=now(),
            made_by=made_by,
            next=None,
            servers=servers_named(servers),
            read_only=read_only,
        )
        task = replace(task, next=next_due(task, moment))
        self.state.run((f"INSERT INTO schedules ({', '.join(COLUMNS)}) VALUES ({', '.join('?' * len(COLUMNS))})", _row_of(task)))
        self.changed()
        return task

    def change(
        self,
        task_id: str,
        name: str | None = None,
        prompt: str | None = None,
        page: str | None = None,
        cron: str | None = None,
        at: str | None = None,
        timezone: str | None = None,
        choice: Choice | None = None,
        paused: bool | None = None,
        servers: Sequence[str] | None = None,
        read_only: bool | None = None,
    ) -> Schedule:
        """Changes what's given; a new `cron` or `at` replaces the other. Given a new time, or resumed, a task
        that repeats comes due from now on: the times it missed meanwhile don't come. A one-time task keeps
        its time: resumed after it, it comes due at once; once it has run, never again. Its first servers of its own are
        only to read with unless said otherwise, as a new task's (one from before tasks had their own isn't set to)."""
        task = self.get(task_id)
        moment = datetime.now(UTC)
        if read_only is None:
            read_only = task.read_only or (servers is not None and task.servers is None)
        changed = replace(
            task,
            name=self._name(name) if name is not None else task.name,
            prompt=self._prompt(prompt) if prompt is not None else task.prompt,
            path=self.runs.store.get(page).path if page is not None else task.path,
            model=choice.model if choice else task.model,
            effort=choice.effort if choice else task.effort,
            paused=task.paused if paused is None else paused,
            servers=task.servers if servers is None else servers_named(servers),
            read_only=read_only,
        )
        if cron or at or timezone:
            new_cron, new_at = (cron, None) if cron else (None, at) if at else (task.cron, task.at)
            zone = timezone or task.timezone
            changed = replace(changed, cron=new_cron, at=check_when(new_cron, new_at, zone, moment), timezone=zone, note="")
            changed = replace(changed, next=next_due(changed, moment))
        elif task.paused and not changed.paused and task.cron:
            changed = replace(changed, next=next_due(changed, moment), note="")
        sets = ", ".join(f"{column} = ?" for column in COLUMNS[1:])
        self.state.run((f"UPDATE schedules SET {sets} WHERE id = ?", (*_row_of(changed)[1:], task_id)))
        self.changed()
        return changed

    def remove(self, task_id: str) -> None:
        """It comes due no more. Its runs' threads stay: they're comments."""
        self.get(task_id)
        self.state.run(("DELETE FROM schedules WHERE id = ?", (task_id,)))
        self.changed()

    def run_now(self, task_id: str) -> Run:
        """Runs it now, whether or not it's paused; a one-time task then has run."""
        task = self.get(task_id)
        moment = datetime.now(task.zone)
        return self._come_due(task, moment, moved_on=None if task.at else task.next, moment=moment)

    @staticmethod
    def _name(name: str) -> str:
        name = " ".join(name.split())
        if not name or len(name) > NAME_LENGTH:
            raise BadSchedule(f"A task's name is 1 to {NAME_LENGTH} characters")
        return name

    @staticmethod
    def _prompt(prompt: str) -> str:
        prompt = prompt.strip()
        if not prompt or len(prompt) > PROMPT_LENGTH:
            raise BadSchedule(f"A task's prompt is 1 to {PROMPT_LENGTH} characters: what the agent does each time")
        return prompt

    # ---- Coming due (only where agents run: the worker asks) ---------------------------------------------------

    def come_due(self, moment: datetime | None = None) -> list[Run]:
        """The runs of the tasks due by `moment` (now): one each, however many times it missed."""
        moment = moment or datetime.now(UTC)
        self._skip_in_trash(moment)
        due = self.state.rows(
            f"SELECT {', '.join(COLUMNS)} FROM schedules WHERE paused = 0 AND next IS NOT NULL AND next <= ? AND trashed IS NULL",
            (_utc(moment),),
        )
        started = []
        for task in map(_schedule_of, due):
            assert task.next
            planned = datetime.fromisoformat(task.next).astimezone(task.zone)
            moved_on = next_due(task, moment) if task.cron else None
            # This time is taken first: whatever goes wrong below, it doesn't come again (a thread every few seconds).
            self.state.run(("UPDATE schedules SET next = ? WHERE id = ?", (moved_on, task.id)))
            if task.last_run and self._at_work(task.last_run):
                note = f"Skipped {spoken(planned)}: its run before was still at work"
                self.state.run(("UPDATE schedules SET note = ? WHERE id = ?", (note, task.id)))
                self.changed()
                continue
            try:
                started.append(self._come_due(task, planned, moved_on, moment))
            except Exception as error:  # its page went meanwhile, say: the task says why, and the others go on
                log.exception("Scheduled task %s couldn't come due", task.id)
                note = f"Couldn't run {spoken(planned)}: {error}"
                self.state.run(("UPDATE schedules SET note = ? WHERE id = ?", (note, task.id)))
                self.changed()
        return started

    def _skip_in_trash(self, moment: datetime) -> None:
        """A task waiting in the trash with its page doesn't come due; one that repeats moves on past its times, so
        it's back from its next time on when the page is (as when it's resumed). A one-time task keeps its time."""
        waiting = self.state.rows(
            f"SELECT {', '.join(COLUMNS)} FROM schedules WHERE trashed IS NOT NULL AND cron IS NOT NULL AND next <= ?", (_utc(moment),)
        )
        statements = [
            ("UPDATE schedules SET next = ? WHERE id = ?", (next_due(task, moment), task.id)) for task in map(_schedule_of, waiting)
        ]
        if statements:
            self.state.run(*statements)

    def _at_work(self, run_id: str) -> bool:
        with contextlib.suppress(RunNotFound):
            return self.runs.get(run_id).status in UNFINISHED
        return False

    def _come_due(self, task: Schedule, planned: datetime, moved_on: str | None, moment: datetime) -> Run:
        """Its thread, with its prompt as the person's ask, and the run that answers it, made at `moment`."""
        thread = self.runs.comments.start(task.path, task.prompt, self.runs.person, None, schedule=task.id)
        # The task's model and effort, else the person's default; and so with its servers.
        choice = self.runs.offered(task.model, task.effort) or self.runs.defaults()["person"]
        choice = self.runs.with_servers(replace(choice, servers=task.servers, read_only=task.read_only), "person")
        run = Run(
            secrets.token_hex(6),
            self.runs.store.get(task.path).path,
            thread.id,
            thread.comments[0].id,
            self.runs.person.name,
            False,
            "queued",
            _utc(moment),
            "",
            model=choice.model,
            effort=choice.effort,
            servers=choice.servers,
            read_only=choice.read_only,
            schedule=task.id,
        )
        # The run and the task's word that it planned it are kept in one go: the worker may start the run the moment it
        # exists, and `due_of` then needs the planned time (not the run's own) to tell it it runs late.
        planned_it = (
            "UPDATE schedules SET next = ?, last = ?, last_run = ?, note = '' WHERE id = ?",
            (moved_on, _utc(planned), run.id, task.id),
        )
        self.runs.add(run, planned_it)
        self.changed()
        return run

    def due_of(self, run: Run) -> Due | None:
        """The time a run's task came due, for its prompt (None: not a task's run, or the task is gone)."""
        if not run.schedule:
            return None
        try:
            task = self.get(run.schedule)
        except ScheduleNotFound:
            return None
        planned = datetime.fromisoformat(task.last).astimezone(task.zone) if task.last and task.last_run == run.id else None
        planned = planned or datetime.fromisoformat(run.created).astimezone(task.zone)
        late = datetime.fromisoformat(run.created) - planned > LATE_AFTER
        before = self.runs.select("schedule = ? AND created <= ? AND id != ?", task.id, run.created, run.id)
        return Due(task, planned, late, before[-1] if before else None, by_hand=not is_one_of_its_times(task, planned))

    def changed(self) -> None:
        self.runs.announce_soon([CHANGED])
