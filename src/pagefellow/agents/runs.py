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
- **What it runs with**, one of the program's models and efforts, and which of the person's MCP servers it
  gets besides Pagefellow's: the asker chooses for each ask, in the comment box (`asking_with`); without a
  choice, an ask keeps what the answer it follows ran with (a model's cache is its own), and a first ask
  takes the asker's default (the person's, or the guests': `defaults`, both set in the person's settings;
  until then the program's, with none of their servers). The servers to choose from are the program's
  word, which the hub that runs agents asks for every few hours and keeps (`servers`).
- **Unless it reaches an agent at work** (a program that `takes_messages`): a reply asking @agent while an
  ask above it on its branch is at work (queued or running, until it answers) is a message to that ask's
  agent (`Steer`), which takes it in at its next step and says what it'll do about it. Not a guest's whose
  asks wait for the person's OK: theirs waits, as a run of its own.
- **Also once it has answered, while it goes on** (a job it left running): its input stays open until
  nothing goes on (`Run.listens`), so a reply asking @agent there reaches it too. It stays answered (its
  answer can be gone on from, and Stop stops only what it's still at); what it says next is posted as its
  reply. One branch, one agent at a time (the person's call, 2026-12-12: three agents in one branch, each
  started by a reply under an answer whose agent still ran a job, looked broken).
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

- **An agent asks agents** with `@agent` in a comment it writes (`_asked_by_agent`), as many as it sees fit,
  anywhere (the person's call, 2026-12-11: no caps, no hard limits; they spend the plan's usage limit, which
  it can look up: `usage`). Each, a helper, is a run of its own, with the helpers' default; what came of it
  goes back to the agent that asked (`_tell_lead`), which answers once all have. One layer deep: a helper's
  `@agent` starts nothing. Stopping a run stops its helpers.
- **The plan's usage limit**: a run it stops waits (`limited`) and goes on by itself once it resets
  (`go_on_after_limit`), unless the person turned that off (`after_limit`); then they choose when (`resume`).

Who sees what: the person, every run's status and what it's doing; a guest, the status of runs on
the threads they see, and what it's doing only for their own (`Run.seen_by`).
"""

import asyncio
import contextlib
import contextvars
import copy
import json
import re
import secrets
from collections import defaultdict
from collections.abc import Callable, Generator
from dataclasses import asdict, replace
from datetime import UTC, datetime

from fastapi import FastAPI

from pagefellow.agents import CHANGED, Agents, NotAnAnswer, routes, tools
from pagefellow.agents.config import AgentsConfig
from pagefellow.agents.program import Asker, BadServer, Choice, Server, UnknownChoice, Window
from pagefellow.agents.run import (
    AT_WORK,
    COLUMNS,
    OVER,
    REACHABLE,
    UNFINISHED,
    CantChangeRun,
    Run,
    RunNotFound,
    Steer,
    now,
    row_of,
    run_of,
    run_of_session,
    servers_from,
    servers_kept,
)
from pagefellow.agents.schedules import Schedules
from pagefellow.agents.schemas import AgentAsk, AgentChoice, AgentRun, Effort, NoteSender, Status
from pagefellow.agents.steps import Timeline, short
from pagefellow.agents.worker import Worker, key_hash
from pagefellow.brand import SHORT_NAME
from pagefellow.comments import Comment, CommentStore, Origin, Thread, ThreadNotFound, parent_of, path_to
from pagefellow.history import Author
from pagefellow.pages import PageNotFound, PageStore
from pagefellow.sharing import Shares
from pagefellow.state import State

THEN_STOPPED = "then stopped"  # an answered run's activity: what it went on with, the person stopped

_MENTION = re.compile(r"(?<![\w@/.\\-])@agent\b(?!-)", re.IGNORECASE)
_FENCED = re.compile(r"^ {0,3}(```|~~~).*?^ {0,3}\1", re.MULTILINE | re.DOTALL)
_INLINE_CODE = re.compile(r"(`+)(?!`).+?(?<!`)\1(?!`)", re.DOTALL)


# While an agent's comment is posted through Pagefellow's MCP server: the key of the run that wrote it (`asked_by`).
_ASKING: contextvars.ContextVar[str | None] = contextvars.ContextVar("asking", default=None)


def mentions_agent(body: str) -> bool:
    """Whether a comment asks the agent: `@agent` in its text, not in code (`@agent` there is about it) nor written
    `\\@agent` (someone else's words, shared into a comment)."""
    return bool(_MENTION.search(_INLINE_CODE.sub("", _FENCED.sub("", body))))


def _server_of(kept: dict) -> Server:
    """One of the person's MCP servers, from what `keep_servers` kept."""
    text = lambda key: str(kept.get(key) or "")
    tools = lambda key: tuple(map(str, kept.get(key) or ()))
    return Server(text("name"), text("label"), text("where"), text("status"), tools("reads"), tools("others"), text("machine"))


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
        self._to_approve: set[str] = set()  # comments whose ask waits for the person's OK, while they're posted
        self._servers_file = config.logs / "servers.json"  # the person's MCP servers, as the program last listed them
        self._own = (SHORT_NAME,)  # Pagefellow's own server, which every ask gets (the person may have it set up too)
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
            if found.model and found.effort:
                servers = list(found.servers) if found.servers is not None else None
                return AgentChoice(model=found.model, effort=found.effort, servers=servers, read_only=found.read_only)
        return None

    @contextlib.contextmanager
    def asking_with(self, comment: str, choice: AgentChoice | None) -> Generator[None]:
        if choice:
            self._chosen[comment] = self.program.choice(choice.model, choice.effort, choice.servers, choice.read_only)
        try:
            yield
        finally:
            self._chosen.pop(comment, None)

    @contextlib.contextmanager
    def to_approve(self, comment: str) -> Generator[None]:
        self._to_approve.add(comment)
        try:
            yield
        finally:
            self._to_approve.discard(comment)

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
        if comment.schedule or not mentions_agent(comment.body):
            return
        if comment.author.agent:
            self._asked_by_agent(page, thread, comment)
            return
        status: Status = "queued"
        if comment.author.guest:
            access = self.shares.access(comment.author.name, page)
            allowed = access.agent if access else "off"
            if allowed == "off":
                return
            status = "waiting" if allowed == "approve" else "queued"
        elif comment.id in self._to_approve:
            status = "waiting"
        at_work = self._at_work_above(page, thread, comment) if status == "queued" and self.program.takes_messages else None
        if at_work and self._steer(at_work, comment):
            return
        # The asker's choice, else what the nearest ask or answer above it ran with, else the asker's default. A guest's
        # servers are always the guests' default: not the person's above, which guests aren't shown.
        asker: Asker = "guest" if comment.author.guest else "person"
        choice = self._chosen.get(comment.id) or self._choice_above(page, thread, comment) or self.defaults()[asker]
        choice = self.with_servers(replace(choice, servers=None, read_only=False) if asker == "guest" else choice, asker)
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
            servers=choice.servers,
            read_only=choice.read_only,
        )
        self.add(run)

    def add(self, run: Run, *with_it: tuple[str, tuple]) -> Run:
        """A new ask, as it's kept; `with_it`: statements kept in the same transaction (the worker may start the run
        as soon as it exists, so what it needs to know of the run is there by then)."""
        kept = row_of(run)
        self.state.run((f"INSERT INTO agent_runs ({', '.join(COLUMNS)}) VALUES ({', '.join('?' * len(COLUMNS))})", kept), *with_it)
        self.changed(run)
        return run

    def _at_work_above(self, page: str, thread: Thread, comment: Comment) -> Run | None:
        """The ask nearest above a comment on its branch whose agent a reply reaches (`REACHABLE`: at work, or
        answered and still going on), if any."""
        above = {c.id for c in self._above(thread, comment)}
        found = [run for run in self.select(f"path = ? AND thread = ? AND {REACHABLE}", page, thread.id) if run.comment in above]
        return found[-1] if found else None

    def _steer(self, run: Run, comment: Comment) -> bool:
        """A reply goes to an agent at work, if it still is (one statement: it may answer just now, and then
        takes nothing more: `Worker._answered`; or, answered, its input may end just now: `Worker._close_input`).
        False: it isn't reachable, so the reply is an ask of its own."""
        reachable = f"EXISTS (SELECT 1 FROM agent_runs WHERE id = ? AND {REACHABLE})"
        insert = f"INSERT INTO agent_steers (comment, run, created) SELECT ?, ?, ? WHERE {reachable}"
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
        """What asks run with unless the asker chooses: the person's, guests', helpers'. One set before servers could be
        chosen gets the program's default's (for Claude Code, none); a program's that doesn't say (None) gives all."""
        kept: dict[Asker, Choice] = {"helper": self.program.defaults["person"], **self.program.defaults}  # one without a helpers' default
        for who, model, effort, servers, read_only in self.state.rows("SELECT who, model, effort, servers, read_only FROM agent_defaults"):
            with contextlib.suppress(UnknownChoice, BadServer):  # a model the program no longer offers: its own default
                if who in kept:
                    chosen = self.program.choice(model, effort, servers_from(servers), bool(read_only))
                    kept[who] = chosen if chosen.servers is not None else replace(chosen, servers=kept[who].servers)
        return kept

    def set_defaults(self, person: Choice, guest: Choice, helper: Choice | None = None) -> dict[Asker, Choice]:
        """New defaults; one that doesn't say which servers keeps the ones it had."""
        upsert = (
            "INSERT INTO agent_defaults (who, model, effort, servers, read_only) VALUES (?, ?, ?, ?, ?) ON CONFLICT (who) DO UPDATE SET"
            " model = excluded.model, effort = excluded.effort, servers = excluded.servers, read_only = excluded.read_only"
        )
        given: tuple[tuple[Asker, Choice], ...] = (("person", person), ("guest", guest), *((("helper", helper),) if helper else ()))
        chosen = [(who, self.with_servers(choice, who)) for who, choice in given]
        rows = ((who, choice.model, choice.effort, servers_kept(choice.servers), int(choice.read_only)) for who, choice in chosen)
        self.state.run(*((upsert, row) for row in rows))
        return self.defaults()

    def with_servers(self, choice: Choice, asker: Asker) -> Choice:
        """A choice that says which servers: as it is; one that doesn't (made before they could be chosen), with the asker's
        default's, only to read with if either says so."""
        if choice.servers is not None:
            return choice
        default = self.defaults()[asker]
        return replace(choice, servers=default.servers, read_only=choice.read_only or default.read_only)

    # ---- The person's MCP servers, to choose from: the program's word, kept ----------------------------------

    def servers(self) -> list[Server]:
        """The person's MCP servers an ask may be given besides Pagefellow's, as the program last listed them (the hub
        that runs agents asks every few hours: `Worker`); [] if it never did."""
        try:
            kept = json.loads(self._servers_file.read_text())
            return [_server_of(server) for server in kept["servers"] if server.get("name") not in self._own]
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return []

    def servers_listed(self) -> float | None:
        """When the program last listed them (Unix time), if it did, their tools too (not noted until 2026-12-24)."""
        try:
            whole = all("reads" in server for server in json.loads(self._servers_file.read_text())["servers"])
            return self._servers_file.stat().st_mtime if whole else None
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def check_servers(self) -> None:
        """Asks the program again where they stand, and waits for it (another hub runs the agents: nothing, it asks)."""
        if self.worker:
            self.worker.check_servers()

    def keep_servers(self, servers: list[Server]) -> None:
        """What the program said, in place of what it said before (only what `Server` holds: never a server's settings).
        One that didn't connect this time says no tools: it keeps those it had, so an ask that may only read still can
        once it's back."""
        had = {server.name: server for server in self.servers()}
        servers = [
            replace(server, reads=had[server.name].reads, others=had[server.name].others)
            if server.status != "connected" and not (server.reads or server.others) and server.name in had
            else server
            for server in servers
        ]
        kept = {"servers": [asdict(server) for server in servers]}
        self._servers_file.parent.mkdir(parents=True, exist_ok=True)
        new = self._servers_file.with_suffix(".new")
        new.write_text(json.dumps(kept))
        new.replace(self._servers_file)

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

    def sent_by(self, name: str) -> NoteSender | None:
        """The run whose agent sent a message, from the sending session's name (`run.session_name`): where it was
        asked. None: no run of this hub's (another hub's, a terminal's, one from before names said the run)."""
        run_id = run_of_session(name)
        found = self.select("id = ?", run_id) if run_id else []
        if not found:
            return None
        run = found[0]
        try:
            page = self.store.get(run.path)
            thread = self.comments.thread(page.path, run.thread)
        except (PageNotFound, ThreadNotFound):
            return None
        ask = next((c.body for c in thread.comments if c.id == run.comment), "")
        return NoteSender(run=run.id, path=page.path, thread=run.thread, title=page.title, ask=short(ask, 300))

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
            self.state.run(("UPDATE agent_runs SET activity = ?, listens = 0 WHERE id = ?", (THEN_STOPPED, run_id)))
            self.worker.stop(run)
            self.changed(run)
            return self.get(run_id)
        stopped = self._move(run_id, UNFINISHED, "stopped", "stopped", finished=True)
        if self.worker:
            self.worker.stop(stopped)
        for helper in self.select(f"lead = ? AND status IN ({', '.join('?' * len(UNFINISHED))})", run_id, *UNFINISHED):
            with contextlib.suppress(CantChangeRun):  # the helpers it asked go with it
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
        return self.offered(run.model, run.effort, run.servers, run.read_only)

    def offered(
        self, model: str | None, effort: Effort | None, servers: tuple[str, ...] | None = None, read_only: bool = False
    ) -> Choice | None:
        """That model and effort (and servers), if both are given and the program (still) offers them."""
        with contextlib.suppress(UnknownChoice, BadServer):
            return self.program.choice(model, effort, servers, read_only) if model and effort else None
        return None

    # ---- An agent asks agents --------------------------------------------------------------------------------

    @contextlib.contextmanager
    def asked_by(self, key: str) -> Generator[None]:
        token = _ASKING.set(key or None)
        try:
            yield
        finally:
            _ASKING.reset(token)

    def by_key(self, key: str) -> Run | None:
        """The run whose agent has this key to Pagefellow's MCP server (`Worker._begin`), if any."""
        found = self.select("key = ?", key_hash(key)) if key else []
        return found[0] if found else None

    def _asked_by_agent(self, page: str, thread: Thread, comment: Comment) -> None:
        """An agent's comment asks @agent: if a run of this hub at work wrote it (its key came with it, `asked_by`),
        and it isn't a helper itself, a helper answers it, straight away, wherever it is. A reply that reaches an
        agent at work on its branch steers it, as a person's does, unless that's the run that wrote it, or one that may
        do more with the person's servers than the run that wrote it (`Choice.read_only`): then a helper answers it."""
        lead = self.by_key(_ASKING.get() or "")
        if lead is None or lead.lead or lead.status not in AT_WORK or not self.program.takes_messages:
            return  # not one of this hub's runs, a helper (one layer deep), or one that couldn't take what comes back
        at_work = self._at_work_above(page, thread, comment)
        may_steer = at_work and at_work.id != lead.id and (at_work.read_only or not lead.read_only)
        if at_work and may_steer and self._steer(at_work, comment):
            return
        defaults = self.defaults()
        choice = defaults["helper"]
        given = defaults["guest"] if lead.guest else choice  # its servers. A guest's ask: never more than guests get
        read_only = given.read_only or lead.read_only  # nor may it do more with them than the agent that asks it
        made = Run(secrets.token_hex(6), page, thread.id, comment.id, lead.asker, lead.guest, "queued", now(), lead=lead.id)
        self.add(replace(made, model=choice.model, effort=choice.effort, servers=given.servers, read_only=read_only))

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
