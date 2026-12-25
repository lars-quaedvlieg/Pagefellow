"""The program an @agent ask runs: what Pagefellow asks of it. A part that can be swapped.

Claude Code is the one Pagefellow ships with (`pagefellow.agents.claude`). Which one a hub runs is
`PAGEFELLOW_AGENT_PROGRAM`, by its name among the installed ones (`pagefellow.agents.config`); the rest of
`pagefellow.agents` knows it only as an `AgentProgram`: a test sees to that.

**What Pagefellow asks of it**, all of `AgentProgram`:

- `models`, `efforts`, `defaults`: what a person can choose to run an ask with, and what asks run with
  unless they choose (the person's, and guests'). A program with nothing to choose offers one of each,
  and needn't use them: the app always offers a model and an effort (`schemas.AgentSettings`).
- `servers`: the person's MCP servers an ask can be given besides Pagefellow's, for them to choose from
  (`Choice.servers`). A program that can't say offers none, and runs every ask with all of them. Each says which
  of its tools only read (`Server.reads`): an ask that may only read (`Choice.read_only`) gets no others.
- `command`: the command line that runs one ask: a new conversation, or one that goes on from an
  earlier one (`fork`).
- `progress`: what reads its log, a line at a time, into what the thread shows (`Progress`): its
  conversation, what it's doing (`steps`, a `pagefellow.agents.steps.Timeline`), and each turn's last message,
  which Pagefellow posts (the first one is the answer).
- `gone_cold`: whether going on with a conversation would cost much now, and why. The ask then waits,
  and the person decides: go on anyway, or start a new conversation pointed at the old one (`transcript`).
- `terminal`: the command that goes on with a conversation in a terminal, for the person to copy.
- `takes_messages`, `message`: whether it takes messages while it works, and how one is written on its
  input. Then a reply that asks @agent while an ask on its branch is at work reaches that ask's agent, at
  its next step, instead of starting a run of its own beside it; its log says when it took one in
  (`Progress.taken`), and what it said to it (`Progress.replies`, posted as its reply to that comment).
- `is_shell`, `job_output`: which of its processes only run a command for it (Pagefellow shows what they
  run), and where a job it left running in the background writes its output (Pagefellow shows the end).

Only `name`, the choices, `command` and `progress` are needed; the rest has a default that does without.

A program that takes paths out of its log (Claude Code's does, for `transcript` and `job_output`) must
keep them to its own folders, and say None for anything else. Its log is what the agent wrote, and text
in a page can steer that: otherwise a page could point Pagefellow at any file of the person's.

**What Pagefellow does for every program:** notes the asks and who may make them, decides what each runs
with and goes on from, and writes its prompt with what it hasn't seen of the thread (`pagefellow.agents.runs`,
`pagefellow.agents.prompts`); starts it where it outlives Pagefellow (`pagefellow.agents.launcher`: a systemd unit each),
follows its log, posts its messages at the end of their branch, stops it, picks it up again after a
restart (`pagefellow.agents.worker`); lists what its unit runs (`pagefellow.agents.processes`); prunes old logs.

**What Pagefellow counts on**, from the command:

- It reads its prompt on stdin, and writes its log on stdout, a line at a time (Pagefellow reads whole
  lines); if it stops before answering, the last line it wrote on stderr says why. One that
  `takes_messages` reads its stdin as it comes: its prompt as the first message, then any others, until
  its stdin ends (Pagefellow ends it once it has answered, with no message on its way to it).
- Nobody watches it: it mustn't stop to ask anything (permissions included).
- It may work with the MCP servers it's given (`servers`): Pagefellow's is how it changes pages.
- Going on from a conversation (`fork`) leaves that one as it was: each answer stays a snapshot of its
  branch, and asks side by side never write into one conversation. Pagefellow names each new conversation
  (`session`, a UUID); a program that names its own says so in its log (`Progress.session`).
- It may stay up after its answer (a job it left running in the background) and take another turn:
  each turn's last message is posted. The run is over when its process is.

Another one, Codex say, or a loop over a model's API, is a class and a line in a package's `pyproject.toml`:

    class Codex(AgentProgram):
        name = "Codex"
        models = {"gpt-5.5-codex": "GPT-5.5 Codex"}
        efforts = ("low", "medium", "high")
        defaults = {"person": Choice("gpt-5.5-codex", "high"), "guest": Choice("gpt-5.5-codex", "low")}

        def command(self, *, name, session, fork, choice, servers, instructions, offered=()):
            return ["codex", "exec", "--json", ...]  # its prompt on stdin, a JSON event a line on stdout

        def progress(self):
            return CodexLog()  # a `Progress` that reads those events

    [project.entry-points."pagefellow.agent_programs"]
    codex = "my_package:Codex"          # then: PAGEFELLOW_AGENT_PROGRAM=codex
"""

