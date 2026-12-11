"""One ask of @agent: who asked what where, what its agent runs with, and how far it is.

Kept in the state database (`agent_runs`, which `pagefellow.state` makes, with or without agents), so the hubs
on the same pages see the same asks. What it's doing now is in the memory of the hub that runs it.
"""

from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any

from pagefellow.agents.program import Choice
from pagefellow.agents.schemas import Effort, Phase, Status
from pagefellow.brand import SHORT_NAME

UNFINISHED: tuple[Status, ...] = ("waiting", "cold", "queued", "running")
AT_WORK: tuple[Status, ...] = ("queued", "running")  # until it answers: a reply asking @agent on its branch reaches it (`Steer`)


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
    schedule: str | None = None  # the scheduled task it's a run of (`pagefellow.agents.schedules`)
    # What it's doing now, while it runs or goes on after its answer (`pagefellow.agents.steps.Now`; not in the database)
    phase: Phase | None = None
    since: str | None = None  # when that began
    tokens: int | None = None  # thinking: about how many tokens so far
    note: str | None = None  # its latest progress note
    more: int = 0  # other tool calls going on at the same time
    steers: tuple[Steer, ...] = ()  # the replies that reached it while it worked (`AgentRuns.steers_of`; not in its row)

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
        return Choice(self.model, self.effort) if self.model and self.effort else None

    def seen_by(self, guest: str) -> "Run":
        """As a guest may see it: their own, what it's doing; another's, only how far it is (what it does
        may name the person's files)."""
        return self if self.guest and self.asker == guest else replace(self, activity="", session=None, note=None)


COLUMNS = (
    *("id", "path", "thread", "comment", "asker", "guest", "status", "created", "activity", "session", "started", "finished"),
    *("fresh", "model", "effort", "schedule"),
)


def run_of(row: tuple[Any, ...]) -> Run:
    """A row of `agent_runs` (its `COLUMNS`)."""
    kept: dict[str, Any] = dict(zip(COLUMNS, row, strict=True))
    kept["guest"], kept["fresh"] = bool(kept["guest"]), bool(kept["fresh"])  # sqlite keeps them as 0 and 1
    return Run(**kept)


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


class RunNotFound(LookupError):
    def __init__(self, run: str):
        super().__init__(f"No agent run '{run}'")


class CantChangeRun(ValueError):
    def __init__(self, run: Run, wanted: str):
        super().__init__(f"This run is {run.status}: it can't be {wanted}")
