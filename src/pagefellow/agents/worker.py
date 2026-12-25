"""Running what comments ask: starts each ask's agent, follows it by its log, posts what it says.

Only a hub that runs agents has a worker (`PAGEFELLOW_AGENTS=run`). Hubs on the same state share the asks, so
one made on a hub without a worker (`note`) is run by the one that has it.

- **Side by side**, each agent somewhere that outlives Pagefellow (`pagefellow.agents.launcher`): a deploy restarts
  Pagefellow, and an agent may be running that deploy itself. Pagefellow picks it up again from its log.
- **Its answer needn't be its last word**: an agent may leave a job running in the background (a deploy,
  say) and answer before it's done. Its program (Claude Code) then stays up, and when the job ends it takes another
  turn (a whole build, maybe); that turn's message is posted as another reply. So a run is followed
  until its unit ends (again after a restart: `_lingering`), says what it's doing as before its answer,
  and can be stopped. If that turn fails or is cut off, the thread says so: a report was to come.
- **What it says goes at the end of its branch**, after what was written there meanwhile: beside that, it
  would start a branch of its own, and hide the rest (one branch shows at a time).
- **Scheduled tasks come due here** (`pagefellow.agents.schedules`), as it looks for asks: each time, a new
  thread and an ask in it, taken on like any.
- **A reply asking @agent while it works reaches it** (a program that `takes_messages`): Pagefellow appends
  it to the run's input, which its agent reads as it grows (`pagefellow.agents.feed`), and takes in at its
  next step. What it writes right after is posted as its reply to that comment. A turn that ends while such
  a message is still on its way isn't its answer: it's posted, and the turn that takes the message in
  follows. Once it has answered, its input stays open while it goes on (a job it left running), so a reply
  asking @agent on its branch still reaches it, and what it says to that is posted as its reply: one agent
  per branch. Its input ends once it has answered and nothing goes on (`_close_input`): a later ask goes on
  from its answer, as a run of its own.
- **An agent asks agents**: each run has a key of its own to Pagefellow's MCP server (`RUN_HEADER`), so a
  comment it writes is known to be its, and its @agent asks a helper (`AgentRuns.asked_by`). A run that asked
  helpers gets what came of each as a message on its input, like a reply, and hasn't answered until every one
  has come (a turn that ends before is a note on how far it is).
- **The plan's usage limit**: a turn that fails because it's reached doesn't fail the run: it waits
  (`limited`) until the limit resets, then goes on from its own conversation (`AgentRuns.go_on_after_limit`).
  The program's log says how much of the limit is used as it goes: the latest is kept (`limits`), for agents to see.
- **The person's MCP servers** an ask may be given: asked of the program at start and every `SERVERS_HOURS`, in
  a thread of its own (Claude Code takes some seconds), and kept (`AgentRuns.keep_servers`) for the app to offer and
  for each run's command line, which leaves out those its ask wasn't given; when it couldn't say, asked again
  after `SERVERS_RETRY_SECONDS`. Its prompt says which it has.
"""

import asyncio
import contextlib
import hashlib
import json
import logging
import secrets
import threading
import time
import uuid
from collections.abc import Generator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

from pagefellow.agents import prompts
from pagefellow.agents.launcher import Launcher
from pagefellow.agents.program import Progress, Window
from pagefellow.agents.prompts import ask_prompt, instructions, scheduled_prompt, unseen
from pagefellow.agents.run import Run, RunNotFound, now, session_name
from pagefellow.agents.schemas import Status
from pagefellow.agents.steps import short
from pagefellow.brand import AGENT_HEADER, RUN_HEADER, SHORT_NAME
from pagefellow.comments import Thread, ThreadNotFound, UnknownParent, latest_after, new_id, path_to
from pagefellow.history import Author
from pagefellow.pages import PageNotFound

if TYPE_CHECKING:
    from pagefellow.agents.runs import AgentRuns

log = logging.getLogger(__name__)

