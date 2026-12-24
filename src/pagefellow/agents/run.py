"""One ask of @agent: who asked what where, what its agent runs with, and how far it is.

Kept in the state database (`agent_runs`, which `pagefellow.state` makes, with or without agents), so the hubs
on the same state see the same asks. What it's doing now is in the memory of the hub that runs it.
"""

import json
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any

from pagefellow.agents.program import Choice
from pagefellow.agents.schemas import Effort, Phase, Status
from pagefellow.brand import NAME, SHORT_NAME

UNFINISHED: tuple[Status, ...] = ("waiting", "cold", "limited", "queued", "running")
OVER: tuple[Status, ...] = ("answered", "failed", "stopped", "declined")  # a helper's: what came of it goes to its lead
AT_WORK: tuple[Status, ...] = ("queued", "running")  # until it answers: a reply asking @agent on its branch reaches it (`Steer`)
# Where a reply asking @agent on its branch reaches it: at work, or answered while its program goes on (a job it left
# running) and its input is still open (`listens`). One agent per branch: such a reply is its, not a run of its own.
REACHABLE = f"(status IN ({', '.join(f"'{s}'" for s in AT_WORK)}) OR (status = 'answered' AND listens = 1))"

SESSION_RUN = " · "  # in a session's name, before its run (`session_name`)


def session_name(where: str, run_id: str) -> str:
    """The name its program's session gets (Claude Code's `--name`): where it was asked, and its run. Other sessions
    see it (`ListAgents`), and a message it sends carries it, so its steps can say which run's agent sent it
    (`run_of_session`). Until 2026-12-12 it was the page's alone, the same for every agent asked there: the person
    saw "From another agent (Pagefellow: Home)" and couldn't tell which."""
    return f"{NAME}: {where}{SESSION_RUN}{run_id}"


def run_of_session(name: str) -> str | None:
    """The run a session's name says it is (`session_name`); None: no run's (a terminal's, an older run's)."""
    if not name.startswith(f"{NAME}: ") or SESSION_RUN not in name:
        return None
    return name.rsplit(SESSION_RUN, 1)[1].strip() or None


@dataclass(frozen=True)
class Steer:
    """A reply asking @agent while an ask on its branch was at work: a message to that ask's agent
    (`agent_steers`), which takes it in at its next step."""

    comment: str
    taken: str | None = None  # when its agent took it in (None: not yet, or never, if it ended first)


@dataclass(frozen=True)
class Run:
    id: str
    path: str  # the page
    thread: str
    comment: str  # the comment that asked
    asker: str  # the person's name, or the guest's email
    guest: bool
    status: Status
    created: str
    activity: str = ""  # what it's doing, why it failed, or (answered) that what it went on with was stopped
    session: str | None = None  # its conversation (the agent program's): a later ask in the thread goes on from it
    started: str | None = None
    finished: str | None = None
    fresh: bool = False  # a new conversation, pointed at the thread's earlier one (chosen when it went cold)
    model: str | None = None  # what it runs with (None: asked before that could be chosen: the program's own setting)
    effort: Effort | None = None
    servers: tuple[str, ...] | None = None  # the person's MCP servers it gets (None: asked before they could be chosen: all)
    read_only: bool = False  # it may only read with those (`Choice.read_only`)
    schedule: str | None = None  # the scheduled task it's a run of (`pagefellow.agents.schedules`)
    lead: str | None = None  # a helper's: the run whose agent asked it (@agent in its comment)
    told: str | None = None  # a helper's: when what came of it went to its lead
    resumes: str | None = None  # stopped by the plan's usage limit (`limited`): when that resets
    carry_on: bool = False  # the usage limit cut it off: it goes on from its own conversation so far
    listens: bool = False  # its input is open (its program takes messages): until it has answered and nothing goes on
    # What it's doing now, while it runs or goes on after its answer (`pagefellow.agents.steps.Now`; not in the database)
    phase: Phase | None = None
    since: str | None = None  # when that began
    tokens: int | None = None  # thinking: about how many tokens so far
    note: str | None = None  # its latest progress note
    more: int = 0  # other tool calls going on at the same time
    steers: tuple[Steer, ...] = ()  # the replies that reached it while it worked (`AgentRuns.steers_of`; not in its row)
    helpers: int = 0  # how many helpers it asked (`AgentRuns.with_steers`; not in its row)

    @property
    def unit(self) -> str:
        """The systemd unit its agent runs in."""
        return f"{SHORT_NAME}-agent-{self.id}"

    @property
    def goes_on(self) -> bool:
        """It has answered, and its agent is still at it: a job it left running, or the turn it takes
        once that's done. (Only the hub that runs it knows.)"""
        return self.status == "answered" and self.phase is not None

    @property
    def choice(self) -> Choice | None:
        """What it runs with, if that's known (whether the program still offers it: `AgentProgram.choice`)."""
        return Choice(self.model, self.effort, self.servers, self.read_only) if self.model and self.effort else None

    def seen_by(self, guest: str) -> "Run":
        """As a guest may see it: their own, what it's doing; another's, only how far it is (what it does
        may name the person's files). Never which of the person's MCP servers it got: not theirs to know."""
        if self.guest and self.asker == guest:
            return replace(self, servers=None, read_only=False)
        return replace(self, activity="", session=None, note=None, servers=None, read_only=False)


COLUMNS = (
    *("id", "path", "thread", "comment", "asker", "guest", "status", "created", "activity", "session", "started", "finished"),
    *("fresh", "model", "effort", "servers", "read_only", "schedule", "lead", "told", "resumes", "carry_on", "listens"),
)


def run_of(row: tuple[Any, ...]) -> Run:
    """A row of `agent_runs` (its `COLUMNS`)."""
    kept: dict[str, Any] = dict(zip(COLUMNS, row, strict=True))
    for flag in ("guest", "fresh", "read_only", "carry_on", "listens"):  # sqlite keeps them as 0 and 1
        kept[flag] = bool(kept[flag])
    kept["servers"] = servers_from(kept["servers"])
    return Run(**kept)


def row_of(run: Run) -> tuple[Any, ...]:
    """A run as a row of `agent_runs` (its `COLUMNS`)."""
    return tuple(servers_kept(run.servers) if column == "servers" else getattr(run, column) for column in COLUMNS)


def servers_kept(servers: tuple[str, ...] | None) -> str | None:
    """MCP servers by name, as a column keeps them: a JSON list (NULL: not said)."""
    return None if servers is None else json.dumps(list(servers))


def servers_from(kept: str | None) -> tuple[str, ...] | None:
    try:
        found = json.loads(kept) if kept else None
    except ValueError:
        return None
    return tuple(str(name) for name in found) if isinstance(found, list) else None


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


class RunNotFound(LookupError):
    def __init__(self, run: str):
        super().__init__(f"No agent run '{run}'")


class CantChangeRun(ValueError):
    def __init__(self, run: Run, wanted: str):
        super().__init__(f"This run is {run.status}: it can't be {wanted}")
