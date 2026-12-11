"""Running what comments ask: starts each ask's agent, follows it by its log, posts what it says.

Only a hub that runs agents has a worker (`PAGEFELLOW_AGENTS=run`). Hubs on the same pages share the asks, so
one made on a hub without a worker (the dev hub) is run by the one that has it.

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
"""

import asyncio
import contextlib
import logging
import threading
import time
import uuid
from collections.abc import Generator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

from pagefellow.agents.launcher import Launcher
from pagefellow.agents.program import Progress
from pagefellow.agents.prompts import ask_prompt, instructions, scheduled_prompt, unseen
from pagefellow.agents.run import Run, RunNotFound, now
from pagefellow.agents.schemas import Status
from pagefellow.agents.steps import short
from pagefellow.brand import AGENT_HEADER, NAME, SHORT_NAME
from pagefellow.comments import Thread, ThreadNotFound, UnknownParent, latest_after, path_to
from pagefellow.history import Author
from pagefellow.pages import PageNotFound

if TYPE_CHECKING:
    from pagefellow.agents.runs import AgentRuns

log = logging.getLogger(__name__)

AGENT = Author("Agent", agent=True)  # who answers: the name on its replies and on its changes to pages
POLL_SECONDS = 5.0  # how often to look for asks made by another hub (dev), besides being woken
FOLLOW_SECONDS = 1.0  # how often to read a running agent's log
LINGER_SECONDS = 5.0  # how often, once it has answered but goes on (a job left running in the background)
LINGER_DAYS = 1  # after a restart, answered runs this recent whose unit still runs are followed again
ACTIVITY_EVERY = 2.0  # at most this often, tell open pages what a run is doing
KEEP_LOGS_DAYS = 30  # a run's prompt and log (its conversation is the program's own to keep)