import re
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import ClassVar, Literal

from pagefellow.agents.schemas import Effort
from pagefellow.agents.steps import Timeline

__all__ = ["AgentProgram", "Asker", "BadServer", "Choice", "Progress", "Server", "UnknownChoice"]

Asker = Literal["person", "guest", "helper"]  # helper: another agent asked it (@agent in its comment)


# One of a program's names for an MCP server: what `Choice.servers` holds (no commas or line breaks: some
# programs take a list of them in one argument).
SERVER_NAME = re.compile(r"[^\s,][^,\x00-\x1f]{0,199}")


@dataclass(frozen=True)
class Choice:
    """What an ask runs with: one of the program's models, one of its efforts (`AgentProgram.choice`), and which
    of the person's MCP servers it gets besides Pagefellow's (`servers`, by name: `AgentProgram.servers`; None:
    all of them, as every ask did until 2026-12-16), and whether it may only read with them (`read_only`: only the
    tools they say read; Pagefellow's own aren't limited)."""

    model: str
    effort: Effort
    servers: tuple[str, ...] | None = None
    read_only: bool = False


@dataclass(frozen=True)
class Server:
    """One of the person's MCP servers an ask may be given (`AgentProgram.servers`)."""

    name: str  # the program's name for it, what `Choice.servers` holds: e.g. "garmin", "claude.ai Gmail"
    label: str  # for the person: e.g. "Garmin", "Gmail"
    where: str = ""  # where it's set up, in a few words ("claude.ai", "this machine"; "": not said)
    status: str = ""  # what the program last said of it: "connected", "needs-auth", "failed", "offline" (its machine), … ("": not said)
    reads: tuple[str, ...] = ()  # its tools that only read, as the server itself says (MCP's `readOnlyHint`)
    others: tuple[str, ...] = ()  # its other tools: they change something, or it doesn't say
    machine: str = ""  # the other machine it runs on, which has to be on for it to connect ("": this one, or not said)


class UnknownChoice(ValueError):
    def __init__(self, model: str, effort: str, program: "AgentProgram"):
        super().__init__(
            f"An agent can't run with model '{model}' and effort '{effort}':"
            f" the models are {', '.join(program.models)}; the efforts {', '.join(program.efforts)}"
        )


class BadServer(ValueError):
    def __init__(self, name: str):
        super().__init__(f"'{name[:200]}' isn't an MCP server's name (one line, no commas)")


def servers_named(servers: Sequence[str] | None) -> tuple[str, ...] | None:
    """MCP servers by name, as a `Choice` holds them (None: not said). A name the program doesn't list (yet) is
    kept: it may come; one that can't be a name, BadServer."""
    if servers is None:
        return None
    if bad := next((name for name in servers if not SERVER_NAME.fullmatch(name)), None):
        raise BadServer(bad)
    return tuple(sorted(set(servers)))


@dataclass(frozen=True)
class Window:
    """One of the plan's usage limits: how much of it is used (1.0: all), when it resets (Unix time, s), and
    whether it's reached (then a run stops until it resets)."""

    name: str  # e.g. "5-hour"
    used: float
    resets: float
    reached: bool = False


@dataclass
class Progress:
    """What a run's log has said so far. Pagefellow gives it each line as the log grows (`read`), and takes
    the turns' messages from `results` as they come; for a past run, it reads the whole log for `steps`."""

    session: str | None = None  # its conversation, once the log says (else the one Pagefellow named): later asks go on from it
    activity: str = ""  # what its turn is doing now, in a few words ("" between turns; Pagefellow says "Starting" until then)
    results: list[tuple[str, bool]] = field(default_factory=list)  # turns' last messages, not yet posted: (text, failed)
    taken: list[str] = field(default_factory=list)  # the messages it has taken in, by id (`AgentProgram.message`), in order
    replies: list[tuple[str, str]] = field(
        default_factory=list
    )  # what it said to a message it took in while it worked, not yet posted: (id, text)
    steps: Timeline = field(default_factory=Timeline)  # every step on a clock, and what it's doing now
    # The plan's usage limits as its log last gave them (empty: it doesn't say), and, while one is reached,
    # when it resets (Unix time, s): a turn that then fails was stopped by it, and goes on once it resets.
    limits: tuple[Window, ...] = ()
    limited: float | None = None

    def read(self, line: str) -> bool:
        """Takes in one whole line of the log; true if what's shown changed (a turn's message, what it's doing)."""
        raise NotImplementedError

    def waiting_for(self) -> str:
        """What it still waits for once it has answered ("Still running: the deploy"), or "": the thread says so."""
        return ""

    def idle(self) -> bool:
        """Whether nothing goes on: no turn, and no job it left running. Once it has answered, its input then
        ends (`Worker._close_input`); until then a reply on its branch reaches it."""
        return not self.steps.turn and not self.waiting_for()


