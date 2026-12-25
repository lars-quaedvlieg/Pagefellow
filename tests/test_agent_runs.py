"""@agent in comments: who may ask, what the agent is started with, and its answer in the thread."""

import json
import os
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path

import pytest
from conftest import STATUS, wait_for
from fastapi.testclient import TestClient
from people import ADA, signed_in, visitor

from pagefellow.agents import claude, worker
from pagefellow.agents.claude import servers as claude_servers
from pagefellow.agents.claude.log import ClaudeLog, doing
from pagefellow.agents.config import AgentsConfig
from pagefellow.agents.program import AgentProgram, Server
from pagefellow.agents.run import Run, run_of_session, session_name
from pagefellow.agents.runs import AgentRuns, mentions_agent
from pagefellow.agents.worker import AGENT
from pagefellow.app import create_app
from pagefellow.brand import AGENT_HEADER, NAME, RUN_HEADER, SHORT_NAME
from pagefellow.comments import CommentStore
from pagefellow.history import Author
from pagefellow.pages import PageStore
from pagefellow.sharing import Shares
from pagefellow.state import State

FOURIER = "notes/fourier"


def comments_url(page: str = FOURIER, *rest: str) -> str:
    return "/api/comments" + "".join(f"/{part}" for part in rest) + f"?page={page}"


# ---- Asking --------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("body", "asks"),
    [
        ("@agent what does this mean?", True),
        ("Could you look, @Agent?", True),
        ("(@agent) tighten this", True),
        ("Thanks!\n\n@agent: and the next one", True),
        ("mail me at me@agent.example", False),
        ("the @agents are busy", False),
        ("@agent-pi run it", False),
        ("write `@agent` to ask it", False),
        ("```\n@agent in code\n```", False),
        ("> ask \\@agent to do it", False),
        ("no one asked", False),
    ],
)
def test_a_comment_asks_the_agent_with_at_agent_outside_code(body: str, asks: bool):
    assert mentions_agent(body) is asks


def test_what_a_run_is_doing_is_said_in_a_few_words():
    assert doing("Bash", {"command": "uv run pytest -q", "description": "Run the tests"}) == "Running: Run the tests"
    assert doing("Edit", {"file_path": "/home/someone/projects/site/src/api.py"}) == "Editing api.py"
    assert doing(f"mcp__{SHORT_NAME}__edit_page", {"path": "notes/fourier"}) == "Edit page notes/fourier"
    to = f"{NAME}: Home · 0a1b2c3d4e5f"  # another agent's session: its name says its run
    assert doing("SendMessage", {"to": to, "message": "Hold dev"}) == f"Messaging {to}"
    assert doing("mcp__weather__get_forecast", {"city": "x"}) == "Get forecast (weather)"
    assert doing("WebSearch", {"query": "stratego"}) == "Searching the web: stratego"
    assert len(doing("Bash", {"command": "x" * 500})) <= 100


def test_its_log_gives_its_conversation_what_it_does_and_its_answer():
    progress = ClaudeLog()
    progress.read(json.dumps({"type": "system", "subtype": "init", "session_id": "s-1"}))
    assert progress.read(
        json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": "/a/b.md"}}]}})
    )
    assert progress.activity == "Reading b.md"
    assert not progress.read("not json")
    progress.read(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "Done.", "session_id": "s-1"}))
    assert (progress.session, progress.results, progress.activity) == ("s-1", [("Done.", False)], "")
    failed = ClaudeLog()
    failed.read(json.dumps({"type": "result", "subtype": "error_max_turns", "is_error": True}))
    assert failed.results == [("Stopped: error max turns", True)]


def started(task: str, what: str, background: bool = True) -> dict:
    return {"type": "system", "subtype": "task_started", "task_id": task, "description": what, "is_backgrounded": background}


def ended(task: str) -> dict:
    return {"type": "system", "subtype": "task_notification", "task_id": task, "status": "completed"}


def result(text: str, turns: int = 3) -> dict:
    return {"type": "result", "subtype": "success", "is_error": False, "result": text, "num_turns": turns, "session_id": "sess-1"}


def test_its_log_says_which_jobs_it_left_running_and_a_turn_that_did_nothing_is_no_answer():
    progress = ClaudeLog()
    for event in [started("t1", "Run the tests", background=False), started("t2", "Deploy Pagefellow"), result("Deploying.")]:
        progress.read(json.dumps(event))
    assert progress.waiting_for() == "Still running: Deploy Pagefellow"
    assert progress.read(json.dumps(ended("t2"))) and progress.waiting_for() == ""
    # Resuming a conversation whose earlier run left a job running, Claude Code first closes it off: 0 turns, no text.
    assert not progress.read(json.dumps(result("", turns=0)))
    assert progress.results == [("Deploying.", False)]


def test_a_command_moved_to_the_background_as_it_ran_long_is_a_job_it_left_running():
    """Claude Code moves a command that runs past its time limit to the background: it says so in the call's
    result (and with `task_updated`), not with a backgrounded `task_started`."""
    progress = ClaudeLog()
    call = {"type": "tool_use", "id": "c1", "name": "Bash", "input": {"command": "deploy/check.sh", "description": "Run every check"}}
    moved = {
        "type": "user",
        "timestamp": "2026-12-14T15:10:00Z",
        "message": {"content": [{"type": "tool_result", "tool_use_id": "c1", "content": "…"}]},
        "tool_use_result": {"backgroundTaskId": "t1", "backgroundOutputPath": "/tmp/t1.output", "timedOutAfterMs": 600000},
    }
    for event in [
        {"type": "system", "subtype": "init", "session_id": "s-1"},
        {"type": "assistant", "timestamp": "2026-12-14T15:00:00Z", "message": {"content": [call]}},
        started("t1", "Run every check", background=False),
        {"type": "system", "subtype": "task_updated", "task_id": "t1", "patch": {"is_backgrounded": True}},
        moved,
        result("Checking."),
    ]:
        progress.read(json.dumps(event))
    assert progress.waiting_for() == "Still running: Run every check" and not progress.idle()
    assert progress.read(json.dumps(ended("t1"))) and progress.waiting_for() == "" and progress.idle()


# ---- Running, with a launcher that writes what Claude Code would ---------------------------------------


Script = Callable[[Run, list[str]], list[dict] | None]


ECHO = "echo"  # the session Pagefellow named (`--session-id`), as Claude Code takes it


def answering(text: str = "Here's the answer.", session: str = "sess-1") -> Script:
    def script(run: Run, command: list[str]) -> list[dict]:
        named = command[command.index("--session-id") + 1] if session == ECHO else session
        return [
            {"type": "system", "subtype": "init", "session_id": named},
            {
                "type": "assistant",
                "message": {"content": [{"type": "tool_use", "name": f"mcp__{SHORT_NAME}__read_page", "input": {"path": run.path}}]},
            },
            {"type": "result", "subtype": "success", "is_error": False, "result": text, "session_id": named},
        ]

    return script


class FakeLauncher:
    def __init__(self, script: Script):
        self.script = script
        self.started: list[dict] = []
        self.stopped: list[str] = []
        self.running: set[str] = set()

    def start(self, run: Run, command: list[str], cwd: Path, prompt: Path, log: Path, *, follow: bool = False) -> None:
        told = json.loads(prompt.read_text().splitlines()[0])["message"]["content"] if follow else prompt.read_text()
        self.started.append({"run": run, "command": command, "cwd": cwd, "prompt": told, "input": prompt, "follow": follow})
        events = self.script(run, command)
        if events is None:  # keeps going until stopped
            self.running.add(run.id)
            log.write_text("")
        else:
            log.write_text("".join(json.dumps(e) + "\n" for e in events))

    def stop(self, run: Run) -> None:
        self.stopped.append(run.id)
        self.running.discard(run.id)

    def active(self, run: Run) -> bool:
        return run.id in self.running


def make_hub(content: Path, certs: str, tmp_path: Path, launcher: FakeLauncher | None, program: AgentProgram | None = None):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text("<div id=root></div>")
    agents = AgentsConfig(launcher, logs=tmp_path / "runs")
    return create_app(content, dist, signin=signed_in(certs), agents_config=replace(agents, program=program) if program else agents)


def runs_on(local: TestClient, page: str = FOURIER) -> list[dict]:
    return [run for thread in local.get(comments_url(page)).json() for run in thread["runs"]]


def test_the_persons_ask_runs_with_full_access_and_its_answer_is_its_reply(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("It's a *Fourier* series."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        thread = local.post(comments_url(), json={"body": "@agent what is this page about?"}).json()
        replies = wait_for(lambda: (t := local.get(comments_url()).json()[0])["comments"][1:] and t["comments"])
        assert replies[1]["author"] == {"name": "Agent", "agent": True, "guest": False}
        assert replies[1]["body"] == "It's a *Fourier* series."
        [run] = runs_on(local)
        assert run["status"] == "answered" and run["comment"] == thread["comments"][0]["id"] and run["session"] == "sess-1"
    [started] = launcher.started
    command = started["command"]
    assert "--dangerously-skip-permissions" in command and "--restricted" not in command
    assert "--session-id" in command and "--resume" not in command
    hub = json.loads(command[command.index("--mcp-config") + 1])["mcpServers"][SHORT_NAME]
    key = hub["headers"].pop(RUN_HEADER)  # its own: what it writes is known to be its (agent teams)
    assert hub["url"].endswith("/api/mcp") and hub["headers"] == {AGENT_HEADER: "Agent"} and len(key) >= 32
    assert started["cwd"] == Path.home()
    assert "what is this page about?" in started["prompt"] and FOURIER in started["prompt"]
    asked = thread["comments"][0]["id"]
    assert f"(comment `{asked}` in thread `{thread['id']}`;" in started["prompt"]  # to find itself in list_comments


def test_a_picture_attached_to_an_ask_reaches_the_agent_as_a_file_it_can_open(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("A white one, then."))
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        picture = local.post("/api/files", params={"name": "hers.gif", "any_file": True}, content=b"GIF89a hers").json()
        local.post(comments_url(), json={"body": f"@agent like this one\n\n![hers]({picture['url']})"})
        wait_for(lambda: launcher.started)
    [started] = launcher.started
    assert f"![hers]({picture['url']})" in started["prompt"]
    told = started["command"][started["command"].index("--append-system-prompt") + 1]
    assert f"`{content}/.files/<name>`" in told  # where that is on this machine
    assert (content / ".files" / picture["name"]).read_bytes() == b"GIF89a hers"


def test_a_later_ask_in_the_thread_forks_its_conversation_with_what_it_has_not_seen(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("First answer."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        thread = local.post(comments_url(), json={"body": "@agent first question"}).json()
        wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 2)
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "an aside, no ask"})
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent and a second one"})
        wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 5)
    _, second = launcher.started
    command = second["command"]
    assert command[command.index("--resume") + 1] == "sess-1" and "--fork-session" in command  # a conversation of its own
    assert command[command.index("--session-id") + 1] != "sess-1"
    assert "an aside, no ask" in second["prompt"] and "and a second one" in second["prompt"]
    assert "first question" not in second["prompt"] and "First answer." not in second["prompt"]  # it has those