AGENT = Author("Agent", agent=True)  # who answers: the name on its replies and on its changes to pages
POLL_SECONDS = 5.0  # how often to look for asks made by another hub (dev), besides being woken
FOLLOW_SECONDS = 1.0  # how often to read a running agent's log
LINGER_SECONDS = 5.0  # how often, once it has answered but goes on (a job left running in the background)
# How long its log stays quiet, once it has answered, before its input may end: Claude Code may take a turn by
# itself right after its answer (a job of its ended while it wrote it), and logs that turn's start a moment later.
QUIET_SECONDS = 3.0
LINGER_DAYS = 1  # after a restart, answered runs this recent whose unit still runs are followed again
ACTIVITY_EVERY = 2.0  # at most this often, tell open pages what a run is doing
KEEP_LOGS_DAYS = 30  # a run's prompt and log (its conversation is the program's own to keep)
STEER_SECONDS = 120.0  # how long a turn's message waits for its agent to take in a message on its way, before it's the answer
STEERS = uuid.UUID("5e3c7c2a-0d0f-4c43-9a49-2f1f4c1e6a10")  # the ids of messages from comments: uuid5 of the comment's id
AFTER_RESET_SECONDS = 60  # a run the usage limit stopped goes on this long after it resets
SERVERS_HOURS = 6  # how often to ask the program which MCP servers the person has (a new one is offered within this)
SERVERS_FRESH_SECONDS = 60  # what the program said of them this short ago still holds, for the person looking at them
SERVERS_RETRY_SECONDS = 600  # … and, when it couldn't say, how soon to ask again


def message_id(comment: str) -> str:
    """The id a reply passed on to an agent goes by on its input, and in its log once taken in."""
    return str(uuid.uuid5(STEERS, comment))


def key_hash(key: str) -> str:
    """How a run's key to Pagefellow's MCP server is kept (`agent_runs.key`)."""
    return hashlib.sha256(key.encode()).hexdigest()


@dataclass
class Following:
    """A run being followed: what its log has said so far."""

    progress: Progress
    told: float = 0.0  # when open pages were last told what it's doing
    news: bool = False  # it has moved on since
    stopped: bool = False  # by the person: it says and does nothing more
    posted: int = 0  # turns' messages it posted before Pagefellow restarted, which its log is read again for
    early: float | None = None  # when a turn's message was posted that wasn't its answer: a message to it was on its way
    input_open: bool = True  # its input hasn't ended (`_close_input`, `_end_input`): a message written to it reaches it
    heard: float = 0.0  # when its log last grew (monotonic): its input ends only once it has been quiet a moment
    # Its log is read in a thread of its own, and what it said is asked in others (routes): one at a time.
    reading: threading.Lock = field(default_factory=threading.Lock)


