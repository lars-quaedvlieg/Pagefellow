"""What the API says of @agent: what comments asked and how far each ask is, what agents run with, and
what one did and is doing.

A thread's `runs` and the choice sent with a comment are in `pagefellow.schemas`' threads, so those read the same
from a hub with agents and one without; the rest goes out through `pagefellow.agents.routes`.
"""

from typing import Literal

from pydantic import BaseModel

Effort = Literal["low", "medium", "high", "xhigh", "max"]

# waiting: for the person's OK (a guest's ask); cold: for the person to choose, its conversation's
# cache having expired (resume it or start afresh); queued: until Pagefellow takes it on; answered: its
# reply is in the thread (with a `phase`, its agent goes on all the same: a job it left running, or the
# turn it takes after that); stopped: by the person; declined: the person said no; limited: the plan's
# usage limit stopped it, until that resets (`resumes`), when it goes on by itself (unless the person turned that off)
Status = Literal["waiting", "cold", "limited", "queued", "running", "answered", "failed", "stopped", "declined"]

Phase = Literal["thinking", "writing", "tool", "waiting"]  # waiting: on a job it left running
StepKind = Literal["thinking", "model", "writing", "shell", "web", "pages", "files", "helper", "background", "other"]


class AgentChoice(BaseModel):
    """What an @agent ask runs with: Claude Code's model (`claude --model`) and effort (`--effort`), and which of the
    person's MCP servers it gets besides Pagefellow's."""

    model: str  # one of AgentSettings.models
    effort: Effort
    # By name (`AgentServer.name`): the ask gets only those. None: not said (an ask then gets what the one it follows
    # got, or the asker's default; a run: asked before servers could be chosen, it got all of them).
    servers: list[str] | None = None
    read_only: bool = False  # with those servers it may only read: only the tools they say do


class AgentServer(BaseModel):
    """One of the person's MCP servers an ask may be given (`pagefellow.agents.program.Server`)."""

    name: str  # the agent program's name for it, what `AgentChoice.servers` holds: e.g. "claude.ai Gmail"
    label: str  # for the person: e.g. "Gmail"
    where: str  # where it's set up: "claude.ai", "this machine" ("": not said)
    status: str  # what the program last said of it: "connected", "needs-auth", "failed", "offline" (its machine), … ("": not said)
    machine: str  # the other machine it runs on, which has to be on for it to connect ("": this one, or not said)


class AgentModel(BaseModel):
    id: str  # e.g. claude-opus-5-6
    label: str  # e.g. Opus 5.6


class AgentDefaults(BaseModel):
    """What asks run with unless the asker chooses: the person's, and guests'."""

    person: AgentChoice
    guest: AgentChoice


class AgentSettingsChange(AgentDefaults):
    """What the person sets: the defaults, and (not given: as they are) what helpers run with (the agents an
    agent asks), and whether a run the plan's usage limit stopped goes on by itself once it resets."""

    helper: AgentChoice | None = None
    after_limit: bool | None = None


class AgentSettings(AgentDefaults):
    helper: AgentChoice  # what helpers run with: the agents an agent asks with @agent in its comments
    after_limit: bool  # a run the plan's usage limit stopped goes on by itself once it resets
    models: list[AgentModel]  # what may be chosen, most capable first
    efforts: list[Effort]  # least first
    servers: list[AgentServer] = []  # the person's MCP servers an ask may be given (none: nothing to choose; asks get all)
    servers_listed: str | None = None  # when the agent program last listed them (UTC; None: never)
    terminal: str | None  # the command that goes on with a conversation in a terminal, `{session}` where its id goes
    # A reply asking @agent while an ask on its branch is at work reaches that ask's agent (False: it starts a run beside it)
    steers: bool = False


class AgentSteer(BaseModel):
    """A reply asking @agent that reached an ask's agent while it worked, instead of starting a run of its own."""

    comment: str
    taken: str | None  # when the agent took it in, at its next step (None: not yet; or never, if it ended first)


class AgentRun(BaseModel):
    """An @agent in one of a thread's comments, and how far its agent has got (`pagefellow.agents.run`)."""

    id: str
    comment: str  # the comment that asked
    asker: str  # the person's name, or the guest's email
    guest: bool
    status: Status
    activity: str  # what it's doing, why it failed, why it waits (cold), or that what it went on with was stopped (answered)
    fresh: bool  # a new conversation, pointed at the thread's earlier one (chosen when that went cold)
    model: str | None  # what it runs with (None: asked before that could be chosen: Claude Code's own setting)
    effort: Effort | None
    servers: list[str] | None = None  # the person's MCP servers it gets (None: asked before they could be chosen: all)
    read_only: bool = False  # it may only read with them
    schedule: str | None = None  # the scheduled task it's a run of
    lead: str | None = None  # a helper's: the run whose agent asked it (@agent in its comment)
    resumes: str | None = None  # limited: when the plan's usage limit resets
    session: str | None  # its conversation, as the agent program knows it (`AgentSettings.terminal` goes on with it)
    created: str
    started: str | None
    finished: str | None
    # What it's doing now, while it runs or goes on after its answer (`pagefellow.agents.steps.Now`): the clock goes from `since`
    phase: Phase | None = None
    since: str | None = None
    tokens: int | None = None  # thinking: about how many tokens so far
    note: str | None = None  # its latest progress note
    more: int | None = None  # other tool calls going on at the same time
    steers: list[AgentSteer] = []  # the replies that reached it while it worked
    listens: bool = False  # a reply asking @agent on its branch reaches it: at work, or answered while it goes on (one agent per branch)
    helpers: int = 0  # how many helpers its agent asked (@agent in its comments): `/agent-runs/{run}/helpers` lists them


