"""Claude Code's log (stream-json, a JSON object a line), read into what Pagefellow shows of a run: its
conversation, each turn's last message, what it's doing now, and every step on a clock (`ClaudeLog`).

Every step on a clock: the model thinking (each think says how long it took), the wait for the model
before it (the conversation sent, read, its first token), each tool call from its start to its result
(and how long the model wrote it), a helper agent's steps under the call that started it, jobs left
running in the background; the agent's own progress notes between them (and how long each took to
write); and what it's doing now, since when. `Steps.take` reads one event at a time, so a run being followed is read as it grows, and
a past run's log is read whole when someone asks for its steps.

The times are Claude Code's own (`timestamp` on messages, `written_at` on the rest). A think's text
isn't in the log, only how long it took and about how many tokens it was.
"""

import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from pagefellow.agents.program import Progress, Window
from pagefellow.agents.schemas import StepKind
from pagefellow.agents.steps import Note, Now, Step, Timeline, short, whole
from pagefellow.brand import SHORT_NAME

NOTE_CHARS = 4000  # a note whole (the app shows its first lines, and all of it on a click); a runaway one cut
WINDOWS = {
    "five_hour": "5-hour",
    "seven_day": "7-day",
    "seven_day_opus": "7-day Opus",
    "seven_day_sonnet": "7-day Sonnet",
}  # its names, in words


def doing(tool: str, given: dict) -> str:
    """What a tool call is, in a few words, for the thread while the agent works."""
    name = lambda key: Path(str(given.get(key, ""))).name
    match tool:
        case "Bash":
            return short(f"Running: {given.get('description') or given.get('command', '')}")
        case "Read":
            return f"Reading {name('file_path')}"
        case "Edit" | "Write" | "NotebookEdit":
            return f"Editing {name('file_path') or name('notebook_path')}"
        case "Grep":
            return short(f"Searching files: {given.get('pattern', '')}")
        case "Glob":
            return short(f"Finding files: {given.get('pattern', '')}")
        case "WebSearch":
            return short(f"Searching the web: {given.get('query', '')}")
        case "WebFetch":
            return short(f"Reading {given.get('url', 'a web page')}")
        case "Task" | "Agent":
            return short(f"Asking a helper: {given.get('description', '')}")
        case "TodoWrite":
            return "Planning"
        case "ToolSearch":
            return "Loading tools"
        case "Skill":
            return short(f"Using the {given.get('skill') or 'a'} skill")
        case "SendMessage":  # to another Claude session: its name says its run, if it's an agent's (`session_name`)
            return short(f"Messaging {given.get('to') or 'another session'}")
    if tool.startswith("mcp__"):
        _, server, action = [*tool.split("__", 2), "", ""][:3]
        what = action.replace("_", " ").capitalize()
        target = given.get("path") or given.get("page") or given.get("name") or ""
        return short(f"{what} {target}".strip() if server == SHORT_NAME else f"{what} ({server})")
    return short(f"Using {tool}")


def kind_of(tool: str) -> StepKind:
    if tool == "Bash":
        return "shell"
    if tool in ("WebSearch", "WebFetch"):
        return "web"
    if tool in ("Task", "Agent"):
        return "helper"
    if tool.startswith(f"mcp__{SHORT_NAME}__"):
        return "pages"
    if tool in ("Read", "Edit", "Write", "NotebookEdit", "Grep", "Glob"):
        return "files"
    return "other"


def _time(event: dict) -> float | None:
    stamp = event.get("timestamp") or event.get("written_at")
    if not isinstance(stamp, str):
        return None
    try:
        return datetime.fromisoformat(stamp).timestamp()
    except ValueError:
        return None