@dataclass
class Following:
    """A run being followed: what its log has said so far."""

    progress: Progress
    told: float = 0.0  # when open pages were last told what it's doing
    news: bool = False  # it has moved on since
    stopped: bool = False  # by the person: it says and does nothing more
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
        for run in await asyncio.to_thread(self._lingering):
            self._take_on(run)
        while True:
            self.wake.clear()  # before looking: an ask arriving meanwhile wakes the next look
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

    def _take_on(self, run: Run) -> None:
        self._carrying_out[run.id] = asyncio.create_task(self._handle(run))

    def _waiting(self) -> list[Run]:
        """Runs not taken on yet: those left running (Pagefellow restarted while they ran: follow them
        again), and those queued, oldest first."""
        return [run for run in self.runs.select("status IN ('running', 'queued')") if run.id not in self._carrying_out]

    def _lingering(self) -> list[Run]:
        """Answered runs whose agent still goes on (a job it left running, which it reports on when
        done): Pagefellow restarted meanwhile (a deploy it ran, say), so follow them again."""
        since = datetime.fromtimestamp(time.time() - LINGER_DAYS * 24 * 3600, UTC).isoformat(timespec="seconds")
        return [run for run in self.runs.select("status = 'answered' AND finished >= ?", since) if self.launcher.active(run)]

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
        if run.status == "queued":
            command, prompt_file, run = await asyncio.to_thread(self._begin, run, log_file)
            if run.status != "running":  # stopped meanwhile
                return
            following.progress.activity = "Starting"
            self.runs.changed(run)
            await asyncio.to_thread(self.launcher.start, run, command, Path.home(), prompt_file, log_file)
        await self._follow(run, log_file, following, answered=run.status == "answered")

    def _begin(self, run: Run, log_file: Path) -> tuple[list[str], Path, Run]:
        """A queued run is running from here: its command, its prompt's file, and the run as it is now."""
        command, prompt, session = self._start_of(run)
        prompt_file = self.logs / f"{run.id}.prompt"
        prompt_file.write_text(prompt)
        # What an earlier try left: systemd writes the new one's from the start without shortening the file
        # (`file:`), so the end of an old error would be taken for the new one's.
        log_file.unlink(missing_ok=True)
        log_file.with_suffix(".err").unlink(missing_ok=True)
        self.runs.state.run(
            (
                "UPDATE agent_runs SET status = 'running', session = ?, started = ?, activity = '' WHERE id = ? AND status = 'queued'",
                (session, now(), run.id),
            )
        )
        return command, prompt_file, self.runs.get(run.id)

    def _start_of(self, run: Run) -> tuple[list[str], str, str]:
        """What to start for a run: the command, its prompt, and its session (a new one, forked from the
        answer its ask follows, if any)."""
        page = self.runs.store.get(run.path)
        thread = self.runs.comments.thread(page.path, run.thread)
        asked = next((c for c in thread.comments if c.id == run.comment), thread.comments[-1])
        branch = path_to(thread, asked.id)
        answer, comment = self.runs.base(page.path, thread, asked) or (None, None)
        fork = answer is not None and not run.fresh  # afresh: a new conversation, told where the old one is
        at_work = self._at_work(run, thread)
        due = self.runs.schedules.due_of(run) if asked.schedule and asked.id == thread.comments[0].id else None
        new, before, moved = None, None, None
        if due:  # a scheduled task's run: a new conversation each time
            answer = None
        elif answer and fork and comment is None:  # from an answer in another thread: all of this one is new to it
            moved = self._where(thread)
        elif answer and fork and comment:
            new = unseen(branch, answer, comment)
        elif answer:
            before = answer.session
        prompt = (
            scheduled_prompt(page.path, page.title, thread, asked, due, at_work=at_work)
            if due
            else ask_prompt(
                page.path, page.title, thread, branch, asked, new=new, before=before, moved=moved, at_work=at_work, program=self.program
            )
        )
        session = str(uuid.uuid4())
        started = self.program.command(
            name=f"{NAME}: {due.task.name if due else page.title}",
            session=session,
            fork=answer.session if answer and fork else None,
            choice=run.choice,
            servers={SHORT_NAME: {"type": "http", "url": self.runs.config.hub_url, "headers": {AGENT_HEADER: AGENT.name}}},
            instructions=instructions(self.runs.store.root),
        )
        return started, prompt, session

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
            offset, _ = await asyncio.to_thread(self._read, log_file, 0, following)  # what it's still running
            progress.results.clear()
        while True:
            offset, moved_on = await asyncio.to_thread(self._read, log_file, offset, following)
            following.news = following.news or moved_on
            if await asyncio.to_thread(self._post, run, following):
                following.news, following.told = True, 0.0  # tell open pages now
            if following.news and time.monotonic() - following.told > ACTIVITY_EVERY:
                following.news, following.told = False, time.monotonic()
                self.runs.tell(run)
            if not await asyncio.to_thread(self.launcher.active, run):
                offset, _ = await asyncio.to_thread(self._read, log_file, offset, following)  # what it wrote last
                await asyncio.to_thread(self._post, run, following)
                break
            status = (await asyncio.to_thread(self.runs.get, run.id)).status
            if status == "stopped":  # on the other hub, say
                await asyncio.to_thread(self.launcher.stop, run)
            waits = status == "answered" and not progress.steps.turn  # for a job it left running
            await asyncio.sleep(LINGER_SECONDS if waits else FOLLOW_SECONDS)
        await asyncio.to_thread(self._done, run, log_file, following)
        if (await asyncio.to_thread(self.runs.get, run.id)).status == "answered":
            self.runs.tell(run)  # what it was still running is over

    def _read(self, log_file: Path, offset: int, following: Following) -> tuple[int, bool]:
        """New whole lines of the log from `offset`: where to read from next, and whether what's shown changed."""
        if not log_file.exists():
            return offset, False
        with log_file.open("rb") as f:
            f.seek(offset)
            chunk = f.read()
        whole = chunk[: chunk.rfind(b"\n") + 1]
        changed = False
        with following.reading:
            for line in whole.decode("utf-8", "replace").splitlines():
                changed = following.progress.read(line) or changed
        return offset + len(whole), changed

    # ---- What it says ----------------------------------------------------------------------------------------

    def _post(self, run: Run, following: Following) -> bool:
        """Posts the turns' messages it has finished: the first is its answer; a later one (a report on a
        job it left running) another reply, also if that turn failed. True if anything was posted."""
        posted = False
        progress = following.progress
        while progress.results:
            text, failed = progress.results.pop(0)
            current = self.runs.get(run.id)
            if progress.session and progress.session != current.session:
                self.runs.state.run(("UPDATE agent_runs SET session = ? WHERE id = ?", (progress.session, run.id)))
            if current.status == "running":
                if failed:
                    self._finish(current, "failed", short(text, 300))
                    continue
                try:
                    self._answer(current, text.strip() or "(I finished without anything to say.)")
                except (PageNotFound, ThreadNotFound):
                    self._finish(current, "failed", "The thread was gone when the answer came")
                    continue
                self._finish(current, "answered", "")
                posted = True
            elif current.status == "answered" and not following.stopped and text.strip():
                said = f"I couldn't finish what I was still working on: {short(text, 300)}" if failed else text.strip()
                with contextlib.suppress(PageNotFound, ThreadNotFound):  # gone since: nowhere to say it
                    self._answer(current, said)
                    posted = True
            # stopped by the person (or failed): nothing more goes in the thread
        return posted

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
        """Its unit has stopped: one that never answered failed; one cut off in a later turn says so."""
        current = self.runs.get(run.id)
        errors = log_file.with_suffix(".err")
        last = errors.read_text(errors="replace").strip().splitlines()[-1:] if errors.exists() else []
        why = f": {last[0]}" if last else ""
        if current.status == "running":
            self._finish(current, "failed", short(f"It stopped before answering{why}", 300))
        elif current.status == "answered" and following.progress.steps.turn and not following.stopped:
            with contextlib.suppress(PageNotFound, ThreadNotFound):
                self._answer(current, short(f"I was cut off before I finished what I was still working on{why or '.'}", 300))

    def _finish(self, run: Run, status: Status, activity: str) -> None:
        self.runs.state.run(
            (
                "UPDATE agent_runs SET status = ?, activity = ?, finished = ? WHERE id = ? AND status IN ('queued', 'running')",
                (status, activity, now(), run.id),
            )
        )
        self.runs.changed(run)