class AgentProgram(ABC):
    """What Pagefellow asks of the program an @agent ask runs."""

    # The same for every instance: a subclass sets them in its body.
    name: ClassVar[str]  # what it's called, as agents are told of an earlier conversation ("Claude Code")
    models: ClassVar[Mapping[str, str]]  # what a person can choose to run an ask with: id → label, most capable first
    efforts: ClassVar[Sequence[Effort]]  # … and how hard it works at it, least first
    defaults: ClassVar[Mapping[Asker, Choice]]  # what asks run with unless the asker chooses: the person's, and guests'
    # What goes on with a conversation in a terminal on this machine, `{session}` where its id goes (None: nothing does)
    terminal: ClassVar[str | None] = None
    # Whether it takes messages while it works (`message`): its stdin is then followed as it grows
    takes_messages: ClassVar[bool] = False

    @abstractmethod
    def command(
        self,
        *,
        name: str,
        session: str,
        fork: str | None,
        choice: Choice | None,
        servers: dict[str, dict],
        instructions: str,
        offered: Sequence[Server] = (),
    ) -> list[str]:
        """The command line that runs one ask (its prompt comes on stdin). `name`: what to call the
        conversation, where the program lists them. `session`: a new id for it (a UUID). `fork`: the
        conversation it goes on from (None: a new one), which stays as it is. `choice`: what the asker
        chose, or what an earlier answer ran with (None: asked before that could be chosen; the program's
        own setting); of the person's MCP servers, it gets only those `choice.servers` names (None: all of
        them), and with `choice.read_only` only their tools known to read (`Server.reads`): any other is refused.
        `servers`: MCP servers besides the person's own, which it always gets (`{"pagefellow": {"type":
        "http", "url": …, "headers": …}}`). `instructions`: how being asked in a comment works, after its own
        instructions. `offered`: the person's servers, as the program last listed them (`servers`; ()
        if it never did)."""

    @abstractmethod
    def progress(self) -> Progress:
        """A new run's `Progress`, to read its log with."""

    def message(self, text: str, uuid: str) -> str:
        """One message, as a line of its input (no line break in it): its prompt (the first), or what someone
        wrote in the thread while it works. `uuid`: what its log gives back when it takes the message in
        (`Progress.taken`). Only for a program that `takes_messages`."""
        raise NotImplementedError

    def gone_cold(self, session: str) -> str | None:
        """If going on with a conversation would cost much now (a cache gone cold, say), why, in a
        sentence for the thread: the ask then waits for the person. None: it goes on."""
        return None

    def transcript(self, session: str) -> Path | None:
        """Where a conversation is kept, for a new one started afresh from it to look in, if it needs to.
        `session` comes from the log: only a file in the program's own folders."""
        return None

    def is_shell(self, args: Sequence[str]) -> bool:
        """Whether a process (its command line) is a shell the program runs one of its commands in: the
        processes Pagefellow lists are what that shell runs."""
        return False

    def job_output(self, file: str) -> Path | None:
        """The file a job it left running in the background writes to, as its log names it (`Step.output`),
        if it's in the program's own folders: Pagefellow shows its end. None: not to be read (anything else,
        since the log names what the agent wrote)."""
        return None

    def servers(self) -> list[Server]:
        """The person's MCP servers an ask can be given besides Pagefellow's, for them to choose from (`Choice.servers`
        names them; `command` gives an ask only those). It may take a while: the hub that runs agents asks every few
        hours, in the background, and keeps the answer (`AgentRuns.servers`). An error if it couldn't say this time
        (asked again a few minutes later). A program that never lists any: there's nothing to choose."""
        return []

    # ---- What Pagefellow does with that ----------------------------------------------------------------------

    def choice(self, model: str, effort: str, servers: Sequence[str] | None = None, read_only: bool = False) -> Choice:
        """What an ask runs with, if the program offers it; UnknownChoice if not. `servers`: `servers_named`."""
        offered = next((each for each in self.efforts if each == effort), None)
        if model not in self.models or offered is None:
            raise UnknownChoice(model, effort, self)
        return Choice(model, offered, servers_named(servers), read_only)

    def read_log(self, file: Path) -> Timeline:
        """A past run's steps, from its whole log."""
        progress = self.progress()
        if file.exists():
            with file.open(encoding="utf-8", errors="replace") as f:
                for line in f:
                    progress.read(line)
        return progress.steps