class UsageWindow(BaseModel):
    """One of the plan's usage limits, as the agent program last said (`pagefellow.agents.program.Window`)."""

    name: str  # e.g. "5-hour"
    used: float  # of the limit: 1.0 is all of it
    resets: str  # when (UTC)
    reached: bool


class AgentHelper(BaseModel):
    """A helper an agent asked (@agent in its comment), where it was asked, and how far it is."""

    page: str
    page_title: str
    thread: str
    run: "AgentRun"


class AgentAsk(BaseModel):
    """An ask that moved on, as it is now, and where it is: what open pages are told (`schemas.ContentChange`)."""

    page: str
    thread: str
    run: AgentRun


class RunStep(BaseModel):
    id: str
    kind: StepKind
    label: str  # what it is, in words
    start: float  # Unix time, s
    end: float | None  # None: still going
    parent: str | None  # a helper's step: the step (call) that started the helper
    tokens: int | None  # a think: about how many tokens
    writing: float | None = None  # a call of the main agent: how long its model wrote it, s (just before `start`)
    failed: bool = False  # a call whose result was an error


class NoteSender(BaseModel):
    """The run whose agent sent a message (its session's name says, `run.run_of_session`): where it was asked."""

    run: str
    path: str  # its page
    thread: str
    title: str  # its page's
    ask: str  # what it was asked (its comment; "" if that's gone)


class RunNote(BaseModel):
    """What the agent wrote between its steps: how it's getting on (a turn's last is its answer)."""

    at: float
    text: str
    parent: str | None
    writing: float | None = None  # the main agent's: how long its model wrote it, s (just before `at`)
    sender: str | None = None  # a message another agent sent it (its session's name), which its next notes answer
    sent_by: NoteSender | None = None  # the run that sender is, where its name says (else: a terminal's, an older run's)


class RunSteps(BaseModel):
    """An @agent run's steps on a clock, from its log (`pagefellow.agents.steps`)."""

    began: float | None  # Unix time, s
    last: float | None  # the latest time its log gave
    steps: list[RunStep]  # in the order they started
    notes: list[RunNote]


class RunProcess(BaseModel):
    """A program one of the agent's commands runs, with everything it started (`pagefellow.agents.processes`)."""

    pid: int
    command: str
    seconds: float  # running for
    cpu: float  # % of one core, now, added up over its processes
    memory: int  # bytes, added up
    count: int = 1  # its processes
    left: bool = False  # left running by a command that has ended


class RunJob(BaseModel):
    label: str
    seconds: float  # running for
    output: str | None  # the end of its output (None: not to be read)


class RunNow(BaseModel):
    """What a running agent's unit is running now (`pagefellow.agents.processes`), and its jobs in the background."""

    processes: list[RunProcess]
    jobs: list[RunJob]


class ScheduledTask(BaseModel):
    """An ask of @agent that comes by itself, once or again and again (`pagefellow.agents.schedules`)."""

    id: str
    name: str
    prompt: str  # what the agent is asked each time: the first comment of each run's thread
    page: str  # where each run's thread goes
    page_title: str
    cron: str | None  # again and again: minute hour day-of-month month weekday
    at: str | None  # once: a local time, e.g. 2026-12-18T15:00
    timezone: str  # what `cron` and `at` are in (IANA)
    when: str  # the two in words, e.g. "At 09:00 on Monday"
    model: str | None  # what each run runs with (None: the person's default then)
    effort: Effort | None
    servers: list[str] | None  # the person's MCP servers each run gets, by name (None: the person's default's then)
    read_only: bool  # each run may only read with them
    paused: bool
    created: str
    made_by: str  # the person's name, or an agent's
    next: str | None  # when it comes due next (UTC; None: a one-time task that has run)
    last: str | None  # when it last came due (UTC)
    last_run: str | None  # that run: its status and thread
    last_status: Status | None
    last_thread: str | None
    note: str  # e.g. a time it skipped, its previous run still at work


class NewScheduledTask(BaseModel):
    name: str
    prompt: str
    page: str
    cron: str | None = None  # either this
    at: str | None = None  # or this
    timezone: str | None = None  # the machine's if not given
    agent: AgentChoice | None = None  # its model and effort: the person's default at each run if not given
    servers: list[str] | None = None  # the person's MCP servers it gets, by name: the person's default's at each run if not given
    read_only: bool = True  # it may only read with them, unless the person says otherwise: nobody watches its runs


class ScheduledTaskChange(BaseModel):
    """What changes; what isn't given stays. A new `cron` or `at` replaces the other."""

    name: str | None = None
    prompt: str | None = None
    page: str | None = None
    cron: str | None = None
    at: str | None = None
    timezone: str | None = None
    agent: AgentChoice | None = None  # its model and effort
    servers: list[str] | None = None
    read_only: bool | None = None
    paused: bool | None = None