@dataclass
class Steps(Timeline):
    """Claude Code's events, an event at a time (`take`), as steps on a clock."""

    model_since: float | None = None  # when the main agent's model last started on its next block
    thinking: bool = False  # the main agent is thinking now (its thinking tokens are coming)
    tokens: int = 0  # the current think's tokens, so far
    turn_notes: int = 0  # where this turn's notes start

    def take(self, event: dict) -> bool:
        """Reads one event; true if what it's doing now changed (not a think's token count)."""
        at = _time(event)
        if at is not None:
            self.began = self.began if self.began is not None else at
            self.last = max(self.last or at, at)
        kind, subtype = event.get("type"), event.get("subtype")
        if kind == "system" and subtype == "thinking_tokens":
            self.tokens = int(event.get("estimated_tokens") or 0)
            if self.thinking:
                return False
            self.thinking = True
            return True
        if kind == "system" and subtype == "init":
            self._turn_starts(at)
            return True
        if kind == "system" and subtype == "task_started" and event.get("is_backgrounded"):
            self._background(str(event.get("task_id")), short(event.get("description") or "a job", 80), at, None)
            return True
        if kind == "system" and subtype == "task_notification":
            step = self.steps.get(f"job:{event.get('task_id')}")
            if step and step.end is None:
                step.end = at or self.last
                step.output = step.output or event.get("output_file") or None
                return True
            return False
        if kind == "assistant" and at is not None:
            return self._assistant(event, at)
        if kind == "user" and (message := peer_message(event)):
            sender, said = message
            got = at if at is not None else self.last or 0.0
            self.notes.append(Note(got, whole(said, NOTE_CHARS), None, None, sender))
            self.model_since = max(self.model_since or got, got)  # what it writes next it wrote after it got this
            return True
        if kind == "user" and at is not None:
            return self._results(event, at)
        if kind == "result":
            was = self.turn
            self.turn = self.thinking = False
            self.model_since = None
            self.turn_notes = len(self.notes)
            return was
        return False

    def _turn_starts(self, at: float | None) -> None:
        self.turn, self.thinking, self.tokens = True, False, 0
        self.model_since = at if at is not None else self.last
        self.turn_notes = len(self.notes)

    def _assistant(self, event: dict, at: float) -> bool:
        parent = event.get("parent_tool_use_id")
        main = parent is None
        if main and not self.turn:
            self._turn_starts(at)
        for block in (event.get("message") or {}).get("content") or []:
            if not isinstance(block, dict):
                continue
            match block.get("type"):
                case "thinking":
                    took = event.get("thinking_duration_ms")
                    start = at - took / 1000 if isinstance(took, int | float) else (self.model_since if main else None) or at
                    if main and self.model_since is not None and start > self.model_since:
                        # From asking the model (a tool's result, the turn's start) to its first token.
                        self._add(Step(f"model:{len(self.steps)}", "model", "Waiting for the model", self.model_since, start))
                    tokens = self.tokens if main and self.tokens else None
                    self._add(Step(f"think:{len(self.steps)}", "thinking", "Thinking", start, at, parent, tokens))
                    if main:
                        self.thinking, self.tokens, self.model_since = False, 0, at
                case "text":
                    text = str(block.get("text") or "").strip()
                    wrote = self._wrote(at) if main else None
                    if text:
                        self.notes.append(Note(at, whole(text, NOTE_CHARS), parent, wrote))
                case "tool_use":
                    tool, given = str(block.get("name", "")), block.get("input") or {}
                    label = doing(tool, given if isinstance(given, dict) else {})
                    wrote = self._wrote(at) if main else None
                    self._add(Step(str(block.get("id")), kind_of(tool), label, at, None, parent, writing=wrote))
        return main

    def _wrote(self, at: float) -> float | None:
        """How long the main agent's model wrote the block that ends `at` (since it last went back to it)."""
        took = max(0.0, at - self.model_since) if self.model_since is not None else None
        self.model_since, self.thinking = at, False
        return took

    def _results(self, event: dict, at: float) -> bool:
        content = (event.get("message") or {}).get("content")
        changed = False
        for block in content if isinstance(content, list) else []:
            if not (isinstance(block, dict) and block.get("type") == "tool_result"):
                continue
            step = self.steps.get(str(block.get("tool_use_id")))
            if step is None or step.end is not None:
                continue
            step.end = at
            step.failed = block.get("is_error") is True
            changed = changed or step.parent is None
            done = event.get("tool_use_result")
            if isinstance(done, dict) and done.get("backgroundTaskId"):  # it goes on in the background from here
                label = step.label.removeprefix("Running: ")
                self._background(str(done["backgroundTaskId"]), label, at, done.get("backgroundOutputPath"))
        if changed and not any(s.end is None and s.parent is None and s.kind != "background" for s in self.steps.values()):
            self.model_since = at  # every call it made has answered: back to the model
        return changed

    def _background(self, task: str, label: str, at: float | None, output: object) -> None:
        step = self.steps.get(f"job:{task}")
        if step is None:
            self._add(Step(f"job:{task}", "background", label, at if at is not None else self.last or 0.0, None, None))
            step = self.steps[f"job:{task}"]
        if isinstance(output, str) and output:
            step.output = output

    def _add(self, step: Step) -> None:
        self.steps[step.id] = step

    # ---- Reading them ----------------------------------------------------------------------------

    def now(self) -> Now | None:
        """What the main agent is doing now (None: nothing, between turns with no job left running)."""
        notes = [n.text for n in self.notes[self.turn_notes :] if n.parent is None and n.sender is None]  # its own
        note = notes[-1] if notes else None
        if self.turn:
            calls = [s for s in self.steps.values() if s.end is None and s.parent is None and s.kind != "background"]
            if calls:
                first = min(calls, key=lambda s: s.start)
                return Now("tool", first.start, first.label, note=note, more=len(calls) - 1)
            since = self.model_since if self.model_since is not None else self.last or 0.0
            if self.thinking:
                return Now("thinking", since, "Thinking", self.tokens or None, note)
            if self._after_think(since):  # its think is done: it writes what comes of it
                return Now("writing", since, "Writing", None, note)
            return Now("thinking", since, "Thinking", None, note)  # its model is on it (a think's tokens come soon)
        jobs = [s for s in self.steps.values() if s.end is None and s.kind == "background"]
        if jobs:
            first = min(jobs, key=lambda s: s.start)
            return Now("waiting", first.start, f"Waiting on a background job: {first.label}", note=note, more=len(jobs) - 1)
        return None

    def _after_think(self, since: float) -> bool:
        """Whether the main agent's latest block, ending `since`, was a think."""
        mine = [s for s in self.steps.values() if s.parent is None and s.kind != "background" and s.end is not None]
        return bool(mine) and max(mine, key=lambda s: s.end or 0).kind == "thinking" and mine[-1].end == since