class Worker:
    def __init__(self, runs: "AgentRuns", launcher: Launcher):
        self.runs = runs
        self.launcher = launcher
        self.program = runs.config.program
        self.logs = runs.config.logs
        self.wake = asyncio.Event()  # something changed: look for asks to take on
        self._following: dict[str, Following] = {}
        self._task: asyncio.Task | None = None
        self._carrying_out: dict[str, asyncio.Task] = {}  # by run
        self.limits: tuple[Window, ...] = ()  # the plan's usage limits, as a run's log last gave them
        self.limits_seen: float | None = None  # when
        self._listing: threading.Thread | None = None  # the program, asked which MCP servers the person has
        self._listing_asked: float | None = None  # when (monotonic)
        self._asking_servers = threading.Lock()  # one asks at a time: each starts all of them
        self._servers_asked = 0.0  # when the last one was done, whether the program could say or not

    def start(self) -> None:
        self._task = asyncio.create_task(self._work())

    def _prune(self) -> None:
        old = time.time() - KEEP_LOGS_DAYS * 24 * 3600
        for file in self.logs.glob("*.*"):
            with contextlib.suppress(OSError):
                if file.is_file() and file.stat().st_mtime < old:
                    file.unlink()

    async def stop_working(self) -> None:
        """Pagefellow is stopping: stop following (the agents themselves go on, and are picked up again)."""
        tasks = [task for task in (self._task, *self._carrying_out.values()) if task]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    @contextlib.contextmanager
    def progress_of(self, run: str) -> Generator[Progress | None]:
        """What a run's log has said so far, while it's followed: to look at it, not to keep (its log may
        be being read meanwhile)."""
        following = self._following.get(run)
        if not following or following.stopped:
            yield None
            return
        with following.reading:
            yield following.progress

    def stop(self, run: Run) -> None:
        """Stops a run's agent, if it's one followed here: its follower sees it end."""
        if following := self._following.get(run.id):
            following.stopped = True
            self.launcher.stop(run)

    # ---- Taking asks on --------------------------------------------------------------------------------

    async def _work(self) -> None:
        """Takes on every ask as it comes, each in a task of its own: none waits for another."""
        await asyncio.to_thread(self.logs.mkdir, parents=True, exist_ok=True)
        await asyncio.to_thread(self._prune)
        await asyncio.to_thread(self._load_limits)
        for run in await asyncio.to_thread(self._lingering):
            self._take_on(run)
        while True:
            self.wake.clear()  # before looking: an ask arriving meanwhile wakes the next look
            self._list_servers()
            await asyncio.to_thread(self._come_due)
            for run in await asyncio.to_thread(self._waiting):
                self._take_on(run)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.wake.wait(), POLL_SECONDS)

    def _come_due(self) -> None:
        """Scheduled tasks whose time has come: each asks in a new thread (taken on as it's looked for)."""
        try:
            self.runs.schedules.come_due()
        except Exception:  # a task going wrong mustn't stop the asks
            log.exception("Scheduled tasks couldn't come due")
        try:
            self.runs.go_on_after_limit()
        except Exception:
            log.exception("Runs the usage limit stopped couldn't go on")

    def _list_servers(self) -> None:
        """Asks the program which MCP servers the person has, in the background, if what it last said is old."""
        listed = self.runs.servers_listed()
        if (self._listing and self._listing.is_alive()) or (listed and time.time() - listed < SERVERS_HOURS * 3600):
            return
        if self._listing_asked is not None and time.monotonic() - self._listing_asked < SERVERS_RETRY_SECONDS:
            return  # it couldn't say a moment ago
        self._listing_asked = time.monotonic()
        # A thread of its own, not the event loop's: a restart meanwhile doesn't wait for the program to answer.
        self._listing = threading.Thread(target=self._ask_servers, name="mcp-servers", daemon=True)
        self._listing.start()

    def check_servers(self) -> None:
        """Asks where they stand now, and waits for the answer: the person is looking at them, and the machine one runs
        on may have come on, or gone off, since. Just asked, by anyone: that answer will do."""
        self._ask_servers(fresh=SERVERS_FRESH_SECONDS)

    def _ask_servers(self, fresh: float = 0) -> None:
        with self._asking_servers:
            if time.time() - max(self._servers_asked, self.runs.servers_listed() or 0) < fresh:
                return
            self._keep_servers()
            self._servers_asked = time.time()

    def _keep_servers(self) -> None:
        try:
            self.runs.keep_servers(self.program.servers())
        except Exception:  # what the program says mustn't stop the asks; asked again in a few minutes
            log.exception("The agent program couldn't say which MCP servers the person has")

    def _take_on(self, run: Run) -> None:
        self._carrying_out[run.id] = asyncio.create_task(self._handle(run))

    def _waiting(self) -> list[Run]:
        """Runs not taken on yet: those left running (Pagefellow restarted while they ran: follow them
        again), and those queued, oldest first."""
        return [run for run in self.runs.select("status IN ('running', 'queued')") if run.id not in self._carrying_out]

    def _lingering(self) -> list[Run]:
        """Answered runs whose agent still goes on (a job it left running, which it reports on when
        done): Pagefellow restarted meanwhile (a deploy it ran, say), so follow them again. Those whose
        agent ended meanwhile take no more replies."""
        since = datetime.fromtimestamp(time.time() - LINGER_DAYS * 24 * 3600, UTC).isoformat(timespec="seconds")
        going = [run for run in self.runs.select("status = 'answered' AND finished >= ?", since) if self.launcher.active(run)]
        ids = {run.id for run in going}
        for run in self.runs.select("status = 'answered' AND listens = 1"):
            if run.id not in ids:
                self.runs.state.run(("UPDATE agent_runs SET listens = 0 WHERE id = ?", (run.id,)))
        return going

    async def _handle(self, run: Run) -> None:
        try:
            await self._carry_out(run)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # one run going wrong mustn't stop the others
            log.exception("Agent run %s failed", run.id)
            await asyncio.to_thread(self._finish, run, "failed", short(f"Pagefellow couldn't run it: {error}", 300))
        finally:
            self._following.pop(run.id, None)
            self._carrying_out.pop(run.id, None)

    async def _carry_out(self, run: Run) -> None:
        log_file = self.logs / f"{run.id}.jsonl"
        following = self._following.setdefault(run.id, Following(self.program.progress()))
        following.input_open = run.status != "answered" or run.listens
        if run.status == "queued":
            command, prompt_file, run = await asyncio.to_thread(self._begin, run, log_file)
            if run.status != "running":  # stopped meanwhile
                return
            following.progress.activity = "Starting"
            self.runs.changed(run)
            follow = self.program.takes_messages
            await asyncio.to_thread(self.launcher.start, run, command, Path.home(), prompt_file, log_file, follow=follow)
        elif run.status == "running":  # picked up again after a restart: its log is read from the start
            following.posted = await asyncio.to_thread(self._posted, run)
        await self._follow(run, log_file, following, answered=run.status == "answered")

    def _begin(self, run: Run, log_file: Path) -> tuple[list[str], Path, Run]:
        """A queued run is running from here: its command, its prompt's file, and the run as it is now."""
        key = secrets.token_urlsafe(24)
        command, prompt, session = self._start_of(run, key)
        prompt_file = self.logs / f"{run.id}.prompt"
        if self.program.takes_messages:  # its first message; replies that reach it follow (`_pass_on`), afresh if tried again
            prompt_file.write_text(self.program.message(prompt, str(uuid.uuid4())) + "\n")
            # Going on from its own conversation, it has what it took in: the rest is sent again.
            again = "taken IS NULL" if self._carries_on(run) else "1"
            self.runs.state.run((f"UPDATE agent_steers SET sent = NULL, taken = NULL WHERE run = ? AND {again}", (run.id,)))
        else:
            prompt_file.write_text(prompt)
        # What an earlier try left: systemd writes the new one's from the start without shortening the file
        # (`file:`), so the end of an old error would be taken for the new one's.
        log_file.unlink(missing_ok=True)
        log_file.with_suffix(".err").unlink(missing_ok=True)
        self.runs.state.run(
            (
                "UPDATE agent_runs SET status = 'running', session = ?, started = ?, activity = '', key = ?, listens = ?"
                " WHERE id = ? AND status = 'queued'",
                (session, now(), key_hash(key), int(self.program.takes_messages), run.id),
            )
        )
        return command, prompt_file, self.runs.get(run.id)

    def _carries_on(self, run: Run) -> bool:
        """Whether a run goes on from its own conversation so far (the usage limit cut it off): only if
        that conversation was kept (it may have been stopped at its first step)."""
        return bool(run.carry_on and run.session and self.program.transcript(run.session))

    def _start_of(self, run: Run, key: str) -> tuple[list[str], str, str]:
        """What to start for a run: the command, its prompt, and its session (a new one, forked from the
        answer its ask follows, if any; or from its own conversation so far, if the usage limit cut it off).
        `key`: its own to Pagefellow's MCP server."""
        page = self.runs.store.get(run.path)
        thread = self.runs.comments.thread(page.path, run.thread)
        asked = next((c for c in thread.comments if c.id == run.comment), thread.comments[-1])
        branch = path_to(thread, asked.id)
        answer, comment = self.runs.base(page.path, thread, asked) or (None, None)
        answer = self.runs.with_steers(answer) if answer else None
        fork = answer is not None and not run.fresh  # afresh: a new conversation, told where the old one is
        at_work = self._at_work(run, thread)
        due = self.runs.schedules.due_of(run) if asked.schedule and asked.id == thread.comments[0].id else None
        new, before, moved = None, None, None
        carry_on = self._carries_on(run)
        if carry_on:
            answer, fork = run, True  # its own conversation: it goes on from that
        elif due:  # a scheduled task's run: a new conversation each time
            answer = None
        elif answer and fork and comment is None:  # from an answer in another thread: all of this one is new to it
            moved = self._where(thread)
        elif answer and fork and comment:
            new = unseen(branch, answer, comment)
        elif answer:
            before = answer.session
        role = "\n\n".join(part for part in (self._role(run), self._servers_said(run)) if part)
        if carry_on:
            prompt = prompts.carry_on(page.path, thread.id, self._when_limited(run))
        elif due:
            prompt = scheduled_prompt(page.path, page.title, thread, asked, due, at_work=at_work, role=role)
        else:
            prompt = ask_prompt(
                page.path,
                page.title,
                thread,
                branch,
                asked,
                new=new,
                before=before,
                moved=moved,
                at_work=at_work,
                program=self.program,
                role=role,
            )
        session = str(uuid.uuid4())
        started = self.program.command(
            name=session_name(due.task.name if due else page.title, run.id),
            session=session,
            fork=answer.session if answer and fork else None,
            choice=run.choice,
            servers={SHORT_NAME: {"type": "http", "url": self.runs.config.hub_url, "headers": {AGENT_HEADER: AGENT.name, RUN_HEADER: key}}},
            instructions=instructions(self.runs.store.root),
            offered=self.runs.servers(),
        )
        return started, prompt, session

    def _role(self, run: Run) -> str:
        """What a run is told of asking other agents: a helper, who asked it (it can't ask); any other (asked by
        the person, or a scheduled task's), that it may, if what they say can reach it."""
        if run.lead:
            try:
                lead = self.runs.get(run.lead)
                where = f"a comment thread on `{lead.path}` (thread `{lead.thread}`)"
            except RunNotFound:
                where = "another comment thread"
            return prompts.helper(where)
        if self.program.takes_messages:
            choice = self.runs.defaults()["helper"]
            return prompts.asking(f"{self.program.models.get(choice.model, choice.model)}, {choice.effort} effort")
        return ""

    def _servers_said(self, run: Run) -> str:
        """What a run is told of the person's MCP servers: which it has (none known, or all: nothing)."""
        offered = self.runs.servers()
        if not offered or run.servers is None:
            return ""
        on, off = [s.name for s in offered if s.name in run.servers], [s.name for s in offered if s.name not in run.servers]
        machines = {s.name: s.machine for s in offered if s.machine}
        return prompts.servers(on, off, guest=run.guest, read_only=run.read_only, machines=machines)

    def _when_limited(self, run: Run) -> str:
        """When the usage limit stopped a run, in words for it (its local time)."""
        if not run.finished:
            return "earlier"
        return "at " + datetime.fromisoformat(run.finished).astimezone().strftime("%H:%M on %a %d %b")

    def _at_work(self, run: Run, thread: Thread) -> list[Run]:
        """The runs still at work on what an ask's thread is about: those asked in it, on its branch or on
        another (an ask made meanwhile goes beside the one at work, and may well be about it), and the
        one whose answer (in another thread) its thread goes on from."""
        mine = [r for r in self.runs.of(run.path) if r.thread == run.thread and r.id != run.id]
        with contextlib.suppress(RunNotFound):
            mine += [self.runs.get(thread.origin.run)] if thread.origin else []
        return [r for r in mine if r.status == "running" or r.goes_on]

    def _where(self, thread: Thread) -> str:
        """Where the answer a thread goes on from is, in words."""
        assert thread.origin
        try:
            page = self.runs.store.get(thread.origin.page)
            return f'a thread on Pagefellow page "{page.title}" (`{page.path}`)'
        except PageNotFound:
            return f"a thread on `{thread.origin.page}` (a page since deleted)"

    # ---- Following one ------------------------------------------------------------------------------------

    async def _follow(self, run: Run, log_file: Path, following: Following, answered: bool = False) -> None:
        """Reads the run's log as it grows, posting each turn's message (its answer, then any later
        report, e.g. on a job it left running), until its unit has stopped. `answered`: picked up again
        after a restart, its messages so far already posted."""
        offset = 0
        progress = following.progress
        if answered:
            offset, _ = await asyncio.to_thread(self._read, log_file, 0, following, whole=True)  # what it's still running
            progress.results.clear()
            progress.replies.clear()
        while True:
            offset = await self._catch_up(run, log_file, offset, following)
            if following.news and time.monotonic() - following.told > ACTIVITY_EVERY:
                following.news, following.told = False, time.monotonic()
                self.runs.tell(run)
            if not await asyncio.to_thread(self.launcher.active, run):
                offset = await self._catch_up(run, log_file, offset, following)  # what it wrote last
                break
            status = (await asyncio.to_thread(self.runs.get, run.id)).status
            if status == "stopped":  # on the other hub, say
                await asyncio.to_thread(self.launcher.stop, run)
            if status == "answered" and following.input_open:  # nothing goes on any more: its input ends
                await asyncio.to_thread(self._close_input, run, following)
            waits = status == "answered" and not progress.steps.turn  # for a job it left running
            await asyncio.sleep(LINGER_SECONDS if waits else FOLLOW_SECONDS)
        await asyncio.to_thread(self._done, run, log_file, following)
        if (await asyncio.to_thread(self.runs.get, run.id)).status == "answered":
            self.runs.tell(run)  # what it was still running is over

    async def _catch_up(self, run: Run, log_file: Path, offset: int, following: Following) -> int:
        """Reads what the log has, posting what it says in the order it says it: a turn's message is its
        answer or not by the messages it had taken in by then. Where to read from next."""
        while True:
            start = offset
            offset, moved_on = await asyncio.to_thread(self._read, log_file, offset, following)
            following.news = following.news or moved_on
            if following.progress.limits and following.progress.limits is not self.limits:
                await asyncio.to_thread(self._seen_limits, following.progress.limits)
            if await asyncio.to_thread(self._pass_on, run, following):
                following.news = True
            if await asyncio.to_thread(self._post, run, following):
                following.news, following.told = True, 0.0  # tell open pages now
            if offset == start:
                return offset

    def _read(self, log_file: Path, offset: int, following: Following, *, whole: bool = False) -> tuple[int, bool]:
        """New whole lines of the log from `offset`, up to one that gives something to post (`whole`: all of
        them): where to read from next, and whether what's shown changed."""
        if not log_file.exists():
            return offset, False
        with log_file.open("rb") as f:
            f.seek(offset)
            chunk = f.read()
        lines = chunk[: chunk.rfind(b"\n") + 1].splitlines(keepends=True)
        changed, read = False, 0
        progress = following.progress
        with following.reading:
            for line in lines:
                changed = progress.read(line.decode("utf-8", "replace")) or changed
                read += len(line)
                if not whole and (progress.results or progress.replies):
                    break
            if lines:
                following.heard = time.monotonic()
        return offset + read, changed

    # ---- What it's told while it works --------------------------------------------------------------------

    def _pass_on(self, run: Run, following: Following) -> bool:
        """The replies that reach it while it works: those written since go on its input; those its log says
        it took in are noted, and what it said to one is posted. True if any of that changed."""
        if not self.program.takes_messages:
            return False
        state = self.runs.state
        with following.reading:
            taken, replies = set(following.progress.taken), list(following.progress.replies)
            following.progress.replies.clear()
        changed = False
        for comment, sent, was_taken, helper in state.rows(
            "SELECT comment, sent, taken, helper FROM agent_steers WHERE run = ? ORDER BY created", (run.id,)
        ):
            if sent is None:
                changed = (self._send_helper(run, comment, helper) if helper else self._send(run, comment)) or changed
                if following.early:  # a turn's message waits to be its answer: that's for after this one
                    following.early = time.monotonic()
            elif was_taken is None and message_id(comment) in taken:
                state.run(("UPDATE agent_steers SET taken = ? WHERE comment = ? AND taken IS NULL", (now(), comment)))
                changed = True
        for said_to, text in replies:
            changed = self._reply_to(run, said_to, text) or changed
        return changed

    def _send(self, run: Run, comment: str) -> bool:
        """A reply goes on the agent's input (one deleted meanwhile is dropped: nothing waits for it)."""
        try:
            thread = self.runs.comments.thread(run.path, run.thread)
        except (PageNotFound, ThreadNotFound):
            thread = None
        found = next((c for c in thread.comments if c.id == comment), None) if thread else None
        if thread is None or found is None:
            self.runs.state.run(("DELETE FROM agent_steers WHERE comment = ?", (comment,)))
            return True
        with (self.logs / f"{run.id}.prompt").open("a", encoding="utf-8") as f:
            f.write(self.program.message(prompts.steer(thread, found), message_id(comment)) + "\n")
        self.runs.state.run(("UPDATE agent_steers SET sent = ? WHERE comment = ?", (now(), comment)))
        return True

    def _send_helper(self, run: Run, comment: str, helper_id: str) -> bool:
        """What came of a helper it asked goes on its input: the helper's answer, or how it ended."""
        try:
            helper = self.runs.get(helper_id)
            thread = self.runs.comments.thread(helper.path, helper.thread)
        except (RunNotFound, PageNotFound, ThreadNotFound):
            helper, thread = None, None
        found = next((c for c in thread.comments if c.id == comment), None) if thread else None
        if helper and thread and found and found.run == helper.id:
            text = prompts.helper_answered(helper.path, thread, helper.comment, found)
        elif helper:
            ended = {
                "failed": f"failed ({helper.activity or 'no reason given'})",
                "stopped": "was stopped by the person",
                "declined": "wasn't let run by the person",
            }.get(helper.status, f"ended without an answer ({helper.status})")
            text = prompts.helper_ended(helper.path, helper.thread, helper.comment, ended)
        else:
            text = prompts.helper_ended("?", "?", comment, "is gone (its page or thread was deleted)")
        with (self.logs / f"{run.id}.prompt").open("a", encoding="utf-8") as f:
            f.write(self.program.message(text, message_id(comment)) + "\n")
        self.runs.state.run(("UPDATE agent_steers SET sent = ? WHERE comment = ?", (now(), comment)))
        return True

    def _reply_to(self, run: Run, said_to: str, text: str) -> bool:
        """What it said right after it took a reply in: its answer to that, at the end of the branch from it.
        (Not to a helper's answer: that's its own work going on.)"""
        open_ = self.runs.state.rows("SELECT comment, helper FROM agent_steers WHERE run = ? AND reply IS NULL", (run.id,))
        comment, helper = next(((c, h) for c, h in open_ if message_id(c) == said_to), (None, None))
        if helper:
            self.runs.state.run(("UPDATE agent_steers SET reply = '' WHERE comment = ?", (comment,)))
            return False
        if comment is None:  # posted already (its log is read again after a restart), or not one of these
            return False
        reply = new_id()
        with contextlib.suppress(PageNotFound, ThreadNotFound, UnknownParent):
            thread = self.runs.comments.thread(run.path, run.thread)
            self.runs.comments.reply(run.path, run.thread, text, AGENT, reply, parent=latest_after(thread, comment), run=run.id)
        self.runs.state.run(("UPDATE agent_steers SET reply = ? WHERE comment = ?", (reply, comment)))
        return True

    def _close_input(self, run: Run, following: Following) -> None:
        """It has answered: once nothing goes on (no turn, no job left running, no message it took in and hasn't
        acted on, none on its way), its input ends, and its program with it. Until then a reply asking @agent on
        its branch reaches it (`listens`): one agent per branch. One statement: a reply noted before reaches it
        first, and keeps its input open; one noted after is an ask of its own.

        Only from `_follow`, with its whole log read and quiet a moment (`QUIET_SECONDS`): a turn it takes by
        itself right after its answer is in the log just after it (2026-12-14, 33 ms: its input ended as the
        answer was posted, the turn went on deaf, and a reply under the answer started a second agent)."""
        if not self.program.takes_messages or not following.input_open:
            return
        with following.reading:
            idle = following.progress.idle() and time.monotonic() - following.heard >= QUIET_SECONDS
        if not idle:
            return
        state = self.runs.state
        untaken = "SELECT 1 FROM agent_steers WHERE run = ? AND taken IS NULL"
        state.run((f"UPDATE agent_runs SET listens = 0 WHERE id = ? AND status = 'answered' AND NOT EXISTS ({untaken})", (run.id, run.id)))
        if state.rows("SELECT listens FROM agent_runs WHERE id = ?", (run.id,)) == [(0,)]:
            self._end_input(run, following)

    def _end_input(self, run: Run, following: Following | None = None) -> None:
        """Nothing more reaches it, and its program ends once it's done (an empty line ends its input)."""
        if self.program.takes_messages:
            self.runs.state.run(("UPDATE agent_runs SET listens = 0 WHERE id = ?", (run.id,)))
            with contextlib.suppress(OSError), (self.logs / f"{run.id}.prompt").open("a", encoding="utf-8") as f:
                f.write("\n")
        if following:
            following.input_open = False

    def _posted(self, run: Run) -> int:
        """How many turns' messages a run still at work has posted (Pagefellow restarted since): those
        before the turn a message on its way was taken in by. Not its replies to those messages."""
        replies = {reply for (reply,) in self.runs.state.rows("SELECT reply FROM agent_steers WHERE run = ?", (run.id,))}
        with contextlib.suppress(PageNotFound, ThreadNotFound):
            thread = self.runs.comments.thread(run.path, run.thread)
            return sum(1 for c in thread.comments if c.run == run.id and c.id not in replies)
        return 0

    # ---- What it says ----------------------------------------------------------------------------------------

    def _post(self, run: Run, following: Following) -> bool:
        """Posts the turns' messages it has finished: the first that ends a turn with no message on its way
        to it is its answer; one before, or a later one (a report on a job it left running), another reply,
        also if that turn failed. True if anything was posted."""
        posted = False
        progress = following.progress
        while progress.results:
            text, failed = progress.results.pop(0)
            if following.posted:  # in the thread already: posted before Pagefellow restarted
                following.posted -= 1
                continue
            current = self.runs.get(run.id)
            if progress.session and progress.session != current.session:
                self.runs.state.run(("UPDATE agent_runs SET session = ? WHERE id = ?", (progress.session, run.id)))
            if current.status == "running":
                if failed:
                    if progress.limited:
                        self._hold(current, progress.limited)
                    else:
                        self._finish(current, "failed", short(text, 300))
                    self._end_input(current, following)
                    continue
                said = text.strip() or "(I finished without anything to say.)"
                if not self._answered(current):  # a reply on its way to it: the turn that takes it in follows
                    with contextlib.suppress(PageNotFound, ThreadNotFound):
                        self._answer(current, said)
                        posted = True
                    following.early = time.monotonic()
                    continue
                posted = self._post_answer(current, said, following) or posted
            elif current.status == "answered" and not following.stopped and text.strip():
                said = f"I couldn't finish what I was still working on: {short(text, 300)}" if failed else text.strip()
                with contextlib.suppress(PageNotFound, ThreadNotFound):  # gone since: nothing to say it
                    self._answer(current, said)
                    posted = True
            # stopped by the person (or failed): nothing more goes in the thread
        if following.early and not progress.steps.turn and time.monotonic() - following.early > STEER_SECONDS:
            # It took no turn for what was on its way (it never took it in): its message so far is its answer.
            current = self.runs.get(run.id)
            if current.status == "running" and self._answered(current, waiting=False):
                following.early = None
                self._end_input(current, following)  # not to wait for it: it never took that message in
                self.runs.changed(current)
                posted = True
        return posted

    def _answered(self, run: Run, *, waiting: bool = True) -> bool:
        """It has answered, unless (`waiting`) a reply that asked @agent is still on its way to it, or a helper
        it asked hasn't come back: a reply noted from here on starts a run of its own (one statement: a
        reply's note can't fall between)."""
        steers = " AND NOT EXISTS (SELECT 1 FROM agent_steers WHERE run = ? AND taken IS NULL)" if waiting else ""
        helpers = " AND NOT EXISTS (SELECT 1 FROM agent_runs WHERE lead = ? AND told IS NULL)"  # some it asked haven't come back
        values = (now(), run.id, *((run.id,) if waiting else ()), run.id)
        update = (
            f"UPDATE agent_runs SET status = 'answered', activity = '', finished = ? WHERE id = ? AND status = 'running'{steers}{helpers}"
        )
        self.runs.state.run((update, values))
        return self.runs.get(run.id).status == "answered"

    def _post_answer(self, run: Run, text: str, following: Following) -> bool:
        """It answered (`_answered`): its answer goes in the thread. Its input ends once nothing goes on
        (`_close_input`, as it's followed)."""
        following.early = None
        try:
            self._answer(run, text)
        except (PageNotFound, ThreadNotFound):
            update = "UPDATE agent_runs SET status = 'failed', activity = ? WHERE id = ?"
            self.runs.state.run((update, ("The thread was gone when the answer came", run.id)))
            self.runs.changed(run)
            return False
        self.runs.changed(run)
        return True

    def _answer(self, run: Run, text: str) -> None:
        """Posts a run's message in its thread: at the end of the branch that goes on from its ask (a later
        report: from its last message). The answer to the thread's first comment goes beside the asks
        made meanwhile: those start branches of their own, and there's nothing above it to start them from."""
        comments = self.runs.comments
        thread = comments.thread(run.path, run.thread)
        mine = [c.id for c in thread.comments if c.run == run.id]
        if not mine and run.comment == thread.comments[0].id:
            asks = {r.comment for r in self.runs.select("path = ? AND thread = ?", run.path, run.thread)}
            after = latest_after(thread, run.comment, apart=asks)
        else:
            after = latest_after(thread, mine[-1] if mine else run.comment)
        try:
            comments.reply(run.path, run.thread, text, AGENT, parent=after, run=run.id)
        except UnknownParent:  # its ask was deleted meanwhile: after the latest comment
            comments.reply(run.path, run.thread, text, AGENT, run=run.id)

    def _done(self, run: Run, log_file: Path, following: Following) -> None:
        """Its unit has stopped: one that never answered failed; one cut off in a later turn says so. Nothing
        reaches it any more."""
        self.runs.state.run(("UPDATE agent_runs SET listens = 0 WHERE id = ?", (run.id,)))
        current = self.runs.get(run.id)
        errors = log_file.with_suffix(".err")
        last = errors.read_text(errors="replace").strip().splitlines()[-1:] if errors.exists() else []
        why = f": {last[0]}" if last else ""
        if current.status == "running" and following.progress.limited:
            self._hold(current, following.progress.limited)
        elif current.status == "running":
            self._finish(current, "failed", short(f"It stopped before answering{why}", 300))
        elif current.status == "answered" and following.progress.steps.turn and not following.stopped:
            with contextlib.suppress(PageNotFound, ThreadNotFound):
                self._answer(current, short(f"I was cut off before I finished what I was still working on{why or '.'}", 300))

    def _hold(self, run: Run, resets: float) -> None:
        """The plan's usage limit stopped it: it waits until that resets, then goes on from where it was."""
        until = datetime.fromtimestamp(resets + AFTER_RESET_SECONDS, UTC).isoformat(timespec="seconds")
        self.runs.state.run(
            (
                "UPDATE agent_runs SET status = 'limited', activity = ?, resumes = ?, carry_on = 1, finished = ?"
                " WHERE id = ? AND status IN ('queued', 'running')",
                ("The plan's usage limit stopped it", until, now(), run.id),
            )
        )
        self.runs.changed(run)

    # ---- The plan's usage limits ------------------------------------------------------------------------

    def _seen_limits(self, limits: tuple[Window, ...]) -> None:
        """A run's log said how much of the plan's usage limits is used: the latest, kept (also over a restart)."""
        self.limits, self.limits_seen = limits, time.time()
        kept = {"seen": self.limits_seen, "windows": [vars(window) for window in limits]}
        with contextlib.suppress(OSError):
            (self.logs / "limits.json").write_text(json.dumps(kept))

    def _load_limits(self) -> None:
        with contextlib.suppress(OSError, ValueError, TypeError, KeyError):
            kept = json.loads((self.logs / "limits.json").read_text())
            self.limits = tuple(Window(**window) for window in kept["windows"])
            self.limits_seen = float(kept["seen"])

    def _finish(self, run: Run, status: Status, activity: str) -> None:
        self.runs.state.run(
            (
                "UPDATE agent_runs SET status = ?, activity = ?, finished = ? WHERE id = ? AND status IN ('queued', 'running')",
                (status, activity, now(), run.id),
            )
        )
        self.runs.changed(run)