def ask(local: TestClient, thread: str, body: str, parent: str | None = None) -> dict:
    """A reply in the thread (after `parent`: a branch from there); the comment."""
    made = local.post(comments_url(FOURIER, thread, "replies"), json={"body": body, "parent": parent}).json()
    return made["comments"][-1]


def comments_of(local: TestClient, thread: str) -> list[dict]:
    return next(t for t in local.get(comments_url()).json() if t["id"] == thread)["comments"]


def test_an_ask_can_branch_from_any_answer_and_forks_that_answers_conversation(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("An answer.", ECHO))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        thread = local.post(comments_url(), json={"body": "@agent step one"}).json()
        first = wait_for(lambda: (c := comments_of(local, thread["id"]))[1:] and c[1])
        second_ask = ask(local, thread["id"], "@agent step two")
        second = wait_for(lambda: (c := comments_of(local, thread["id"]))[3:] and c[3])
        branch = ask(local, thread["id"], "@agent step two, another way", parent=first["id"])  # from step one
        wait_for(lambda: len(comments_of(local, thread["id"])) == 6)
        runs = {run["comment"]: run for run in runs_on(local)}
        comments = comments_of(local, thread["id"])
    one, two, other = launcher.started
    session_of = lambda started: started["command"][started["command"].index("--session-id") + 1]
    assert second["parent"] == second_ask["id"] and second["run"] == runs[second_ask["id"]]["id"]  # an answer follows its ask
    assert first["run"] == runs[thread["comments"][0]["id"]]["id"]
    assert two["command"][two["command"].index("--resume") + 1] == session_of(one)
    assert other["command"][other["command"].index("--resume") + 1] == session_of(one)  # step one's, not step two's
    assert (
        "another way" in other["prompt"]
        and "step two\n" not in other["prompt"]
        and "step two" not in other["prompt"].replace("step two, another way", "")
    )
    assert len({session_of(one), session_of(two), session_of(other)}) == 3  # each its own
    assert comments[-1]["parent"] == branch["id"]  # the branch's answer follows the branch's ask


def test_a_reply_after_a_comment_not_in_the_thread_is_refused(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        thread = local.post(comments_url(), json={"body": "Hm"}).json()
        refused = local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "x", "parent": "nowhere1"})
        assert refused.status_code == 422 and len(comments_of(local, thread["id"])) == 1


def transcript_of(tmp_path: Path, session: str, tokens: int, idle_minutes: float) -> Path:
    """A Claude Code transcript whose last step sent `tokens`, `idle_minutes` ago."""
    file = tmp_path / "claude-projects" / "-home-someone" / f"{session}.jsonl"
    file.parent.mkdir(parents=True, exist_ok=True)
    usage = {"input_tokens": 10, "cache_read_input_tokens": tokens - 2_010, "cache_creation_input_tokens": 2_000, "output_tokens": 300}
    step = {"type": "assistant", "message": {"model": "claude-opus-5-5", "usage": usage}}  # a model no longer offered: still priced
    file.write_text(json.dumps({"type": "user"}) + "\n" + json.dumps(step) + "\n")
    then = time.time() - idle_minutes * 60
    os.utime(file, (then, then))
    return file


@pytest.fixture
def transcripts(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(claude, "PROJECTS", tmp_path / "claude-projects")
    return tmp_path


def ask_twice(local: TestClient) -> str:
    """A first ask, answered; then a follow-up: the thread."""
    thread = local.post(comments_url(), json={"body": "@agent first question"}).json()
    wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 2)
    local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent and a follow-up"})
    return thread["id"]