_WRAPPED = re.compile(r"<cross-session-message[^>]*>\n?(.*?)\n?</cross-session-message>", re.DOTALL)


def peer_message(event: dict) -> tuple[str, str] | None:
    """A message another Claude session sent it (`SendMessage`), as its log says it took it in: who from (that
    session's name) and what it said. None: not one (its prompt, a reply from the thread, a tool's result)."""
    origin = event.get("origin")
    if event.get("type") != "user" or not event.get("isReplay") or not isinstance(origin, dict) or origin.get("kind") != "peer":
        return None
    said = origin.get("body")
    if not isinstance(said, str):
        content = (event.get("message") or {}).get("content")
        found = _WRAPPED.search(content) if isinstance(content, str) else None
        said = found[1] if found else ""
    return str(origin.get("name") or "another agent"), said.strip() or "(an empty message)"


@dataclass
class ClaudeLog(Progress):
    """A run's log as it grows: its conversation, what its turn is doing, each turn's message, its steps, the
    messages it took in (Claude Code says each back as it takes it in: `isReplay`, with the message's
    `uuid`), and what it said to one it took in while it worked: what it writes right after, before its next
    call. If that ends its turn, it's the turn's message instead (one reply, not two)."""

    background: dict[str, str] = field(default_factory=dict)  # jobs it left running in the background: id → what
    answering: str | None = None  # a message it took in while it worked, that it hasn't written anything after yet
    # Its turn began with another Claude session's message (`SendMessage`), and nothing from the thread came in
    # since: what it says is for that session, not the thread (posted, it read as an answer to the person).
    aside: bool = False
    opening: bool = True  # between turns, or a turn began and its main agent hasn't written anything yet
    saying: tuple[str, str] | None = None  # (id, text) what it wrote right after one: its reply, once it goes on
    # Every step on a clock, and what it's doing now. Narrower than Progress's `steps` (a Timeline), which
    # the checker can't prove safe for a field that could be assigned; nothing assigns it after it's made.
    steps: Steps = field(default_factory=Steps)  # ty: ignore[incompatible-mutable-override]

    def read(self, line: str) -> bool:
        try:
            event = json.loads(line)
        except ValueError:
            return False
        if not isinstance(event, dict):
            return False
        return self.steps.take(event) | self._take(event)

    def _take(self, event: dict) -> bool:
        kind, subtype = event.get("type"), event.get("subtype")
        if kind == "system" and subtype == "init":  # a turn begins (Claude Code says back what started it after this)
            self.session = event.get("session_id") or self.session
            self.opening = True
            return False
        if kind == "rate_limit_event":
            self._limits(event.get("rate_limit_info"))
            return False
        if kind == "system" and subtype == "task_started" and event.get("is_backgrounded"):
            self.background[str(event.get("task_id"))] = short(event.get("description") or "a job", 80)
            return True
        if kind == "system" and subtype == "task_notification":
            return self.background.pop(str(event.get("task_id")), None) is not None
        if kind == "user" and event.get("isReplay"):
            taken = event.get("uuid")
            if not isinstance(taken, str):
                return False
            if self.taken:  # not its prompt: it was told this while it worked
                self.answering, self.saying = taken, None
            peer = peer_message(event) is not None
            self.aside = peer and (self.aside or self.opening)  # it starts a turn, or one that began so
            self.taken.append(taken)
            return True
        if kind == "assistant":
            before = self.activity
            main = event.get("parent_tool_use_id") is None
            self.opening = self.opening and not main
            for block in (event.get("message") or {}).get("content") or []:
                if not isinstance(block, dict):
                    continue
                if main and block.get("type") == "text" and (text := str(block.get("text") or "").strip()):
                    if self.answering:
                        self.saying, self.answering = (self.answering, text), None
                    elif self.saying:
                        self.saying = (self.saying[0], f"{self.saying[1]}\n\n{text}")
                if block.get("type") == "tool_use":
                    if main and self.saying:  # it goes on: what it wrote was its reply to the message
                        self.replies.append(self.saying)
                    if main:
                        self.saying = self.answering = None
                    given = block.get("input")
                    self.activity = doing(str(block.get("name", "")), given if isinstance(given, dict) else {})
            return self.activity != before or bool(self.replies)
        if kind == "result":
            self.session = event.get("session_id") or self.session
            self.saying = self.answering = None  # what it wrote after a message ended its turn: the turn's message says it
            self.opening = True
            failed = bool(event.get("is_error")) or subtype != "success"
            result = event.get("result")
            text = result if isinstance(result, str) else ""
            if self.aside and not failed:  # its answer to another session: that one has it (SendMessage), not the thread
                self.aside, self.activity = False, ""
                return True
            if not failed and not text.strip() and event.get("num_turns") == 0:
                # A turn that did nothing: resuming a conversation whose earlier run left a job
                # running, Claude Code first closes that job off. Not an answer.
                return False
            if failed and not text:
                text = f"Stopped: {str(subtype or 'an error').replace('_', ' ')}"
            self.results.append((text, failed))
            self.activity = ""
            return True
        return False

    def _limits(self, info: object) -> None:
        """The plan's usage limits, which Claude Code reports as it goes: how much of each is used, and
        whether one is reached (`rejected`, and no extra usage to go on with): a turn that then fails was
        stopped by it, until `resetsAt`."""
        if not isinstance(info, dict):
            return
        windows = info.get("unifiedWindows")
        found = [
            Window(WINDOWS.get(name, name.replace("_", " ")), float(used), float(resets), window.get("status") == "rejected")
            for name, window in (windows.items() if isinstance(windows, dict) else [])
            if isinstance(window, dict)
            and isinstance(used := window.get("utilization"), int | float)
            and isinstance(resets := window.get("resetsAt"), int | float)
        ]
        if found:
            self.limits = tuple(found)
        resets = info.get("resetsAt")
        reached = info.get("status") == "rejected" and info.get("overageStatus") != "allowed"
        self.limited = float(resets) if reached and isinstance(resets, int | float) else None

    def waiting_for(self) -> str:
        return f"Still running: {next(iter(self.background.values()))}" if self.background else ""

    def idle(self) -> bool:
        return super().idle() and self.answering is None  # a message it took in starts a turn, or goes on with one
