"""@agent in a comment: an agent answers in the thread, and does what it's asked.

Someone writes `@agent` in a comment (a thread's first or a reply; not in code): Pagefellow notes the
ask (`pagefellow.agents.run`) and an agent runs it — Pagefellow's agent program (`pagefellow.agents.program`; Claude Code
by default), in a systemd unit of its own — whose last message is posted as its reply in the thread
(`pagefellow.agents.worker`).

- **Every ask** runs with everything the person has on the machine: the shell, files, their MCP
  servers (Pagefellow's among them, pointed at this hub and naming the agent "Agent", so its changes
  are attributed). Nobody watches it as it goes, so it doesn't stop to ask.
- **Guests' asks** only where a share lets them (`sharing.Settings.agent`): straight away, or once
  the person approves. Then they run as the person's do, in the same conversations (the person's
  call, 2026-12-08: the guests they share with are trusted with what an agent can do and has seen).
- **What it runs with**, one of the program's models and efforts: the asker chooses for each ask, in
  the comment box (`asking_with`); without a choice, an ask keeps what the answer it follows ran with
  (a model's cache is its own), and a first ask takes the asker's default (the person's, or the
  guests': `defaults`, both set in the person's settings; until then the program's).
- **Unless it reaches an agent at work** (a program that `takes_messages`): a reply asking @agent while an
  ask above it on its branch is at work (queued or running, until it answers) is a message to that ask's
  agent (`Steer`), which takes it in at its next step and says what it'll do about it. Not a guest's whose
  asks wait for the person's OK: theirs waits, as a run of its own.
- **Every ask forks**: an ask follows a comment (`Comment.parent`), and goes on from the conversation
  of the latest answer on its branch (`base`) as a new conversation of its own. So each answer's
  conversation stays a snapshot of its branch, any answer can be asked again from (a new branch), and
  asks made side by side never write to one conversation. A fork reads the shared history from the
  cache as going on would.
- **Unless that conversation has gone cold** (`AgentProgram.gone_cold`: for Claude Code, idle past its
  cache's hour, and big).
  Then the ask waits (`cold`) for the person to choose: go on anyway (`resume`), or start a new
  conversation that is given the thread and where the old one's transcript is (`fresh`), which later
  asks in the thread then continue.

- **Agent teams**: in a folder the person made a team (`agent_teams`, only from the app: an agent can't make
  one), an agent at work may ask helpers (`ask_helper`, its MCP tool), as many as it sees fit (the person's
  call, 2026-12-11: no caps; they spend the plan's usage limit, which it can look up: `usage`). Each is a
  run of its own in a thread of its own, with the helpers' default unless the agent chooses; what came of
  it goes back to the agent that asked (`_tell_lead`), which answers once all have. Outside a team folder
  a helper waits for the person's OK. Helpers can't ask helpers. Stopping a run stops its helpers.
- **The plan's usage limit**: a run it stops waits (`limited`) and goes on by itself once it resets
  (`go_on_after_limit`), unless the person turned that off (`after_limit`); then they choose when (`resume`).

Who sees what: the person, every run's status and what it's doing; a guest, the status of runs on
the threads they see, and what it's doing only for their own (`Run.seen_by`).
"""

import asyncio
import contextlib
import copy
import re
import secrets
from collections import defaultdict
from collections.abc import Callable, Generator
from dataclasses import replace
from datetime import UTC, datetime

from fastapi import FastAPI

from pagefellow.agents import CHANGED, Agents, NotAnAnswer, routes, tools
from pagefellow.agents.config import AgentsConfig
from pagefellow.agents.program import Asker, Choice, UnknownChoice, Window
from pagefellow.agents.run import AT_WORK, COLUMNS, OVER, UNFINISHED, CantAskHelpers, CantChangeRun, Run, RunNotFound, Steer, now, run_of
from pagefellow.agents.schedules import Schedules
from pagefellow.agents.schemas import AgentAsk, AgentChoice, AgentRun, Effort, Status
from pagefellow.agents.steps import Timeline
from pagefellow.agents.worker import Worker, key_hash
from pagefellow.comments import Comment, CommentStore, Origin, Thread, ThreadNotFound, new_id, parent_of, path_to
from pagefellow.history import Author
from pagefellow.pages import PageNotFound, PageStore
from pagefellow.sharing import Shares
from pagefellow.state import State

