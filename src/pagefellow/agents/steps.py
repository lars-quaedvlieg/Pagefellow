"""What Pagefellow shows of what an @agent run did and when: its steps on a clock, its notes between them,
and what it's doing now, since when (the API's `RunSteps`, a run's `phase` and `since`).

The program that runs the ask fills a `Timeline` as its log is read (`pagefellow.agents.program.Progress`):
Pagefellow draws it, keeps nothing of it (the log is the record), and reads it again from the log for a
past run. As it is here, it's a run that says nothing but its answers.
"""

from dataclasses import dataclass, field

from pagefellow.agents.schemas import Phase, StepKind


def short(text: object, limit: int = 100) -> str:
    line = " ".join(str(text).split())
    return line if len(line) <= limit else line[: limit - 1] + "…"


def whole(text: str, limit: int) -> str:
    """What the agent wrote, as it wrote it (its lines too): cut only past `limit`, which a progress note
    hardly ever reaches."""
    text = text.strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


@dataclass
class Step:
    id: str
    kind: StepKind
    label: str
    start: float  # Unix time, s
    end: float | None = None  # None: still going
    parent: str | None = None  # a helper's step: the call that started the helper
    tokens: int | None = None  # a think: about how many tokens
    output: str | None = None  # a job in the background: the file its output goes to (`AgentProgram.job_output`)
    writing: float | None = None  # a call of the main agent: how long its model wrote it, s (just before `start`)
    failed: bool = False  # a call whose result was an error


@dataclass
class Note:
    """What the agent wrote between steps: how it's getting on (its last one in a turn is its answer). Or, with a
    `sender`, a message another agent sent it (Claude Code's `SendMessage`), which its next notes answer: such a
    message, and what it says back, aren't posted in the thread, so its steps are where they show."""

    at: float
    text: str
    parent: str | None = None
    writing: float | None = None  # the main agent's: how long its model wrote it, s (just before `at`)
    sender: str | None = None  # a message it got: who from (that agent's session, as it's named)


@dataclass
class Now:
    """What the agent is doing now, since when."""

    phase: Phase
    since: float
    label: str  # the step, in words ("Thinking", "Running: …")
    tokens: int | None = None  # thinking: about how many tokens so far
    note: str | None = None  # its latest progress note this turn
    more: int = 0  # other tool calls going on at the same time


@dataclass
class Timeline:
    """A run's steps, as far as its log has been read."""

    steps: dict[str, Step] = field(default_factory=dict)  # in the order they started
    notes: list[Note] = field(default_factory=list)
    began: float | None = None
    last: float | None = None  # the latest time the log gave
    turn: bool = False  # a turn of the main agent is going on (between its start and its last message)

    def now(self) -> Now | None:
        """What the main agent is doing now (None: nothing, or nothing it says: the run shows its `activity`)."""
        return None

    def running(self) -> list[Step]:
        """The steps still going: tool calls (shell commands most of all) and jobs in the background."""
        return [s for s in self.steps.values() if s.end is None]