@pytest.mark.parametrize(("tokens", "idle", "cold"), [(400_000, 90, True), (400_000, 20, False), (20_000, 90, False)])
def test_a_follow_up_to_a_big_conversation_idle_past_the_caches_hour_waits_for_the_person(
    content: Path,
    certs: str,
    tmp_path: Path,
    transcripts: Path,
    tokens: int,
    idle: int,
    cold: bool,
    looks,
):
    transcript_of(tmp_path, "sess-1", tokens, idle)
    launcher = FakeLauncher(answering("First answer."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        ask_twice(local)
        if not cold:  # still cached, or cheap to cache again: it goes on
            wait_for(lambda: [r["status"] for r in runs_on(local)] == ["answered", "answered"])
            return
        _, held = wait_for(lambda: (runs := runs_on(local))[1:] and runs[1]["status"] == "cold" and runs)
        assert held["activity"] == (
            "Last used 90 min ago, so its cache has expired: going on writes its 400k tokens to the cache again (about $3.20 at API prices)"
        )
        looks.looked(local.app.state.agents)
        assert len(launcher.started) == 1  # it waits
        assert local.post(f"/api/agent-runs/{held['id']}/resume").json()["status"] == "queued"
        wait_for(lambda: runs_on(local)[1]["status"] == "answered")
    command = launcher.started[1]["command"]
    assert command[command.index("--resume") + 1] == "sess-1"  # the same conversation, as asked


def test_a_cold_follow_up_can_start_a_new_conversation_pointed_at_the_old_one(content: Path, certs: str, tmp_path: Path, transcripts: Path):
    old = transcript_of(tmp_path, "sess-1", 400_000, 120)
    sessions = iter(["sess-1", "sess-2", "sess-2"])
    launcher = FakeLauncher(lambda run, command: answering("An answer.", next(sessions))(run, command))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        thread = ask_twice(local)
        _, held = wait_for(lambda: (runs := runs_on(local))[1:] and runs[1]["status"] == "cold" and runs)
        assert local.post(f"/api/agent-runs/{held['id']}/approve").status_code == 409  # not a guest's
        moved = local.post(f"/api/agent-runs/{held['id']}/fresh").json()
        assert (moved["status"], moved["fresh"]) == ("queued", True)
        wait_for(lambda: runs_on(local)[1]["status"] == "answered")
        assert runs_on(local)[1]["session"] == "sess-2"
        transcript_of(tmp_path, "sess-2", 60_000, 0)  # the new one, just used
        local.post(comments_url(FOURIER, thread, "replies"), json={"body": "@agent one more"})
        wait_for(lambda: [r["status"] for r in runs_on(local)] == ["answered"] * 3)
    _, afresh, later = launcher.started
    command = afresh["command"]
    assert "--resume" not in command and command[command.index("--session-id") + 1] != "sess-1"
    prompt = afresh["prompt"]
    assert "first question" in prompt and "and a follow-up" in prompt  # the whole thread, the agent's answer too
    assert "An answer." in prompt and "`sess-1`" in prompt and str(old) in prompt
    assert later["command"][later["command"].index("--resume") + 1] == "sess-2"  # later asks go on with the new one


def test_a_cold_follow_up_can_be_cancelled(content: Path, certs: str, tmp_path: Path, transcripts: Path):
    transcript_of(tmp_path, "sess-1", 400_000, 120)
    launcher = FakeLauncher(answering("First answer."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        ask_twice(local)
        _, held = wait_for(lambda: (runs := runs_on(local))[1:] and runs[1]["status"] == "cold" and runs)
        assert local.post(f"/api/agent-runs/{held['id']}/stop").json()["status"] == "stopped"
        assert local.post(f"/api/agent-runs/{held['id']}/resume").status_code == 409
    assert len(launcher.started) == 1


def test_an_agents_own_comment_never_asks_and_a_hub_without_a_launcher_only_notes_asks(content: Path):
    store = PageStore(content)
    comments = CommentStore(store)
    state = State(content)
    runs = AgentRuns(AgentsConfig(), state, comments, store, Shares(state))  # no launcher: dev
    comments.start(FOURIER, "@agent, as an agent, asking", AGENT, None)
    comments.start(FOURIER, "@agent please", Author("Sam", agent=False), None)
    [run] = runs.of(FOURIER)
    assert (run.status, run.asker, run.guest) == ("queued", "Sam", False)  # for prod to run


def test_a_run_that_ends_without_an_answer_failed_and_can_be_tried_again(content: Path, certs: str, tmp_path: Path):
    attempts: list[int] = []

    def script(run: Run, command: list[str]) -> list[dict]:
        attempts.append(1)
        if len(attempts) == 1:
            (tmp_path / "runs" / f"{run.id}.err").write_text("Error: something broke\n")
            return [{"type": "system", "subtype": "init", "session_id": "s"}]
        return answering("Fine now.")(run, command)

    app = make_hub(content, certs, tmp_path, FakeLauncher(script))
    with TestClient(app) as local:
        local.post(comments_url(), json={"body": "@agent go"})
        [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "failed"])
        assert run["activity"] == "It stopped before answering: Error: something broke"
        assert local.post(f"/api/agent-runs/{run['id']}/retry").json()["status"] == "queued"
        wait_for(lambda: runs_on(local)[0]["status"] == "answered")
        assert local.post(f"/api/agent-runs/{run['id']}/approve").status_code == 409  # not a waiting one


def test_a_run_tried_again_says_why_it_stopped_this_time(content: Path, certs: str, tmp_path: Path):
    """systemd writes a new error over the old one without shortening the file: what's left of the first
    try mustn't be taken for why the second stopped."""

    def script(run: Run, command: list[str]) -> list[dict]:
        if len(launcher.started) == 1:
            (tmp_path / "runs" / f"{run.id}.err").write_text("Error: something broke\n")
        return [{"type": "system", "subtype": "init", "session_id": "s"}]

    launcher = FakeLauncher(script)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        local.post(comments_url(), json={"body": "@agent go"})
        [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "failed"])
        assert run["activity"] == "It stopped before answering: Error: something broke"
        local.post(f"/api/agent-runs/{run['id']}/retry")
        wait_for(lambda: runs_on(local)[0]["activity"] == "It stopped before answering")


def test_the_person_stops_a_running_agent_and_it_posts_nothing(content: Path, certs: str, tmp_path: Path, looks):
    launcher = FakeLauncher(lambda run, command: None)  # works until stopped
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        local.post(comments_url(), json={"body": "@agent take your time"})
        [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        assert local.post(f"/api/agent-runs/{run['id']}/stop").json()["status"] == "stopped"
        # Stopped by the request, and maybe again by the run's follower if it looked in between: harmless.
        wait_for(lambda: launcher.stopped and set(launcher.stopped) == {run["id"]})
        looks.looked(local.app.state.agents, follows=True)  # its follower is over: it posted nothing
        [thread] = local.get(comments_url()).json()
        assert len(thread["comments"]) == 1 and thread["runs"][0]["status"] == "stopped"


def test_asks_run_side_by_side_none_waits_for_another(content: Path, certs: str, tmp_path: Path):
    first: list[str] = []

    def script(run: Run, command: list[str]) -> list[dict] | None:
        if not first:  # the first keeps going until stopped
            first.append(run.id)
            return None
        return answering("Answered while the other works.")(run, command)

    launcher = FakeLauncher(script)
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        local.post(comments_url(), json={"body": "@agent a long job"})
        wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        local.post(comments_url(), json={"body": "@agent a quick question"})
        wait_for(lambda: sorted(r["status"] for r in runs_on(local)) == ["answered", "running"])
        local.post(f"/api/agent-runs/{first[0]}/stop")
    assert len(launcher.started) == 2


def write(log: Path, *events: dict) -> None:
    with log.open("a") as f:
        f.write("".join(json.dumps(e) + "\n" for e in events))


def test_a_turn_that_did_nothing_before_the_answer_is_not_taken_for_it(content: Path, certs: str, tmp_path: Path):
    nothing = {"type": "system", "subtype": "task_notification", "task_id": "old", "status": "stopped", "reason": "unfinished_at_resume"}
    launcher = FakeLauncher(lambda run, command: [nothing, result("", turns=0), result("The real answer.")])
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        local.post(comments_url(), json={"body": "@agent go on"})
        wait_for(lambda: runs_on(local)[0]["status"] == "answered")
        [thread] = local.get(comments_url()).json()
    assert [c["body"] for c in thread["comments"][1:]] == ["The real answer."]


def test_a_job_left_running_after_the_answer_is_reported_in_another_reply(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)  # its unit runs until the test ends it
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        local.post(comments_url(), json={"body": "@agent deploy it"})
        [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        log = tmp_path / "runs" / f"{run['id']}.jsonl"
        init = {"type": "system", "subtype": "init", "session_id": "sess-1"}
        write(log, init, started("t1", "Deploy Pagefellow"), result("Deploying; I'll report back."))
        wait_for(lambda: runs_on(local)[0]["status"] == "answered" and runs_on(local)[0]["activity"] == "Still running: Deploy Pagefellow")
        write(log, ended("t1"), result("It's live."))
        wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 3)
        launcher.running.discard(run["id"])  # it has nothing left to do: its unit ends
        wait_for(lambda: runs_on(local)[0]["activity"] == "")
        [thread] = local.get(comments_url()).json()
    assert [c["body"] for c in thread["comments"][1:]] == ["Deploying; I'll report back.", "It's live."]
    assert thread["runs"][0]["status"] == "answered"


class GoingOn:
    """A run that has answered (its job left running) and goes on: its unit, its log, its thread."""

    def __init__(self, local: TestClient, launcher: FakeLauncher, tmp_path: Path):
        self.local, self.launcher = local, launcher
        self.thread = local.post(comments_url(), json={"body": "@agent build it"}).json()["id"]
        self.ask = comments_of(local, self.thread)[0]["id"]
        self.id = wait_for(lambda: self.run["status"] == "running" and self.run["id"])
        self.log = tmp_path / "runs" / f"{self.id}.jsonl"
        write(self.log, INIT, started("t1", "Copy the code"), result("Copying; I'll build it next."))
        wait_for(lambda: self.run["phase"] == "waiting")

    @property
    def run(self) -> dict:
        return next((r for r in runs_on(self.local) if r["comment"] == self.ask), {"status": None})

    def next_turn(self) -> None:
        """Its job is done: the turn that takes, in which it builds."""
        build = {"type": "tool_use", "id": "b1", "name": "Bash", "input": {"command": "npm run build", "description": "Build the app"}}
        write(self.log, ended("t1"), INIT, {"type": "assistant", "timestamp": "2026-12-10T16:53:00Z", "message": {"content": [build]}})
        wait_for(lambda: self.run["phase"] == "tool")

    def ends(self) -> None:
        self.launcher.running.discard(self.id)
        wait_for(lambda: self.run["phase"] is None)


INIT = {"type": "system", "subtype": "init", "session_id": "sess-1"}


def first_goes_on(text: str = "An answer.") -> Script:
    """The first ask's agent runs until it's stopped (its log is the test's to write); later ones answer."""
    asked: list[str] = []

    def script(run: Run, command: list[str]) -> list[dict] | None:
        asked.append(run.id)
        return None if len(asked) == 1 else answering(text, ECHO)(run, command)

    return script


def test_a_run_that_goes_on_after_its_answer_says_what_it_does_and_can_be_stopped(content: Path, certs: str, tmp_path: Path, looks):
    launcher = FakeLauncher(first_goes_on())
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        going = GoingOn(local, launcher, tmp_path)
        going.next_turn()
        assert (going.run["status"], going.run["activity"]) == ("answered", "Running: Build the app")
        stopped = local.post(f"/api/agent-runs/{going.id}/stop")
        assert stopped.status_code == 200 and launcher.stopped == [going.id]
        assert (stopped.json()["status"], stopped.json()["phase"], stopped.json()["activity"]) == ("answered", None, "then stopped")
        write(going.log, result("Built."))  # what it still said as it was stopped
        looks.looked(local.app.state.agents, follows=True)
        assert len(comments_of(local, going.thread)) == 2 and going.run["activity"] == "then stopped"
        assert local.post(f"/api/agent-runs/{going.id}/stop").status_code == 409  # it's over
        ask(local, going.thread, "@agent go on with it")
        wait_for(lambda: len(comments_of(local, going.thread)) == 4)
    [_, again] = launcher.started
    assert again["command"][again["command"].index("--resume") + 1] == "sess-1"  # it did answer: that can be gone on from


def test_a_report_comes_after_what_was_written_meanwhile_and_a_follow_up_to_it_is_told_that(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(first_goes_on("Noted."))
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        going = GoingOn(local, launcher, tmp_path)
        going.next_turn()
        ask(local, going.thread, "Only for one person, please")
        write(going.log, result("Built: try it."))
        report = wait_for(lambda: (c := comments_of(local, going.thread))[3:] and c[3])
        wait_for(lambda: not going.run["listens"])  # nothing goes on: its input ends, and its program with it
        going.ends()
        comments = comments_of(local, going.thread)
        ask(local, going.thread, "@agent it doesn't work", parent=report["id"])
        wait_for(lambda: len(comments_of(local, going.thread)) == 6)
    assert [c["body"] for c in comments] == [
        "@agent build it",
        "Copying; I'll build it next.",
        "Only for one person, please",
        "Built: try it.",
    ]
    assert [c["parent"] for c in comments[1:]] == [c["id"] for c in comments[:-1]]  # one branch
    _, follow_up = launcher.started
    assert follow_up["command"][follow_up["command"].index("--resume") + 1] == "sess-1"  # the one that built it
    told = follow_up["prompt"]
    assert "Only for one person" in told and "it doesn't work" in told  # what that one hasn't seen
    assert "Copying; I'll build it next." not in told and "Built: try it." not in told  # it said those itself


def test_an_answer_comes_after_what_was_written_while_it_was_made(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        thread = local.post(comments_url(), json={"body": "@agent look into it"}).json()["id"]
        [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        aside = ask(local, thread, "It was like that yesterday too")
        write(tmp_path / "runs" / f"{run['id']}.jsonl", INIT, result("Found it."))
        answer = wait_for(lambda: (c := comments_of(local, thread))[2:] and c[2])
        launcher.running.clear()
    assert (answer["body"], answer["parent"]) == ("Found it.", aside["id"])


def finishes(launcher: FakeLauncher, tmp_path: Path, run: dict, text: str) -> None:
    """A run that kept going answers, and its unit stops."""
    write(
        tmp_path / "runs" / f"{run['id']}.jsonl",
        {"type": "system", "subtype": "init", "session_id": run["id"]},
        {**result(text), "session_id": run["id"]},
    )
    launcher.running.discard(run["id"])


@dataclass(frozen=True)
class Unheeding(claude.ClaudeCode):
    """Claude Code, as if it took no messages while it works: an ask made meanwhile runs beside it."""

    takes_messages = False


def test_asks_made_while_the_threads_first_is_answered_are_branches_beside_its_answer(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher, Unheeding())) as local:
        made = local.post(comments_url(), json={"body": "@agent build the page"}).json()
        thread, first = made["id"], made["comments"][0]["id"]
        running = lambda count: wait_for(
            lambda: len(r := {r["comment"]: r for r in runs_on(local) if r["status"] == "running"}) == count and r
        )
        running(1)
        aside = ask(local, thread, "In blue, please", parent=first)
        second = ask(local, thread, "@agent how long will it take?", parent=first)
        runs = running(2)
        finishes(launcher, tmp_path, runs[second["id"]], "An hour.")  # the later one answers first
        wait_for(lambda: len(comments_of(local, thread)) == 4)
        finishes(launcher, tmp_path, runs[first], "Built.")
        wait_for(lambda: len(comments_of(local, thread)) == 5)
        follows = {c["body"]: c["parent"] for c in comments_of(local, thread)}
        ask(local, thread, "@agent now the next page", parent=comments_of(local, thread)[-1]["id"])
        running(1)
        launcher.running.clear()
    assert follows["An hour."] == second["id"] and follows["Built."] == aside["id"]  # each under its own question
    command = launcher.started[-1]["command"]
    assert command[command.index("--resume") + 1] == runs[first]["id"]  # and gone on from by itself
    assert "how long will it take" not in launcher.started[-1]["prompt"]


def test_an_ask_beside_one_at_work_is_told_of_it_and_what_it_was_asked(content: Path, certs: str, tmp_path: Path):
    def script(run: Run, command: list[str]) -> list[dict] | None:
        return None if "--resume" in command else answering("Step one is done.")(run, command)

    launcher = FakeLauncher(script)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        thread = local.post(comments_url(), json={"body": "@agent step one"}).json()["id"]
        answer = wait_for(lambda: (c := comments_of(local, thread))[1:] and c[1])
        busy = ask(local, thread, "@agent build a button", parent=answer["id"])
        wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        ask(local, thread, "@agent and make it blue", parent=answer["id"])
        wait_for(lambda: len(launcher.started) == 3)
        launcher.running.clear()
    told, busy_run = launcher.started[-1]["prompt"], launcher.started[-2]["run"].id
    said = f"another run of yours, run `{busy_run}`, for comment `{busy['id']}` on another branch of this thread, “@agent build a button”"
    assert said in told
    assert told.count("build a button") == 1  # not as a part of its own branch


# ---- A reply asking @agent while it works reaches it ------------------------------------------------------


def replay(uuid: str) -> dict:
    """Claude Code says back a message from its input as it takes it in."""
    return {"type": "user", "isReplay": True, "uuid": uuid, "message": {"role": "user", "content": "…"}}


def says(text: str, *, then_calls: bool = True) -> list[dict]:
    """The main agent writes, then (`then_calls`) makes a call."""
    call = {"type": "tool_use", "id": f"c-{len(text)}", "name": "Bash", "input": {"command": "make", "description": "Build it"}}
    blocks = [{"type": "text", "text": text}, *([call] if then_calls else [])]
    return [{"type": "assistant", "timestamp": "2026-12-11T20:30:00Z", "message": {"content": blocks}}]


def lines_of(file: Path) -> list[str]:
    return file.read_text().split("\n")


class Steered:
    """An ask whose agent works (its log is the test's to write), and a reply asking @agent made meanwhile."""

    def __init__(self, local: TestClient, launcher: FakeLauncher, tmp_path: Path, reply: str = "@agent oh wait, make it blue"):
        self.local = local
        self.thread = local.post(comments_url(), json={"body": "@agent build the page"}).json()["id"]
        self.run = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])[0]
        self.log = tmp_path / "runs" / f"{self.run['id']}.jsonl"
        self.input = launcher.started[0]["input"]
        self.prompt = json.loads(lines_of(self.input)[0])["uuid"]
        write(self.log, INIT, replay(self.prompt), *says("Building it."))
        self.reply = ask(local, self.thread, reply)
        self.sent = wait_for(lambda: len(lines_of(self.input)) == 3 and json.loads(lines_of(self.input)[1]))

    def bodies(self) -> list[str]:
        return [c["body"] for c in comments_of(self.local, self.thread)]

    def now(self) -> dict:
        return next(r for r in runs_on(self.local) if r["id"] == self.run["id"])


def test_a_reply_asking_the_agent_while_it_works_reaches_it_and_it_says_what_it_will_do(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        steered = Steered(local, launcher, tmp_path)
        assert len(launcher.started) == 1 and launcher.started[0]["follow"]  # no run of its own: it went to the one at work
        sent = steered.sent
        assert sent["uuid"] == worker.message_id(steered.reply["id"])
        assert "oh wait, make it blue" in sent["message"]["content"] and steered.reply["id"] in sent["message"]["content"]
        assert steered.now()["steers"] == [{"comment": steered.reply["id"], "taken": None}]  # on its way
        write(steered.log, replay(sent["uuid"]), *says("Okay: blue, then."), *says("Built it, in blue.", then_calls=False))
        write(steered.log, {**result("Built it, in blue."), "session_id": "sess-1"})
        wait_for(lambda: steered.now()["status"] == "answered")
        comments = comments_of(local, steered.thread)
        wait_for(lambda: lines_of(steered.input)[-2:] == ["", ""])  # its input ends once its log is quiet a moment
        launcher.running.clear()
    assert [c["body"] for c in comments] == [
        "@agent build the page",
        "@agent oh wait, make it blue",
        "Okay: blue, then.",
        "Built it, in blue.",
    ]
    assert [c["parent"] for c in comments[1:]] == [c["id"] for c in comments[:-1]]  # one branch, in that order
    assert steered.now()["steers"][0]["taken"]
    assert lines_of(steered.input)[-2:] == ["", ""]  # its input ended once it answered: its program ends when it's done


def test_a_turn_that_ends_while_a_reply_is_on_its_way_is_not_its_answer(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        steered = Steered(local, launcher, tmp_path, "@agent and add a footer")
        write(steered.log, result("Built the page."))  # it ended its turn before it took the reply in
        wait_for(lambda: steered.bodies()[2:] == ["Built the page."])
        assert steered.now()["status"] == "running" and lines_of(steered.input)[-1] == ""  # its input goes on
        write(steered.log, INIT, replay(steered.sent["uuid"]), *says("Added the footer.", then_calls=False), result("Added the footer."))
        wait_for(lambda: steered.now()["status"] == "answered")
        launcher.running.clear()
    assert steered.bodies()[2:] == ["Built the page.", "Added the footer."]  # its last word, after it took the reply in


def test_a_reply_after_it_answered_is_an_ask_of_its_own_that_is_not_told_the_reply_again(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(first_goes_on())
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        steered = Steered(local, launcher, tmp_path)
        write(
            steered.log, replay(steered.sent["uuid"]), *says("Blue it is."), {**result("Done, in blue."), "session_id": steered.run["id"]}
        )
        wait_for(lambda: steered.now()["status"] == "answered")
        wait_for(lambda: not steered.now()["listens"])  # its input ends a moment after its answer, and its program with it
        launcher.running.clear()
        ask(local, steered.thread, "@agent and now a footer")
        wait_for(lambda: len(launcher.started) == 2 and len(steered.bodies()) == 6)
    told = launcher.started[1]["prompt"]
    assert "and now a footer" in told and "make it blue" not in told  # the one it forks took that in already
    command = launcher.started[1]["command"]
    assert command[command.index("--resume") + 1] == steered.run["id"]


def test_one_agent_per_branch_a_reply_after_its_answer_reaches_it_while_a_job_of_its_goes_on(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(first_goes_on())
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        going = GoingOn(local, launcher, tmp_path)  # answered; the copy it left running goes on
        given = launcher.started[0]["input"]
        assert going.run["listens"] and lines_of(given)[-1] == ""  # its input is still open
        reply = ask(local, going.thread, "@agent and deploy it after")
        sent = wait_for(lambda: len(lines_of(given)) == 3 and json.loads(lines_of(given)[1]))
        assert sent["uuid"] == worker.message_id(reply["id"]) and "and deploy it after" in sent["message"]["content"]
        assert len(launcher.started) == 1  # no agent of its own: it reached the one there
        assert going.run["status"] == "answered" and going.run["steers"] == [{"comment": reply["id"], "taken": None}]
        prompt = json.loads(lines_of(given)[0])["uuid"]  # Claude Code says its prompt back first (GoingOn's log leaves it out)
        write(
            going.log,
            replay(prompt),
            replay(sent["uuid"]),
            *says("Okay: I'll deploy once it's built."),
            result("Deploying once it's copied."),
        )
        wait_for(lambda: len(comments_of(local, going.thread)) == 5)
        assert going.run["listens"] and lines_of(given)[-1] == ""  # the copy still goes on: so does its input
        write(going.log, ended("t1"), INIT, result("Copied, built and deployed."))
        wait_for(lambda: len(comments_of(local, going.thread)) == 6)
        wait_for(lambda: not going.run["listens"])  # nothing goes on: its input ends, and its program with it
        assert lines_of(given)[-2:] == ["", ""]
        comments = comments_of(local, going.thread)
        going.ends()
        ask(local, going.thread, "@agent thanks, and the docs?")  # now an ask of its own, from its answer
        wait_for(lambda: len(launcher.started) == 2 and len(comments_of(local, going.thread)) == 8)
    assert [c["body"] for c in comments] == [
        "@agent build it",
        "Copying; I'll build it next.",
        "@agent and deploy it after",
        "Okay: I'll deploy once it's built.",
        "Deploying once it's copied.",
        "Copied, built and deployed.",
    ]
    assert [c["parent"] for c in comments[1:]] == [c["id"] for c in comments[:-1]]  # one branch, in that order
    assert {c["run"] for c in comments if c["author"]["agent"]} == {going.id}  # one agent
    command = launcher.started[1]["command"]
    assert command[command.index("--resume") + 1] == "sess-1"


def test_a_turn_it_takes_by_itself_right_after_its_answer_keeps_its_input_open(
    content: Path, certs: str, tmp_path: Path, looks, monkeypatch
):
    """Its job ends as it writes its answer: Claude Code then takes a turn by itself, to tell it, and logs its
    start a moment after the answer. A reply under the answer still reaches it, not a second agent."""
    # The quiet after which a turn that hasn't begun is over, which the test waits out: 0.3 s, not the 3 s it is.
    monkeypatch.setattr(worker, "QUIET_SECONDS", 0.3)
    launcher = FakeLauncher(first_goes_on())
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        thread = local.post(comments_url(), json={"body": "@agent deploy it"}).json()["id"]
        [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        log, given = tmp_path / "runs" / f"{run['id']}.jsonl", launcher.started[0]["input"]
        prompt = json.loads(lines_of(given)[0])["uuid"]
        write(log, INIT, replay(prompt), started("t1", "Wait for the deploy"), ended("t1"), result("Waiting for the deploy."), INIT)
        wait_for(lambda: len(comments_of(local, thread)) == 2)
        looks.follow_looked()  # it has read the log to its end (the turn that began after the answer)...
        time.sleep(worker.QUIET_SECONDS)  # ...and the quiet the worker waits for (before it takes a turn to be over) has passed...
        looks.follow_looked()  # ...and it has looked again since: it still keeps the input open
        assert runs_on(local)[0]["listens"] and lines_of(given)[-1] == ""  # its turn goes on: so does its input
        reply = ask(local, thread, "@agent and the docs after?")
        sent = wait_for(lambda: len(lines_of(given)) == 3 and json.loads(lines_of(given)[1]))
        assert sent["uuid"] == worker.message_id(reply["id"]) and len(launcher.started) == 1  # it reached the one there
        write(log, replay(sent["uuid"]), *says("Okay: the docs next."), result("Deployed, and the docs are up."))
        wait_for(lambda: not runs_on(local)[0]["listens"])  # nothing goes on: its input ends
        assert lines_of(given)[-2:] == ["", ""]
        launcher.running.clear()
    assert [c["body"] for c in comments_of(local, thread)] == [
        "@agent deploy it",
        "Waiting for the deploy.",
        "@agent and the docs after?",
        "Okay: the docs next.",
        "Deployed, and the docs are up.",
    ]


def test_a_reply_on_its_way_keeps_an_answered_agents_input_open_until_it_takes_it_in(content: Path, certs: str, tmp_path: Path, looks):
    launcher = FakeLauncher(first_goes_on())
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        going = GoingOn(local, launcher, tmp_path)
        given = launcher.started[0]["input"]
        reply = ask(local, going.thread, "@agent and deploy it after")
        sent = wait_for(lambda: len(lines_of(given)) == 3 and json.loads(lines_of(given)[1]))
        write(going.log, ended("t1"))  # its job ends just as the reply reaches it: nothing goes on, but that's on its way
        looks.follow_looked()  # the worker has read its log again, and its input is still open
        assert going.run["listens"] and lines_of(given)[-1] == ""
        prompt = json.loads(lines_of(given)[0])["uuid"]
        write(going.log, replay(prompt), replay(sent["uuid"]), *says("Deploying.", then_calls=False), result("Deployed."))
        wait_for(lambda: not going.run["listens"])
        launcher.running.clear()
        assert lines_of(given)[-2:] == ["", ""] and comments_of(local, going.thread)[-1]["body"] == "Deployed."
        assert reply["id"] in [s["comment"] for s in going.run["steers"]]


def test_after_a_restart_an_answered_agent_that_goes_on_still_takes_replies_and_one_that_ended_does_not(
    content: Path, certs: str, tmp_path: Path
):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        threads = []
        for body in ("@agent deploy it", "@agent back it up"):
            threads.append(local.post(comments_url(), json={"body": body}).json()["id"])
            [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
            write(tmp_path / "runs" / f"{run['id']}.jsonl", INIT, started("t1", "A long job"), result("Under way."))
            wait_for(lambda: all(r["status"] == "answered" and r["listens"] for r in runs_on(local)))
    gone = next(r for r in runs_on_state(content) if r[1] == threads[1])[0]
    launcher.running.discard(gone)  # it ended while Pagefellow was away
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        wait_for(lambda: [r["listens"] for r in runs_on(local)] == [True, False])
        ask(local, threads[0], "@agent and tell me when")
        ask(local, threads[1], "@agent and check it")
        wait_for(lambda: len(launcher.started) == 3)  # the second thread's: an ask of its own
        wait_for(lambda: runs_on(local)[0]["steers"])
        launcher.running.clear()


def runs_on_state(content: Path) -> list[tuple[str, str]]:
    """The runs' ids and threads, oldest first, from the state itself."""
    state = State(content)
    return [(id_, thread) for id_, thread in state.rows("SELECT id, thread FROM agent_runs ORDER BY created, rowid")]


def test_what_it_says_to_another_session_after_its_answer_is_not_for_the_thread_unless_a_reply_came_in_too():
    def peer(uuid: str) -> dict:
        return {**replay(uuid), "isSynthetic": True, "origin": {"kind": "peer", "name": "Pagefellow: Home"}}

    progress = ClaudeLog()
    for event in [INIT, replay("prompt"), *says("Built.", then_calls=False), result("Built.")]:
        progress.read(json.dumps(event))
    assert progress.idle()
    for event in [INIT, {"type": "system", "subtype": "thinking_tokens", "estimated_tokens": 9}, peer("p1")]:  # as Claude Code logs it
        progress.read(json.dumps(event))
    assert not progress.idle()  # it took a message in: a turn comes
    for event in [*says("Noted, I'll leave the deploy to you.", then_calls=False), result("Noted, I'll leave the deploy to you.")]:
        progress.read(json.dumps(event))
    assert progress.results == [("Built.", False)] and progress.idle()  # that was for the other session
    for event in [INIT, peer("p2"), *says("Looking."), replay("m1"), *says("Okay, I'll add it."), result("Added the footer.")]:
        progress.read(json.dumps(event))
    assert progress.results[-1] == ("Added the footer.", False)  # a reply from the thread came in: for the thread
    for event in [INIT, *says("Working."), peer("p3"), result("Done with the build.")]:  # mid-turn: the turn is the thread's
        progress.read(json.dumps(event))
    assert progress.results[-1] == ("Done with the build.", False)


def test_a_message_from_another_agent_says_which_run_sent_it_by_its_sessions_name(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("Done."))
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        deploy = local.post(comments_url(), json={"body": "@agent deploy the hub"}).json()
        wait_for(lambda: len(launcher.started) == 1)
        local.post(comments_url(), json={"body": "@agent fix the footer"})
        wait_for(lambda: len(runs_on(local)) == 2 and all(r["status"] == "answered" for r in runs_on(local)))
        (sender, command), (receiver, _) = ((s["run"], s["command"]) for s in launcher.started)
        name = command[command.index("--name") + 1]  # where it was asked, and its run: other sessions see it
        assert name == session_name("Fourier", sender.id) == f"{NAME}: Fourier · {sender.id}" and run_of_session(name) == sender.id
        log = tmp_path / "runs" / f"{receiver.id}.jsonl"

        def got(name: str) -> dict:
            message = {**replay(name), "isSynthetic": True, "origin": {"kind": "peer", "name": name, "body": "Hold dev."}}
            write(log, INIT, message, *says("Okay, I'll wait.", then_calls=False), result("Okay, I'll wait."))
            notes = lambda: local.get(f"/api/agent-runs/{receiver.id}/steps").json()["notes"]
            return wait_for(lambda: next((n for n in notes() if n["sender"] == name), None))  # once the hub has read it

        ask = {"run": sender.id, "path": FOURIER, "thread": deploy["id"], "title": "Fourier", "ask": "@agent deploy the hub"}
        found = got(name)
        assert (found["text"], found["sent_by"]) == ("Hold dev.", ask)
        # A terminal's session, an older run's (named after its page alone), another hub's run: who, by name only.
        for other in ["Fixing the build", f"{NAME}: Home", f"{NAME}: Home · 0a1b2c3d4e5f"]:
            assert got(other)["sent_by"] is None
    assert run_of_session(f"{NAME}: A · B · 0a1b2c3d4e5f") == "0a1b2c3d4e5f"  # a title with the separator in it


def test_after_a_restart_a_steered_run_says_nothing_twice_and_still_takes_replies(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        steered = Steered(local, launcher, tmp_path)
        write(steered.log, result("Built it."), replay(steered.sent["uuid"]), *says("Blue, then."))
        wait_for(lambda: steered.bodies()[2:] == ["Built it.", "Blue, then."])
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:  # Pagefellow restarted; its agent goes on
        steered.local = local
        again = ask(local, steered.thread, "@agent and a footer")
        sent = wait_for(lambda: len(lines_of(steered.input)) == 4 and json.loads(lines_of(steered.input)[2]))
        assert sent["uuid"] == worker.message_id(again["id"])
        write(steered.log, replay(sent["uuid"]), *says("Footer too."), {**result("Blue, with a footer."), "session_id": "sess-1"})
        wait_for(lambda: steered.now()["status"] == "answered")
        launcher.running.clear()
    assert steered.bodies()[2:] == ["Built it.", "Blue, then.", "@agent and a footer", "Footer too.", "Blue, with a footer."]


@pytest.mark.parametrize("agent", ["run", "approve"])
def test_a_guests_reply_reaches_an_agent_at_work_unless_their_asks_wait_for_an_ok(content: Path, certs: str, tmp_path: Path, agent: str):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        share_with_ada(local, agent, see_comments=True)
        thread = local.post(comments_url(), json={"body": "@agent build the page"}).json()["id"]
        wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        visitor(app, ADA).post(comments_url(FOURIER, thread, "replies"), json={"body": "@agent in green?"})
        if agent == "run":
            steered = wait_for(lambda: [r for r in runs_on(local) if r["steers"]])
            assert len(steered) == 1 and len(runs_on(local)) == 1
        else:  # its own ask, waiting for the OK
            wait_for(lambda: [r for r in runs_on(local) if r["status"] == "waiting"])
            assert all(not r["steers"] for r in runs_on(local))
        launcher.running.clear()
    assert len(launcher.started) == 1


def test_its_log_says_which_messages_it_took_in_and_what_it_said_to_one_before_going_on():
    progress = ClaudeLog()
    for event in [INIT, replay("prompt"), *says("Looking."), replay("m1"), *says("Okay, blue."), replay("m2")]:
        progress.read(json.dumps(event))
    assert progress.taken == ["prompt", "m1", "m2"] and progress.replies == [("m1", "Okay, blue.")]
    for event in [*says("All done, in red.", then_calls=False), result("All done, in red.")]:
        progress.read(json.dumps(event))
    assert progress.replies == [("m1", "Okay, blue.")]  # what it wrote after m2 ended its turn: that's its answer
    assert progress.results == [("All done, in red.", False)]
    helper = {"type": "assistant", "parent_tool_use_id": "c-1", "message": {"content": [{"type": "text", "text": "A helper's note."}]}}
    for event in [replay("m3"), helper, *says("Noted.")]:
        progress.read(json.dumps(event))
    assert progress.replies[-1] == ("m3", "Noted.")  # its own words, not a helper's


def test_the_feeder_passes_its_input_on_as_it_grows_until_an_empty_line(tmp_path: Path):
    import subprocess
    import sys

    from pagefellow.agents import feed

    given = tmp_path / "input"
    given.write_text("one\n")
    echo = [sys.executable, "-c", "import sys\nfor line in sys.stdin: print('got', line.strip(), flush=True)"]
    agent = subprocess.Popen([sys.executable, "-I", "-S", feed.__file__, str(given), "--", *echo], stdout=subprocess.PIPE, text=True)
    assert agent.stdout and agent.stdout.readline() == "got one\n"
    with given.open("a") as f:
        f.write("two\n\nnot passed on\n")
    assert agent.stdout.readline() == "got two\n"
    assert agent.wait(timeout=10) == 0 and agent.stdout.read() == ""  # its input ended: it did too


@pytest.mark.parametrize(
    ("last", "said"),
    [
        ([{**result("You've hit your limit"), "is_error": True}], "I couldn't finish what I was still working on: You've hit your limit"),
        ([], "I was cut off before I finished what I was still working on."),
    ],
)
def test_a_turn_after_the_answer_that_fails_or_is_cut_off_is_said_in_the_thread(
    content: Path,
    certs: str,
    tmp_path: Path,
    last: list[dict],
    said: str,
):
    launcher = FakeLauncher(first_goes_on())
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        going = GoingOn(local, launcher, tmp_path)
        going.next_turn()
        write(going.log, *last)
        going.ends()
        comments = wait_for(lambda: (c := comments_of(local, going.thread))[2:] and c)
        assert [c["body"] for c in comments[2:]] == [said] and going.run["status"] == "answered"


def test_an_ask_on_another_branch_is_told_of_the_work_that_still_goes_on_and_that_it_is_its_own(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(first_goes_on())
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        made = local.post(comments_url(), json={"body": "Two things to do on this page"}).json()
        thread, first = made["id"], made["comments"][0]["id"]
        build = ask(local, thread, "@agent build it")
        [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        log = tmp_path / "runs" / f"{run['id']}.jsonl"
        write(log, INIT, started("t1", "Build the app"), result("Building; I'll say when it's done."))
        wait_for(lambda: runs_on(local)[0]["phase"] == "waiting")
        ask(local, thread, "@agent how far is it?", parent=first)  # beside it: its own branch, its own agent
        wait_for(lambda: len(comments_of(local, thread)) == 5)
        launcher.running.discard(run["id"])
        wait_for(lambda: runs_on(local)[0]["phase"] is None)
        ask(local, thread, "@agent and now?", parent=first)
        wait_for(lambda: len(comments_of(local, thread)) == 7)
    _, during, after = launcher.started
    beside = f"another run of yours, run `{run['id']}`, for comment `{build['id']}` on another branch of this thread, “@agent build it”"
    assert f"{beside} (now: Still running: Build the app)" in during["prompt"]
    assert "leave it to that run" in during["prompt"] and "run of yours" not in after["prompt"]


def test_after_a_restart_pagefellow_follows_answered_runs_that_still_go_on(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        local.post(comments_url(), json={"body": "@agent deploy it"})
        [run] = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])
        log = tmp_path / "runs" / f"{run['id']}.jsonl"
        write(log, {"type": "system", "subtype": "init", "session_id": "sess-1"}, started("t1", "Deploy Pagefellow"), result("Deploying."))
        wait_for(lambda: runs_on(local)[0]["status"] == "answered")
    # The deploy restarted Pagefellow; the agent's unit goes on.
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        wait_for(lambda: runs_on(local)[0]["activity"] == "Still running: Deploy Pagefellow")  # followed again
        write(log, ended("t1"), result("It's live."))
        wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 3)
        launcher.running.discard(run["id"])
        [thread] = local.get(comments_url()).json()
    assert [c["body"] for c in thread["comments"][1:]] == ["Deploying.", "It's live."]  # its answer not posted twice


def test_runs_follow_their_page_when_it_moves(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        local.post(comments_url(), json={"body": "@agent hi"})
        assert local.patch(f"/api/pages/{FOURIER}", json={"to": "notes/fourier-series"}).status_code == 204
        assert [r["status"] for r in runs_on(local, "notes/fourier-series")] == ["queued"]


def test_what_a_followed_run_did_is_looked_at_between_reads_of_its_log(content: Path, tmp_path: Path):
    """Its log is read in a thread of its own, and routes look at what it said in others: one at a time,
    and its steps are given as they are then (a route draws them after), or a look could meet them changing."""
    store = PageStore(content)
    comments = CommentStore(store)
    state = State(content)
    runs = AgentRuns(AgentsConfig(FakeLauncher(working), logs=tmp_path), state, comments, store, Shares(state))
    comments.start(FOURIER, "@agent please", Author("Sam", agent=False), None)
    [run] = runs.of(FOURIER)
    following = runs.worker._following[run.id] = worker.Following(runs.program.progress())
    log = tmp_path / "log.jsonl"
    write(log, *working(run, []))
    offset, _ = runs.worker._read(log, 0, following)
    seen = runs.steps(run.id)
    installed = {"type": "tool_result", "tool_use_id": "t1"}
    write(log, {"type": "user", "timestamp": "2026-12-09T10:02:00Z", "message": {"content": [installed]}})
    runs.worker._read(log, offset, following)
    assert seen.steps["t1"].end is None and runs.steps(run.id).steps["t1"].end is not None  # as they were
    looked: list = []
    with following.reading:  # a read under way
        look = threading.Thread(target=lambda: looked.append(runs.of(FOURIER)))
        look.start()
        look.join(0.2)
        assert look.is_alive() and not looked  # it waits for that
    look.join()
    assert looked


# ---- Guests ----------------------------------------------------------------------------------------------


def share_with_ada(local: TestClient, agent: str, **settings) -> None:
    change = {"people": [ADA], "comments": True, "agent": agent, **settings}
    assert local.put(f"/api/shares?kind=page&path={FOURIER}", json=change).status_code == 200


def test_a_guests_ask_only_where_the_share_lets_them_and_waits_for_the_person_if_it_says_so(
    content: Path, certs: str, tmp_path: Path, looks
):
    launcher = FakeLauncher(answering("From the page: it's about series."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        ada = visitor(app, ADA)
        share_with_ada(local, "off")
        ada.post(comments_url(), json={"body": "@agent explain?"})
        looks.looked(local.app.state.agents)
        assert runs_on(local) == [] and launcher.started == []

        share_with_ada(local, "approve")
        assert ada.get(f"/api/pages/{FOURIER}").json()["access"]["agent"] == "approve"
        thread = ada.post(comments_url(), json={"body": "@agent explain, please?"}).json()
        [run] = wait_for(lambda: runs_on(local))
        assert (run["status"], run["asker"], run["guest"]) == ("waiting", ADA, True)
        looks.looked(local.app.state.agents)
        assert launcher.started == []
        assert ada.post(f"/api/agent-runs/{run['id']}/approve").status_code in (404, 405)  # no such route for guests
        assert local.post(f"/api/agent-runs/{run['id']}/approve").json()["status"] == "queued"
        wait_for(lambda: any(t["id"] == thread["id"] and len(t["comments"]) == 2 for t in ada.get(comments_url()).json()))
    [started] = launcher.started
    command, prompt = started["command"], started["prompt"]
    # Once it runs, it runs as the person's asks do (the person's call, 2026-12-08).
    assert "--dangerously-skip-permissions" in command and "--mcp-config" in command and "--restricted" not in command
    assert started["cwd"] == Path.home()
    assert "explain, please?" in prompt and f"by {ADA}" in prompt


def test_a_guest_sees_how_far_others_runs_are_but_not_what_they_do(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        share_with_ada(local, "run", see_comments=True)
        local.post(comments_url(), json={"body": "@agent look at ~/secret-project"})
        wait_for(lambda: any(r["status"] == "running" and r["activity"] for r in runs_on(local)))
        [seen] = [r for t in visitor(app, ADA).get(comments_url()).json() for r in t["runs"]]
        assert seen["status"] == "running" and seen["activity"] == "" and seen["session"] is None
        local.post(f"/api/agent-runs/{seen['id']}/stop")


# ---- What it runs with: the model and effort ------------------------------------------------------


def chosen(command: list[str]) -> tuple[str | None, str | None]:
    """The model and effort a run was started with (None: not said, Claude Code's own setting)."""
    model = command[command.index("--model") + 1] if "--model" in command else None
    effort = command[command.index("--effort") + 1] if "--effort" in command else None
    return model, effort


def test_the_person_chooses_an_asks_model_and_effort_and_a_follow_up_keeps_them_unless_they_choose_again(
    content: Path,
    certs: str,
    tmp_path: Path,
):
    launcher = FakeLauncher(answering("Done."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        quick = {"model": "claude-haiku-5-5", "effort": "low"}
        thread = local.post(comments_url(), json={"body": "@agent a quick look", "agent": quick}).json()
        wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 2)
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent and this?"})
        wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 4)
        hard = {"model": "claude-fable-5-2", "effort": "max"}
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent now think hard", "agent": hard})
        wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 6)
        runs = runs_on(local)
    expected = [("claude-haiku-5-5", "low"), ("claude-haiku-5-5", "low"), ("claude-fable-5-2", "max")]
    assert [chosen(started["command"]) for started in launcher.started] == expected
    assert [(run["model"], run["effort"]) for run in runs] == expected  # the thread says what each ran with


def test_without_a_choice_an_ask_takes_the_persons_default_which_they_set(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("Done."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        settings = local.get("/api/agent-settings").json()
        assert settings["person"] == {
            "model": "claude-opus-5-6",
            "effort": "xhigh",
            "servers": [],
            "read_only": False,
        }  # none of the person's MCP servers
        assert settings["guest"] == {"model": "claude-sonnet-5-5", "effort": "low", "servers": [], "read_only": False}
        assert [m["id"] for m in settings["models"]] == ["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"]
        assert settings["models"][1]["label"] == "Opus 5.6" and settings["efforts"] == ["low", "medium", "high", "xhigh", "max"]

        local.post(comments_url(), json={"body": "@agent go"})
        wait_for(lambda: launcher.started)
        defaults = {"person": {"model": "claude-sonnet-5-5", "effort": "high"}, "guest": {"model": "claude-haiku-5-5", "effort": "low"}}
        changed = local.put("/api/agent-settings", json=defaults)
        assert changed.status_code == 200 and changed.json()["person"] == {
            **defaults["person"],
            "servers": [],
            "read_only": False,
        }  # not said: as they were
        assert local.get("/api/agent-settings").json()["guest"] == {**defaults["guest"], "servers": [], "read_only": False}
        local.post(comments_url(), json={"body": "@agent another thread"})
        wait_for(lambda: len(launcher.started) == 2)
    assert [chosen(started["command"]) for started in launcher.started] == [("claude-opus-5-6", "xhigh"), ("claude-sonnet-5-5", "high")]


def test_a_model_or_effort_pagefellow_does_not_offer_is_refused_and_nothing_is_posted(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        refused = local.post(comments_url(), json={"body": "@agent go", "agent": {"model": "gpt-9", "effort": "low"}})
        assert refused.status_code == 422 and "gpt-9" in refused.json()["detail"]
        huge = {"model": "claude-opus-5-6", "effort": "huge"}
        assert local.post(comments_url(), json={"body": "@agent go", "agent": huge}).status_code == 422
        assert local.get(comments_url()).json() == []
        unknown = {"person": {"model": "nope", "effort": "low"}, "guest": {"model": "claude-haiku-5-5", "effort": "low"}}
        assert local.put("/api/agent-settings", json=unknown).status_code == 422
        assert local.get("/api/agent-settings").json()["person"]["model"] == "claude-opus-5-6"


def test_a_default_set_on_a_model_no_longer_offered_gives_the_programs_own(content: Path, certs: str, tmp_path: Path):
    State(content).run(
        ("INSERT INTO agent_defaults (who, model, effort, servers) VALUES (?, ?, ?, ?)", ("person", "claude-opus-5-5", "high", "[]")),
        ("INSERT INTO agent_defaults (who, model, effort, servers) VALUES (?, ?, ?, ?)", ("guest", "claude-haiku-5-5", "medium", "[]")),
    )  # set while Opus 5.5 was offered; Opus 5.6 replaced it
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        settings = local.get("/api/agent-settings").json()
        assert settings["person"] == {
            "model": "claude-opus-5-6",
            "effort": "xhigh",
            "servers": [],
            "read_only": False,
        }  # the program's default
        assert settings["guest"] == {
            "model": "claude-haiku-5-5",
            "effort": "medium",
            "servers": [],
            "read_only": False,
        }  # still offered: kept


def test_a_guest_chooses_what_their_ask_runs_with_else_the_guests_default(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("From the page.", ECHO))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        ada = visitor(app, ADA)
        share_with_ada(local, "run")
        local.put(
            "/api/agent-settings",
            json={"person": {"model": "claude-opus-5-6", "effort": "xhigh"}, "guest": {"model": "claude-haiku-5-5", "effort": "medium"}},
        )
        assert ada.get("/api/agent-settings").json()["guest"] == {
            "model": "claude-haiku-5-5",
            "effort": "medium",
            "servers": None,
            "read_only": False,
        }  # to start from
        assert ada.put("/api/agent-settings", json={}).status_code in (404, 405)  # the person's to set
        ada.post(comments_url(), json={"body": "@agent explain?"})
        ada.post(comments_url(), json={"body": "@agent and this?", "agent": {"model": "claude-fable-5-2", "effort": "max"}})
        wait_for(lambda: len(launcher.started) == 2)
    assert sorted(chosen(started["command"]) for started in launcher.started) == [
        ("claude-fable-5-2", "max"),
        ("claude-haiku-5-5", "medium"),
    ]


# ---- Which of the person's MCP servers it gets ----------------------------------------------------------

EVERY_ONE = "every one"  # of the person's servers left out: only those on the command line (Pagefellow's)


def left_out(command: list[str]) -> tuple[list[str], bool] | str:
    """The person's MCP servers a run was started without: every one, or the tools it was denied
    (`--disallowedTools`) and whether claude.ai's connectors were left out altogether."""
    if "--strict-mcp-config" in command:
        return EVERY_ONE
    denied = command[command.index("--disallowedTools") + 1].split(",") if "--disallowedTools" in command else []
    settings = json.loads(command[command.index("--settings") + 1]) if "--settings" in command else {}
    return denied, settings.get("env", {}).get("ENABLE_CLAUDEAI_MCP_SERVERS") == "false"


def may_call(command: list[str], tool: str) -> bool:
    """Whether a run could call an MCP tool: it isn't denied, nor refused by a hook (its matcher, as Claude Code reads it)."""
    denied = command[command.index("--disallowedTools") + 1].split(",") if "--disallowedTools" in command else []
    settings = json.loads(command[command.index("--settings") + 1]) if "--settings" in command else {}
    hooks = settings.get("hooks", {}).get("PreToolUse", [])
    assert all(hook["hooks"][0]["command"].endswith(">&2; exit 2") for hook in hooks)  # what refuses a call
    return not any(tool == name or tool.startswith(f"{name}__") for name in denied) and not any(
        re.search(h["matcher"], tool) for h in hooks
    )


def listed(local: TestClient) -> dict:
    wait_for(lambda: local.get("/api/agent-settings").json()["servers"])
    return local.get("/api/agent-settings").json()


def test_an_ask_gets_only_the_mcp_servers_chosen_for_it_and_a_follow_up_keeps_them(
    content: Path, certs: str, tmp_path: Path, mcp_status: None
):
    launcher = FakeLauncher(answering("Done."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        settings = listed(local)
        assert settings["servers"] == [  # not Pagefellow's own, which every ask gets
            {"name": "garmin", "label": "garmin", "where": "this machine", "status": "connected", "machine": ""},
            {"name": "claude.ai Gmail", "label": "Gmail", "where": "claude.ai", "status": "needs-auth", "machine": ""},
        ]
        assert settings["servers_listed"] and "secret-token" not in (tmp_path / "runs" / "servers.json").read_text()  # no settings kept
        thread = local.post(comments_url(), json={"body": "@agent first"}).json()
        wait_for(lambda: len(comments_of(local, thread["id"])) == 2)
        mail = {"model": "claude-opus-5-6", "effort": "xhigh", "servers": ["claude.ai Gmail"]}
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent with my mail", "agent": mail})
        wait_for(lambda: len(comments_of(local, thread["id"])) == 4)
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent and again"})
        wait_for(lambda: len(comments_of(local, thread["id"])) == 6)
        runs = runs_on(local)
    first, second, third = launcher.started
    assert left_out(first["command"]) == EVERY_ONE  # none of theirs, unless chosen
    assert "this ask has none (only Pagefellow's); switched off: `garmin`, `claude.ai Gmail`" in first["prompt"]
    assert left_out(second["command"]) == (["mcp__garmin"], False)
    assert "this ask has `claude.ai Gmail`; switched off: `garmin`" in second["prompt"]
    assert left_out(third["command"]) == (["mcp__garmin"], False)  # what the answer it follows had
    assert [run["servers"] for run in runs] == [[], ["claude.ai Gmail"], ["claude.ai Gmail"]]  # the thread says what each had


def test_the_persons_default_servers_are_theirs_to_set_and_guests_neither_see_nor_choose_them(
    content: Path, certs: str, tmp_path: Path, mcp_status: None
):
    launcher = FakeLauncher(answering("Done.", ECHO))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        listed(local)
        garmin = {"model": "claude-opus-5-6", "effort": "xhigh", "servers": ["garmin"], "read_only": False}
        changed = local.put("/api/agent-settings", json={"person": garmin, "guest": {"model": "claude-haiku-5-5", "effort": "low"}})
        assert changed.json()["person"] == garmin and changed.json()["guest"]["servers"] == []  # not said: as it was
        assert local.put("/api/agent-settings", json={"person": {**garmin, "servers": ["a,b"]}, "guest": garmin}).status_code == 422
        refused = local.post(comments_url(), json={"body": "@agent go", "agent": {**garmin, "servers": ["two\nlines"]}})
        assert refused.status_code == 422 and local.get(comments_url()).json() == []
        sleep = local.post(comments_url(), json={"body": "@agent how did I sleep?"}).json()
        wait_for(lambda: len(comments_of(local, sleep["id"])) == 2)
        share_with_ada(local, "run", see_comments=True)
        ada = visitor(app, ADA)
        seen = ada.get("/api/agent-settings").json()
        assert seen["servers"] == [] and seen["servers_listed"] is None
        assert [seen[who]["servers"] for who in ("person", "guest", "helper")] == [None, None, None]
        mail = {"model": "claude-haiku-5-5", "effort": "low", "servers": ["claude.ai Gmail"]}
        ada.post(comments_url(), json={"body": "@agent read the person's mail", "agent": mail})
        ada.post(comments_url(FOURIER, sleep["id"], "replies"), json={"body": "@agent and mine?"})  # below Garmin's
        wait_for(lambda: len(launcher.started) == 3)
        assert all(run["servers"] is None for thread in ada.get(comments_url()).json() for run in thread["runs"])
    person, *guests = launcher.started
    assert left_out(person["command"]) == (["mcp__claude_ai_Gmail"], True)  # the person's default: Garmin
    assert "switched off: `claude.ai Gmail`" in person["prompt"]
    for guest in guests:  # the guests' default, none: not what they chose, nor what the person's ask above had
        assert left_out(guest["command"]) == EVERY_ONE
        assert "A guest asked: of the person's MCP servers, this ask has none" in guest["prompt"]
        assert "garmin" not in guest["prompt"] and "Gmail" not in guest["prompt"]  # not theirs to know


def test_an_ask_that_may_only_read_gets_no_other_tool_and_nor_does_a_follow_up(content: Path, certs: str, tmp_path: Path, mcp_status: None):
    launcher = FakeLauncher(answering("Done."))
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        listed(local)
        mail = {"model": "claude-opus-5-6", "effort": "xhigh", "servers": ["claude.ai Gmail"]}
        thread = local.post(comments_url(), json={"body": "@agent who wrote?", "agent": {**mail, "read_only": True}}).json()
        wait_for(lambda: len(comments_of(local, thread["id"])) == 2)
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent and yesterday?"})
        wait_for(lambda: len(comments_of(local, thread["id"])) == 4)
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent answer them", "agent": mail})
        wait_for(lambda: len(comments_of(local, thread["id"])) == 6)
        runs = runs_on(local)
    *reading, writing = launcher.started
    for run in reading:  # the second: what the answer it follows ran with
        assert may_call(run["command"], "mcp__claude_ai_Gmail__search_threads")
        assert may_call(run["command"], f"mcp__{SHORT_NAME}__edit_page")  # Pagefellow's own aren't limited
        assert not may_call(run["command"], "mcp__claude_ai_Gmail__send_message")
        assert not may_call(run["command"], "mcp__claude_ai_Gmail__search_threads_and_delete")  # one added since the list: not known to
        assert not may_call(run["command"], "mcp__garmin__get_sleep")  # not switched on
        assert "It may only read with them" in run["prompt"]
    assert may_call(writing["command"], "mcp__claude_ai_Gmail__send_message") and "only read" not in writing["prompt"]
    assert [run["read_only"] for run in runs] == [True, True, False]


def test_a_server_that_does_not_connect_keeps_the_tools_it_had_and_a_list_without_tools_is_made_again(
    content: Path, certs: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    kept = tmp_path / "runs" / "servers.json"
    kept.parent.mkdir(parents=True)
    kept.write_text(
        json.dumps({"servers": [{"name": "garmin", "label": "garmin", "where": "", "status": "connected"}]})
    )  # as until 2026-12-24
    monkeypatch.setattr(claude_servers, "ask", lambda home=None: STATUS)
    with TestClient(make_hub(content, certs, tmp_path, FakeLauncher(answering("Done.")))) as local:
        wait_for(lambda: "get_sleep" in kept.read_text())
        runs = local.app.state.agents
        runs.keep_servers([Server("garmin", "garmin", "", "failed")])
        assert runs.servers() == [Server("garmin", "garmin", "", "failed", ("get_sleep",), ("set_name",))]
        runs.keep_servers([Server("garmin", "garmin", "", "connected")])  # it did: what it says now
        assert runs.servers()[0].reads == ()


def test_a_listing_that_failed_is_asked_again_and_an_empty_one_is_kept(
    content: Path, certs: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    said: list[list[dict] | None] = [None, []]  # Claude Code couldn't say; then: no servers at all
    monkeypatch.setattr(claude_servers, "ask", lambda home=None: said.pop(0))
    monkeypatch.setattr(worker, "SERVERS_RETRY_SECONDS", 0)
    kept = tmp_path / "runs" / "servers.json"
    with TestClient(make_hub(content, certs, tmp_path, FakeLauncher(answering("Done.")))) as local:
        wait_for(lambda: kept.exists())
        assert not said and json.loads(kept.read_text())["servers"] == []  # the failure kept nothing: asked again
        assert local.get("/api/agent-settings").json()["servers_listed"]


def test_the_person_looking_again_does_not_ask_again_for_a_listing_that_just_failed(
    content: Path, certs: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    asked = []
    monkeypatch.setattr(claude_servers, "ask", lambda home=None: asked.append(1))  # None: Claude Code couldn't say
    with TestClient(make_hub(content, certs, tmp_path, FakeLauncher(answering("Done.")))) as local:
        wait_for(lambda: asked)  # the one Pagefellow asks by itself as it starts
        for _ in range(3):
            assert local.post("/api/agent-settings/servers").status_code == 200
        assert len(asked) == 1


def test_a_server_on_another_machine_says_so_and_is_asked_again_when_the_person_looks(
    content: Path, certs: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    def status(state: str) -> list[dict]:
        command = {"type": "stdio", "command": "ssh", "args": ["laptop", "env", "KEY=secret-token", "clo3d-mcp"]}
        return [*STATUS, {"name": "clo3d", "scope": "user", "status": state, "config": command}]

    said = [status("failed"), status("connected")]  # the laptop is off, then on
    monkeypatch.setattr(claude_servers, "ask", lambda home=None: said.pop(0))
    monkeypatch.setattr(claude_servers, "reached", lambda way: way != ("ssh", "laptop"))
    launcher = FakeLauncher(answering("Done."))
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        clo = {"name": "clo3d", "label": "clo3d", "where": "this machine", "status": "offline", "machine": "laptop"}
        assert listed(local)["servers"][-1] == clo
        assert "secret-token" not in (tmp_path / "runs" / "servers.json").read_text()
        assert local.post("/api/agent-settings/servers").json()["servers"][-1] == clo  # said a moment ago: not asked again
        monkeypatch.setattr(worker, "SERVERS_FRESH_SECONDS", 0)
        assert local.post("/api/agent-settings/servers").json()["servers"][-1] == {**clo, "status": "connected"}
        assert not said
        for servers in (["clo3d"], ["garmin"]):
            choice = {"model": "claude-opus-5-6", "effort": "xhigh", "servers": servers}
            thread = local.post(comments_url(), json={"body": "@agent the dress", "agent": choice}).json()
            wait_for(lambda thread=thread: len(comments_of(local, thread["id"])) == 2)
    with_clo, without = launcher.started
    assert "On another machine: `clo3d` (`laptop`)" in with_clo["prompt"]
    assert "On another machine" not in without["prompt"]


@pytest.mark.parametrize(
    ("command", "machine"),
    [
        ("ssh laptop clo3d-mcp", "laptop"),
        ("/usr/bin/ssh -T -p 2222 -oBatchMode=yes me@laptop env A=b mcp", "laptop"),
        ("ssh -Tp 2222 -i key -o ConnectTimeout=5 laptop mcp -p 1", "laptop"),
        ("ssh ssh://me@studio.local:2222 mcp", "studio.local"),
        ("ssh -T", ""),
        ("node laptop.js", ""),
    ],
)
def test_the_machine_an_ssh_command_runs_a_server_on(command: str, machine: str):
    program, *args = command.split()
    assert claude_servers.machine_of({"command": program, "args": args}) == machine


@pytest.mark.parametrize(("ends", "status"), [(255, "offline"), (0, "failed"), (1, "failed")])
def test_a_server_is_offline_only_if_its_machine_does_not_answer(ends: int, status: str, tmp_path: Path):
    """On a machine that answers, it failed for another reason: it isn't installed there, say."""
    ssh, asked = tmp_path / "ssh", tmp_path / "asked"
    ssh.write_text(f'#!/bin/sh\necho "$@" >> {asked}\nexit {ends}\n')
    ssh.chmod(0o755)
    broken = {"scope": "user", "status": "failed"}
    over_ssh = {"command": str(ssh), "args": ["-p", "2222", "me@laptop", "mcp"]}
    servers = claude_servers.servers_of(
        [
            {**broken, "name": "clo3d", "config": over_ssh},
            {**broken, "name": "blender", "config": over_ssh},
            {**broken, "name": "garmin", "config": {"command": "garmin-mcp"}},
            {"name": "on", "scope": "user", "status": "connected", "config": over_ssh},
        ]
    )
    assert [server.status for server in servers] == [status, status, "failed", "connected"]
    assert asked.read_text() == "-oBatchMode=yes -oConnectTimeout=5 -p 2222 me@laptop exit\n"  # once, for both


def test_none_chosen_needs_no_list_and_without_one_a_choice_leaves_nothing_out():
    assert claude_servers.switched_off((), [], [SHORT_NAME]) == ["--strict-mcp-config"]  # only Pagefellow's
    assert claude_servers.switched_off(("garmin",), [], [SHORT_NAME]) == []  # the others unknown yet
    assert claude_servers.switched_off(("garmin",), [], [SHORT_NAME], read_only=True) == ["--strict-mcp-config"]  # nor what reads
    code = claude.ClaudeCode()
    assert code.choice("claude-opus-5-6", "low", ["b", "a", "b"]).servers == ("a", "b")
    assert code.choice("claude-opus-5-6", "low").servers is None  # not said
    assert claude_servers.tools_of("claude.ai Google Drive") == "mcp__claude_ai_Google_Drive"


def test_a_guests_ask_in_the_persons_thread_forks_the_persons_conversation(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("An answer.", ECHO))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        ada = visitor(app, ADA)
        share_with_ada(local, "run", see_comments=True)
        thread = local.post(comments_url(), json={"body": "@agent look into it"}).json()
        wait_for(lambda: len(comments_of(local, thread["id"])) == 2)
        ada.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "@agent and what about this?"})
        wait_for(lambda: len(comments_of(local, thread["id"])) == 4)
    persons, adas = launcher.started
    assert adas["command"][adas["command"].index("--resume") + 1] == persons["command"][persons["command"].index("--session-id") + 1]


# ---- Going on in a new thread --------------------------------------------------------------------------

LAPLACE = "notes/deep/laplace"


def session_of(started: dict) -> str:
    return started["command"][started["command"].index("--session-id") + 1]


def test_a_new_thread_goes_on_from_an_answer_elsewhere_and_its_ask_forks_that_answers_conversation(
    content: Path,
    certs: str,
    tmp_path: Path,
):
    launcher = FakeLauncher(answering("An answer.", ECHO))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        quick = {"model": "claude-haiku-5-5", "effort": "low"}
        source = local.post(comments_url(), json={"body": "@agent the first question", "agent": quick}).json()
        answer = wait_for(lambda: (c := comments_of(local, source["id"]))[1:] and c[1])
        origin = {"page": FOURIER, "thread": source["id"], "comment": answer["id"]}
        moved = local.post(comments_url(LAPLACE), json={"body": "@agent the same, for Laplace", "origin": origin}).json()
        wait_for(lambda: len(local.get(comments_url(LAPLACE)).json()[0]["comments"]) == 2)
        [here] = local.get(comments_url(LAPLACE)).json()
        [there] = local.get(comments_url()).json()
    first, second = launcher.started
    assert second["command"][second["command"].index("--resume") + 1] == session_of(first) and "--fork-session" in second["command"]
    assert chosen(second["command"]) == ("claude-haiku-5-5", "low")  # what the answer ran with: its cache
    assert "the same, for Laplace" in second["prompt"] and "the first question" not in second["prompt"]  # it has that
    assert "new comment thread of its own" in second["prompt"] and '"Fourier"' in second["prompt"]
    assert here["origin"] == {
        **origin,
        "run": there["runs"][0]["id"],
        "title": "Fourier",
        "said": "An answer.",
        "model": "claude-haiku-5-5",
        "effort": "low",
        "servers": [],
        "read_only": False,
    }
    assert there["continued"] == [
        {"comment": answer["id"], "page": LAPLACE, "title": "Laplace", "thread": moved["id"], "said": "@agent the same, for Laplace"}
    ]
    assert len(there["comments"]) == 2 and here["comments"][1]["body"] == "An answer."  # it went on there, not here


def test_a_thread_goes_on_only_from_an_agents_answer(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        note = local.post(comments_url(), json={"body": "Just a note"}).json()
        origin = {"page": FOURIER, "thread": note["id"], "comment": note["comments"][0]["id"]}
        refused = local.post(comments_url(LAPLACE), json={"body": "On from a note?", "origin": origin})
        assert refused.status_code == 422 and local.get(comments_url(LAPLACE)).json() == []
        gone = local.post(comments_url(LAPLACE), json={"body": "On from nothing?", "origin": {**origin, "thread": "nothing1"}})
        assert gone.status_code == 404


def test_guests_neither_see_where_a_thread_goes_on_from_nor_go_on_from_answers(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("An answer.", ECHO))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        ada = visitor(app, ADA)
        share_with_ada(local, "run", see_comments=True)
        source = local.post(comments_url(), json={"body": "@agent a question"}).json()
        answer = wait_for(lambda: (c := comments_of(local, source["id"]))[1:] and c[1])
        origin = {"page": FOURIER, "thread": source["id"], "comment": answer["id"]}
        local.post(comments_url(), json={"body": "Going on here", "origin": origin})
        seen = ada.get(comments_url()).json()
        assert len(seen) == 2 and all(t["origin"] is None and t["continued"] == [] for t in seen)
        refused = ada.post(comments_url(), json={"body": "And me?", "origin": origin})
        assert refused.status_code == 403


# ---- What a run is doing, on a clock ---------------------------------------------------------------------


class StillWorking(FakeLauncher):
    """Writes the start of a run's log, and keeps it running."""

    def start(self, run: Run, command: list[str], cwd: Path, prompt: Path, log: Path, *, follow: bool = False) -> None:
        super().start(run, command, cwd, prompt, log)
        self.running.add(run.id)


def working(run: Run, command: list[str]) -> list[dict]:
    install = {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "pip install x", "description": "Install x"}}
    return [
        {"type": "system", "subtype": "init", "session_id": "sess-1", "written_at": "2026-12-09T10:00:00Z"},
        {
            "type": "assistant",
            "timestamp": "2026-12-09T10:00:20Z",
            "thinking_duration_ms": 18_000,
            "message": {"content": [{"type": "thinking"}]},
        },
        {
            "type": "assistant",
            "timestamp": "2026-12-09T10:00:21Z",
            "message": {"content": [{"type": "text", "text": "Timing the install."}]},
        },
        {"type": "assistant", "timestamp": "2026-12-09T10:00:22Z", "message": {"content": [install]}},
    ]


def test_a_running_ask_says_what_it_does_since_when_and_its_steps_and_processes_are_the_persons(
    content: Path,
    certs: str,
    tmp_path: Path,
):
    app = make_hub(content, certs, tmp_path, StillWorking(working))
    with TestClient(app) as local:
        ada = visitor(app, ADA)
        share_with_ada(local, "run", see_comments=True)
        local.post(comments_url(), json={"body": "@agent how long does it take?"})
        run = wait_for(lambda: (r := runs_on(local)) and r[0]["phase"] == "tool" and r[0])
        assert (run["activity"], run["since"], run["note"]) == ("Running: Install x", "2026-12-09T10:00:22+00:00", "Timing the install.")
        steps = local.get(f"/api/agent-runs/{run['id']}/steps").json()
        assert [(s["kind"], s["label"], s["end"], s["writing"]) for s in steps["steps"]] == [
            ("model", "Waiting for the model", 1796810402.0, None),  # 2 s from the ask to its first token
            ("thinking", "Thinking", 1796810420.0, None),
            ("shell", "Running: Install x", None, 1.0),  # and 1 s writing the call
        ]
        assert (steps["notes"][0]["text"], steps["notes"][0]["writing"]) == ("Timing the install.", 1.0)
        now = local.get(f"/api/agent-runs/{run['id']}/processes").json()
        assert now == {"processes": [], "jobs": []}  # no such unit here: nothing to list
        [seen] = [r for t in ada.get(comments_url()).json() for r in t["runs"]]
        assert seen["phase"] == "tool" and seen["note"] is None and seen["activity"] == ""  # how far, not what
        assert ada.get(f"/api/agent-runs/{run['id']}/steps").status_code in (403, 404)
        local.post(f"/api/agent-runs/{run['id']}/stop")