THEN_STOPPED = "then stopped"  # an answered run's activity: what it went on with, the person stopped

_MENTION = re.compile(r"(?<![\w@/.-])@agent\b(?!-)", re.IGNORECASE)
_FENCED = re.compile(r"^ {0,3}(```|~~~).*?^ {0,3}\1", re.MULTILINE | re.DOTALL)
_INLINE_CODE = re.compile(r"(`+)(?!`).+?(?<!`)\1(?!`)", re.DOTALL)


def mentions_agent(body: str) -> bool:
    """Whether a comment asks the agent: `@agent` in its text, not in code (`@agent` there is about it)."""
    return bool(_MENTION.search(_INLINE_CODE.sub("", _FENCED.sub("", body))))


class AgentRuns(Agents):
    """The asks: noted as comments come in, decided on, and run by a `Worker` (where this hub runs them)."""

    on = True

    def __init__(
        self,
        config: AgentsConfig,
        state: State,
        comments: CommentStore,
        store: PageStore,
        shares: Shares,
        announce: Callable[[list[str]], None] | None = None,
        person: Author | None = None,
    ):
        self.config = config
        self.person = person or Author("You", agent=False)  # whose asks scheduled tasks are
        self.program = config.program  # what an ask runs
        self.state = state
        self.comments = comments
        self.store = store
        self.shares = shares
        self.announce = announce or (lambda _: None)
        self.worker = Worker(self, config.launcher) if config.launcher else None  # None: another hub runs them
        self._loop: asyncio.AbstractEventLoop | None = None
        self._chosen: dict[str, Choice] = {}  # comment → what the asker chose for its ask, while it's posted
        comments.listeners.append(self.noticed)
        self.schedules = Schedules(self)

    # ---- What the rest of Pagefellow asks (`Agents`) --------------------------------------------------

    def mount(self, app: FastAPI, *, guests: bool = False) -> None:
        app.include_router(routes.guest_router(self) if guests else routes.router(self), prefix="/api")
        for refusal, answer in routes.ERROR_HANDLERS.items():
            app.add_exception_handler(refusal, answer)

    def add_tools(self, tool: Callable) -> None:
        tools.add_tools(tool, self)

    def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        if self.worker:
            self.worker.start()

    async def stop_working(self) -> None:
        if self.worker:
            await self.worker.stop_working()

    def asked_on(self, page: str, seen_by: str | None = None) -> dict[str, list[AgentRun]]:
        by_thread: defaultdict[str, list[AgentRun]] = defaultdict(list)
        runs = self.of(page)
        ids = [run.id for run in runs]
        steers, helpers = self.steers_of(ids), self._helpers_counted(ids)
        for run in runs:
            by_thread[run.thread].append(self.as_sent(replace(run, steers=steers.get(run.id, ()), helpers=helpers.get(run.id, 0)), seen_by))
        return by_thread

    def moved_on(self, news: list[str], seen_by: str | None = None) -> list[AgentAsk]:
        asks = []
        for name in news:
            if name.startswith(CHANGED):
                with contextlib.suppress(RunNotFound):
                    run = self.with_steers(self.get(name.removeprefix(CHANGED)))
                    asks.append(AgentAsk(page=run.path, thread=run.thread, run=self.as_sent(run, seen_by)))
        return asks

    def as_sent(self, run: Run, seen_by: str | None = None) -> AgentRun:
        return AgentRun.model_validate(run if seen_by is None else run.seen_by(seen_by), from_attributes=True)

    def ran_with(self, run: str) -> AgentChoice | None:
        with contextlib.suppress(RunNotFound):
            found = self.get(run)
            return AgentChoice(model=found.model, effort=found.effort) if found.model and found.effort else None
        return None

    @contextlib.contextmanager
    def asking_with(self, comment: str, choice: AgentChoice | None) -> Generator[None]:
        if choice:
            self._chosen[comment] = self.program.choice(choice.model, choice.effort)
        try:
            yield
        finally:
            self._chosen.pop(comment, None)

    def origin_of(self, page: str, thread: str, comment: str) -> Origin:
        path = self.store.get(page).path
        found = self._latest_answer(path, thread, path_to(self.comments.thread(path, thread), comment))
        if found is None or found[1].id != comment:
            raise NotAnAnswer(path, thread, comment)
        return Origin(path, thread, comment, found[0].id)

    # ---- Asks, as comments come in ------------------------------------------------------------------

    def noticed(self, page: str, thread: Thread, comment: Comment) -> None:
        """A new comment: if it asks @agent, and its author may, a run waits or is queued. (A scheduled
        task's comment is its run's ask whatever it says: `Schedules` makes that run.)"""
        if comment.author.agent or comment.schedule or not mentions_agent(comment.body):
            return
        status: Status = "queued"
        if comment.author.guest:
            access = self.shares.access(comment.author.name, page)
            allowed = access.agent if access else "off"
            if allowed == "off":
                return
            status = "waiting" if allowed == "approve" else "queued"
        at_work = self._at_work_above(page, thread, comment) if status == "queued" and self.program.takes_messages else None
        if at_work and self._steer(at_work, comment):
            return
        # The asker's choice, else what the nearest ask or answer above it ran with, else the asker's default.
        asker: Asker = "guest" if comment.author.guest else "person"
        choice = self._chosen.get(comment.id) or self._choice_above(page, thread, comment) or self.defaults()[asker]
        activity = ""
        base = self.base(page, thread, comment)
        session = base[0].session if base else None
        if status == "queued" and session and not self._busy(session) and (why := self.program.gone_cold(session)):
            status, activity = "cold", why
        run = Run(
            secrets.token_hex(6),
            page,
            thread.id,
            comment.id,
            comment.author.name,
            comment.author.guest,
            status,
            now(),
            activity,
            model=choice.model,
            effort=choice.effort,
        )
        self.add(run)

    def add(self, run: Run) -> Run:
        """A new ask, as it's kept."""
        kept = tuple(getattr(run, column) for column in COLUMNS)
        self.state.run((f"INSERT INTO agent_runs ({', '.join(COLUMNS)}) VALUES ({', '.join('?' * len(COLUMNS))})", kept))
        self.changed(run)
        return run

    def _at_work_above(self, page: str, thread: Thread, comment: Comment) -> Run | None:
        """The ask at work (until it answers) nearest above a comment on its branch, if any."""
        above = {c.id for c in self._above(thread, comment)}
        statuses = ", ".join(f"'{status}'" for status in AT_WORK)
        found = [run for run in self.select(f"path = ? AND thread = ? AND status IN ({statuses})", page, thread.id) if run.comment in above]
        return found[-1] if found else None

    def _steer(self, run: Run, comment: Comment) -> bool:
        """A reply goes to an agent at work, if it still is (one statement: it may answer just now, and then
        takes nothing more: `Worker._answered`). False: it isn't, so the reply is an ask of its own."""
        statuses = ", ".join(f"'{status}'" for status in AT_WORK)
        at_work = f"EXISTS (SELECT 1 FROM agent_runs WHERE id = ? AND status IN ({statuses}))"
        insert = f"INSERT INTO agent_steers (comment, run, created) SELECT ?, ?, ? WHERE {at_work}"
        self.state.run((insert, (comment.id, run.id, now(), run.id)))
        if not self.state.rows("SELECT 1 FROM agent_steers WHERE comment = ?", (comment.id,)):
            return False
        self.changed(run)
        return True

    def steers_of(self, runs: list[str]) -> dict[str, tuple[Steer, ...]]:
        """The replies that reached these runs' agents while they worked, by run, oldest first."""
        found: defaultdict[str, list[Steer]] = defaultdict(list)
        for at in range(0, len(runs), 500):  # sqlite takes so many values at once
            some = runs[at : at + 500]
            query = f"SELECT run, comment, taken FROM agent_steers WHERE run IN ({', '.join('?' * len(some))}) ORDER BY created, rowid"
            for run, comment, taken in self.state.rows(query, tuple(some)):
                found[run].append(Steer(comment, taken))
        return {run: tuple(steers) for run, steers in found.items()}

    def with_steers(self, run: Run) -> Run:
        """With the replies that reached it, and how many helpers it asked."""
        return replace(run, steers=self.steers_of([run.id]).get(run.id, ()), helpers=self._helpers_counted([run.id]).get(run.id, 0))

    def _helpers_counted(self, runs: list[str]) -> dict[str, int]:
        """How many helpers each of these runs asked (those that asked any)."""
        found: dict[str, int] = {}
        for at in range(0, len(runs), 500):
            some = runs[at : at + 500]
            query = f"SELECT lead, COUNT(*) FROM agent_runs WHERE lead IN ({', '.join('?' * len(some))}) GROUP BY lead"
            found.update(dict(self.state.rows(query, tuple(some))))
        return found

    def _busy(self, session: str) -> bool:
        """Whether a run is going on with the conversation now: then its cache is warm."""
        return bool(self.select("session = ? AND status IN ('queued', 'running')", session))

    # ---- Defaults: what asks run with, unless the asker chose -----------------------------------------

    def defaults(self) -> dict[Asker, Choice]:
        kept: dict[Asker, Choice] = {"helper": self.program.defaults["person"], **self.program.defaults}  # one without a helpers' default
        for who, model, effort in self.state.rows("SELECT who, model, effort FROM agent_defaults"):
            with contextlib.suppress(UnknownChoice):  # a model the program no longer offers: its own default
                if who in kept:
                    kept[who] = self.program.choice(model, effort)
        return kept

    def set_defaults(self, person: Choice, guest: Choice, helper: Choice | None = None) -> dict[Asker, Choice]:
        upsert = (
            "INSERT INTO agent_defaults (who, model, effort) VALUES (?, ?, ?)"
            " ON CONFLICT (who) DO UPDATE SET model = excluded.model, effort = excluded.effort"
        )
        chosen = (("person", person), ("guest", guest), *((("helper", helper),) if helper else ()))
        self.state.run(*((upsert, (who, choice.model, choice.effort)) for who, choice in chosen))
        return self.defaults()

    def after_limit(self) -> bool:
        """Whether a run the plan's usage limit stopped goes on by itself once it resets (yes, unless the person said no)."""
        return self.state.rows("SELECT value FROM agent_options WHERE name = 'after_limit'") != [("off",)]

    def set_after_limit(self, on: bool) -> None:
        upsert = "INSERT INTO agent_options (name, value) VALUES ('after_limit', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value"
        self.state.run((upsert, ("on" if on else "off",)))

    # ---- Reading them ----------------------------------------------------------------------------------

    def select(self, where: str, *values: object) -> list[Run]:
        """The runs the database has `where`, oldest first."""
        rows = self.state.rows(f"SELECT {', '.join(COLUMNS)} FROM agent_runs WHERE {where} ORDER BY created, rowid", values)
        return [run_of(row) for row in rows]

    def of(self, page: str) -> list[Run]:
        """The page's runs, oldest first; a running one says what it's doing now."""
        return [self._doing_now(run) for run in self.select("path = ?", page)]

    def get(self, run_id: str) -> Run:
        found = self.select("id = ?", run_id)
        if not found:
            raise RunNotFound(run_id)
        return self._doing_now(found[0])

    def _doing_now(self, run: Run) -> Run:
        if not self.worker:
            return run
        with self.worker.progress_of(run.id) as progress:
            if not progress:
                return run
            doing = progress.steps.now() if run.status in ("running", "answered") else None
            activity, waiting = progress.activity, progress.waiting_for()
        if doing:
            since = datetime.fromtimestamp(doing.since, UTC).isoformat(timespec="seconds")
            run = replace(run, phase=doing.phase, since=since, tokens=doing.tokens, note=doing.note, more=doing.more)
        if run.status == "running" and activity:
            return replace(run, activity=doing.label if doing and doing.phase in ("tool", "waiting") else activity)
        if run.status == "answered" and (activity := activity or waiting):
            return replace(run, activity=activity)  # it goes on after its answer: a job it left running
        return run

    def steps(self, run_id: str) -> Timeline:
        """A run's steps: as it's being followed (as they are now: its log goes on being read), else from its
        log (a past run; or on the other hub)."""
        run = self.get(run_id)
        if self.worker:
            with self.worker.progress_of(run.id) as progress:
                if progress:
                    return copy.deepcopy(progress.steps)
        return self.program.read_log(self.config.logs / f"{run.id}.jsonl")

    # ---- The person decides ------------------------------------------------------------------------------

    def approve(self, run_id: str) -> Run:
        """A guest's ask that waited for the person: it runs."""
        return self._move(run_id, ("waiting",), "queued", "approved")

    def decline(self, run_id: str) -> Run:
        return self._move(run_id, ("waiting",), "declined", "declined", finished=True)

    def resume(self, run_id: str) -> Run:
        """A follow-up held because its conversation went cold: it goes on with it all the same. Or one the
        plan's usage limit stopped: it goes on now (the limit was raised, say)."""
        return self._move(run_id, ("cold", "limited"), "queued", "resumed")

    def fresh(self, run_id: str) -> Run:
        """A follow-up held because its conversation went cold: a new conversation answers it, pointed at the old one."""
        run = self.get(run_id)
        if run.status != "cold":
            raise CantChangeRun(run, "started afresh")
        self.state.run(("UPDATE agent_runs SET fresh = 1 WHERE id = ? AND status = 'cold'", (run_id,)))
        return self._move(run_id, ("cold",), "queued", "started afresh")

    def retry(self, run_id: str) -> Run:
        """A run that failed or was stopped: again, from the start (or from its conversation so far)."""
        return self._move(run_id, ("failed", "stopped"), "queued", "tried again")

    def stop(self, run_id: str) -> Run:
        """Cancels an ask, or stops its agent: Pagefellow running it sees, and stops its unit. One that goes
        on after its answer stays answered (it can be gone on from): only what it was still at stops."""
        if self.worker and (run := self.get(run_id)).goes_on:
            self.state.run(("UPDATE agent_runs SET activity = ? WHERE id = ?", (THEN_STOPPED, run_id)))
            self.worker.stop(run)
            self.changed(run)
            return self.get(run_id)
        stopped = self._move(run_id, UNFINISHED, "stopped", "stopped", finished=True)
        if self.worker:
            self.worker.stop(stopped)
        for helper in self.select(f"lead = ? AND status IN ({', '.join('?' * len(UNFINISHED))})", run_id, *UNFINISHED):
            with contextlib.suppress(CantChangeRun):  # its team goes with it
                self.stop(helper.id)
        return stopped

    def _move(self, run_id: str, start: tuple[Status, ...], to: Status, wanted: str, finished: bool = False) -> Run:
        run = self.get(run_id)
        if run.status not in start:
            raise CantChangeRun(run, wanted)
        sets = "status = ?, activity = '', finished = ?" + ("" if finished else ", started = NULL")
        self.state.run((f"UPDATE agent_runs SET {sets} WHERE id = ? AND status = ?", (to, now() if finished else None, run_id, run.status)))
        moved = self.get(run_id)
        self.changed(moved)
        return moved

    # ---- What an ask goes on from ----------------------------------------------------------------------------

    def base(self, page: str, thread: Thread, asked: Comment) -> tuple[Run, Comment | None] | None:
        """The answer an ask goes on from, with the run that gave it (answered, with a conversation to
        fork): the latest on its branch above it, else the answer in another thread the thread goes on
        from (no comment: none of this thread is in that conversation)."""
        if found := self._latest_answer(page, thread.id, self._above(thread, asked)):
            return found
        if thread.origin and (elsewhere := self.select("id = ? AND status = 'answered' AND session IS NOT NULL", thread.origin.run)):
            return elsewhere[0], None
        return None

    def _above(self, thread: Thread, asked: Comment) -> list[Comment]:
        """The comments above one on its branch, first to last."""
        parent = parent_of(thread, asked)
        return path_to(thread, parent) if parent else []

    def _latest_answer(self, page: str, thread: str, above: list[Comment]) -> tuple[Run, Comment] | None:
        """The latest answer in `above` (comments of one branch, first to last) with its run (answered,
        with a conversation to fork)."""
        answered = self.select("path = ? AND thread = ? AND status = 'answered' AND session IS NOT NULL", page, thread)
        runs = {run.id: run for run in answered}
        for at in range(len(above) - 1, -1, -1):
            comment = above[at]
            if comment.run:
                if comment.run in runs:
                    return runs[comment.run], comment
            elif comment.author.agent:  # an answer from before answers named their run: the latest ask above it
                asks = {c.id for c in above[:at]}
                if found := [r for r in answered if r.comment in asks]:
                    return found[-1], comment
        return None

    def _choice_above(self, page: str, thread: Thread, asked: Comment) -> Choice | None:
        """What the nearest ask or answer above an ask on its branch ran with (an answer it forks from
        keeps its cache only with the same model), if the program still offers that."""
        runs = self.select("path = ? AND thread = ?", page, thread.id)
        for comment in reversed(self._above(thread, asked)):
            found = [r for r in runs if r.id == comment.run] or [r for r in runs if r.comment == comment.id]
            if found and (choice := self._offered(found[-1])):
                return choice
        if thread.origin:  # nothing asked here yet: what the answer it goes on from ran with
            with contextlib.suppress(RunNotFound):
                return self._offered(self.get(thread.origin.run))
        return None

    def _offered(self, run: Run) -> Choice | None:
        """What a run ran with, if the program still offers it."""
        return self.offered(run.model, run.effort)

    def offered(self, model: str | None, effort: Effort | None) -> Choice | None:
        """That model and effort, if both are given and the program (still) offers them."""
        with contextlib.suppress(UnknownChoice):
            return self.program.choice(model, effort) if model and effort else None
        return None

    # ---- Agent teams ------------------------------------------------------------------------------------------

    def teams(self) -> list[str]:
        """The folders the person made agent teams ("" is the whole hub)."""
        return [path for (path,) in self.state.rows("SELECT path FROM agent_teams ORDER BY path")]

    def set_team(self, page: str, on: bool) -> list[str]:
        """Makes a page's folder an agent team, or no longer: the page and every page inside it (a page
        without pages inside yet: also those it gets)."""
        try:
            folder = self.store.get(page).path.removesuffix("index").removesuffix("/") if page else ""
        except PageNotFound:  # a folder whose own page isn't written yet
            if not self.store.is_folder(page):
                raise
            folder = page
        if on:
            self.state.run(("INSERT OR IGNORE INTO agent_teams (path, created) VALUES (?, ?)", (folder, now())))
        else:
            self.state.run(("DELETE FROM agent_teams WHERE path = ?", (folder,)))
        return self.teams()

    def team_of(self, page: str) -> str | None:
        """The team folder a page is in, if any (the innermost)."""
        found = [folder for folder in self.teams() if folder in ("", page) or page.startswith(f"{folder}/")]
        return max(found, key=len) if found else None

    def by_key(self, key: str) -> Run:
        """The run whose agent has this key to Pagefellow's MCP server (`Worker._begin`)."""
        found = self.select("key = ?", key_hash(key)) if key else []
        if not found:
            raise CantAskHelpers("Only an @agent run of this hub can ask helpers (its key wasn't given, or isn't known)")
        return found[0]

    def ask_helper(
        self, key: str, page: str, ask: str, by: Author, thread: str = "", reply_to: str = "", choice: Choice | None = None
    ) -> Run:
        """An agent at work asks a helper: its ask goes in a comment (a new thread on `page`, or a reply in
        `thread`, after `reply_to`), and a run of its own answers it, which comes back to the agent that asked.
        In a team folder it's queued; elsewhere it waits for the person's OK."""
        lead = self.by_key(key)
        if lead.lead:
            raise CantAskHelpers("You're a helper: helpers can't ask helpers. Say in your answer what else is needed")
        if lead.status not in AT_WORK:
            raise CantAskHelpers(f"This run is {lead.status}: only a run at work can ask helpers")
        if not self.program.takes_messages:
            raise CantAskHelpers(f"{self.program.name} can't take messages while it works: helpers' answers couldn't reach it")
        path = self.store.get(page or lead.path).path
        if thread and not self._helpers_answer(lead, path, thread, reply_to):
            raise CantAskHelpers(
                "Ask each helper in a new thread (leave `thread` empty). `thread` and `reply_to` are only to go on from"
                " a helper's answer: its thread, and its answer's comment id"
            )
        comment = new_id()
        if thread:
            found = self.comments.reply(path, thread, ask, by, comment_id=comment, parent=reply_to or None)
        else:
            found = self.comments.start(path, ask, by, None, comment_id=comment)
        status: Status = "queued" if self.team_of(path) is not None else "waiting"
        choice = choice or self.defaults()["helper"]
        made = Run(secrets.token_hex(6), path, found.id, comment, lead.asker, lead.guest, status, now(), lead=lead.id)
        return self.add(replace(made, model=choice.model, effort=choice.effort))

    def _helpers_answer(self, lead: Run, page: str, thread: str, comment: str) -> bool:
        """Whether a comment is the answer of one of this run's helpers (to go on from, in its thread)."""
        helpers = {run.id for run in self.select("lead = ? AND path = ? AND thread = ?", lead.id, page, thread)}
        with contextlib.suppress(ThreadNotFound):
            return any(c.id == comment and c.run in helpers for c in self.comments.thread(page, thread).comments)
        return False

    def helpers_of(self, run_id: str) -> list[Run]:
        """The helpers a run asked, oldest first."""
        return [self._doing_now(run) for run in self.select("lead = ?", run_id)]

    def _tell_lead(self, helper_id: str) -> None:
        """A helper is over: what came of it (its answer, or how it ended) goes to the agent that asked it, as a
        message on its input, once (`told`). Until then, that agent hasn't answered (`Worker._answered`)."""
        found = self.select("id = ?", helper_id)
        if not found or found[0].status not in OVER or found[0].told or not (lead := found[0].lead):
            return
        helper = found[0]
        comment = helper.comment
        if helper.status == "answered":
            with contextlib.suppress(PageNotFound, ThreadNotFound):
                mine = [c.id for c in self.comments.thread(helper.path, helper.thread).comments if c.run == helper.id]
                comment = mine[-1] if mine else comment
        self.state.run(
            (
                "INSERT OR IGNORE INTO agent_steers (comment, run, created, helper) VALUES (?, ?, ?, ?)",
                (comment, helper.lead, now(), helper.id),
            ),
            ("UPDATE agent_runs SET told = ? WHERE id = ? AND told IS NULL", (now(), helper.id)),
        )
        with contextlib.suppress(RunNotFound):
            self.changed(self.get(lead))

    # ---- The plan's usage limit -------------------------------------------------------------------------------

    def go_on_after_limit(self) -> None:
        """Runs the plan's usage limit stopped go on once it has reset, unless the person turned that off."""
        if not self.after_limit():
            return
        for run in self.select("status = 'limited' AND resumes <= ?", now()):
            with contextlib.suppress(CantChangeRun):
                self._move(run.id, ("limited",), "queued", "gone on")

    def usage(self) -> tuple[tuple[Window, ...], float | None]:
        """The plan's usage limits as the latest run's log gave them, and when (none: no run has said, or
        another hub runs them)."""
        return (self.worker.limits, self.worker.limits_seen) if self.worker else ((), None)

    # ---- Telling others ------------------------------------------------------------------------------------------

    def changed(self, run: Run) -> None:
        """A run moved on: open pages hear of it, the agent that asked it (a helper's) hears what came of it,
        and the worker looks."""
        self.tell(run)
        if run.lead:
            self._tell_lead(run.id)
        if self._loop and self.worker:
            with contextlib.suppress(RuntimeError):  # the loop has closed: Pagefellow is stopping
                self._loop.call_soon_threadsafe(self.worker.wake.set)

    def tell(self, run: Run) -> None:
        """Tells open pages how far a run is, from any thread (routes and the worker's file reads run in threads)."""
        self.announce_soon([f"{CHANGED}{run.id}"])

    def announce_soon(self, news: list[str]) -> None:
        """Tells open pages, from any thread."""
        if self._loop is None:
            self.announce(news)
            return
        with contextlib.suppress(RuntimeError):
            self._loop.call_soon_threadsafe(self.announce, news)
