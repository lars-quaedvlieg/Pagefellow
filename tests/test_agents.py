"""Agents as an optional part of Pagefellow: a hub without them, how one is set up with them, and what
they're told. (What asking one does: `test_agent_runs`.)"""

import ast
import json
import subprocess
from dataclasses import dataclass
from importlib.metadata import EntryPoint
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from people import ADA, visitor
from test_agent_runs import (
    FOURIER,
    LAPLACE,
    FakeLauncher,
    answering,
    ask,
    comments_of,
    comments_url,
    make_hub,
    runs_on,
    wait_for,
)

import pagefellow
from pagefellow.agents import config
from pagefellow.agents.claude import ClaudeCode
from pagefellow.agents.config import LOGS, AgentsConfig
from pagefellow.agents.launcher import LaunchFailed, SystemdLauncher
from pagefellow.agents.program import AgentProgram, Choice, Progress
from pagefellow.agents.run import Run
from pagefellow.app import create_app
from pagefellow.environment import BadSetting

# ---- A hub without agents --------------------------------------------------------------------------------


@pytest.fixture
def without(content: Path, tmp_path: Path):
    (tmp_path / "dist").mkdir()
    with TestClient(create_app(content, tmp_path / "dist")) as local:
        yield local


def test_without_agents_at_agent_is_just_text_and_the_app_is_told_not_to_offer_it(without: TestClient):
    assert without.get("/api/me").json()["agents"] is False
    choice = {"model": "claude-opus-5-6", "effort": "high"}  # from a tab opened while Pagefellow had agents
    thread = without.post(comments_url(), json={"body": "@agent are you there?", "agent": choice})
    assert thread.status_code == 201
    assert without.post(comments_url(FOURIER, thread.json()["id"], "replies"), json={"body": "@agent hello?"}).status_code == 201
    [shown] = without.get(comments_url()).json()
    assert len(shown["comments"]) == 2 and shown["runs"] == []
    assert [entry["thread"]["runs"] for entry in without.get("/api/inbox").json()] == [[]]


def test_without_agents_there_are_no_routes_for_them_and_no_answer_to_go_on_from(without: TestClient):
    assert without.get("/api/agent-settings").status_code == 404
    assert without.put("/api/agent-settings", json={}).status_code in (404, 405)
    assert without.post("/api/agent-runs/abc/stop").status_code in (404, 405)
    thread = without.post(comments_url(), json={"body": "a question"}).json()
    origin = {"page": FOURIER, "thread": thread["id"], "comment": thread["comments"][0]["id"]}
    assert without.post(comments_url(LAPLACE), json={"body": "on from there", "origin": origin}).status_code == 422


def test_without_agents_what_they_answered_before_still_shows(content: Path, certs: str, tmp_path: Path):
    """Agents switched off later: their answers are comments like any, and the threads they're in go on."""
    with TestClient(make_hub(content, certs, tmp_path, FakeLauncher(answering("It's a series.")))) as local:
        thread = local.post(comments_url(), json={"body": "@agent what is it?"}).json()
        wait_for(lambda: len(local.get(comments_url()).json()[0]["comments"]) == 2)
    with TestClient(create_app(content, tmp_path / "dist")) as local:
        local.post(comments_url(FOURIER, thread["id"], "replies"), json={"body": "Thanks!"})
        [shown] = local.get(comments_url()).json()
    assert [c["body"] for c in shown["comments"]] == ["@agent what is it?", "It's a series.", "Thanks!"] and shown["runs"] == []


def test_the_app_is_told_a_hub_has_agents_guests_too(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        assert local.get("/api/me").json()["agents"] is True
        assert visitor(app, ADA).get("/api/me").json()["agents"] is True


ROOT = Path(pagefellow.__file__).parent


def modules_in(folder: Path) -> set[str]:
    """The modules of a package's folder, by name (`pagefellow.agents.claude.log`; a package's `__init__` by its own)."""
    return {".".join(file.relative_to(ROOT.parent).with_suffix("").parts).removesuffix(".__init__") for file in folder.rglob("*.py")}


def imports_of(file: Path) -> set[str]:
    names = set()
    for node in ast.walk(ast.parse(file.read_text())):
        if isinstance(node, ast.Import):
            names |= {alias.name for alias in node.names}
        elif isinstance(node, ast.ImportFrom):
            names |= {str(node.module), *(f"{node.module}.{alias.name}" for alias in node.names)}
    return names


def test_the_rest_of_pagefellow_knows_agents_only_by_their_seam():
    """So they stay a part that can be left out: past `pagefellow.agents` reaches only what puts Pagefellow together."""
    parts = modules_in(ROOT / "agents") - {"pagefellow.agents"}  # all but the seam itself
    reaching = {file.name for file in ROOT.rglob("*.py") if not file.is_relative_to(ROOT / "agents") and parts & imports_of(file)}
    assert reaching == {"app.py", "openapi.py"}


def test_the_agents_part_knows_claude_code_only_as_an_agent_program():
    """So another program can take its place: Claude Code is found by its name (`PAGEFELLOW_AGENT_PROGRAM`), and
    nothing in `pagefellow.agents` imports it."""
    claude = modules_in(ROOT / "agents" / "claude")
    assert {"pagefellow.agents.claude", "pagefellow.agents.claude.log"} <= claude
    outside = [file for file in ROOT.rglob("*.py") if not file.is_relative_to(ROOT / "agents" / "claude")]
    reaching = {file.name for file in outside if claude & imports_of(file)}
    assert reaching == set()


# ---- Setting one up ------------------------------------------------------------------------------------------


def test_a_hub_has_agents_only_if_its_environment_says_so(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.setattr(SystemdLauncher, "unavailable", lambda _: None)  # wherever the tests run
    assert AgentsConfig.from_environment() is None
    monkeypatch.setenv("PAGEFELLOW_AGENTS", "note")
    assert AgentsConfig.from_environment() == AgentsConfig(None, LOGS, "http://127.0.0.1:8790/api/mcp")
    for name, value in {"PAGEFELLOW_AGENTS": "run", "PAGEFELLOW_PORT": "8800", "PAGEFELLOW_AGENT_LOGS": str(tmp_path / "logs")}.items():
        monkeypatch.setenv(name, value)
    runs = AgentsConfig.from_environment()
    assert runs and isinstance(runs.launcher, SystemdLauncher)
    assert (runs.hub_url, runs.logs) == ("http://127.0.0.1:8800/api/mcp", tmp_path / "logs")
    monkeypatch.setenv("PAGEFELLOW_AGENTS", "yes")
    with pytest.raises(BadSetting, match="PAGEFELLOW_AGENTS is 'yes'"):
        AgentsConfig.from_environment()


def test_what_one_hub_notes_another_on_the_same_pages_runs(content: Path, certs: str, tmp_path: Path):
    with TestClient(make_hub(content, certs, tmp_path, None)) as dev:
        dev.post(comments_url(), json={"body": "@agent from the dev hub"})
        assert [run["status"] for run in runs_on(dev)] == ["queued"]
        with TestClient(make_hub(content, certs, tmp_path, FakeLauncher(answering("From the other one.")))):
            wait_for(lambda: runs_on(dev)[0]["status"] == "answered")
        assert dev.get(comments_url()).json()[0]["comments"][1]["body"] == "From the other one."


# ---- What they're told -----------------------------------------------------------------------------------------


def test_agents_are_told_how_being_asked_in_a_comment_works(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering())
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        local.post(comments_url(), json={"body": "@agent hi"})
        wait_for(lambda: launcher.started)
    command = launcher.started[0]["command"]
    told = command[command.index("--append-system-prompt") + 1]
    assert "Your final message is posted as your reply in the comment thread" in told
    assert f"never by editing their files (`{content}`)" in told  # this hub's, not just anyone's


# ---- The program an ask runs ------------------------------------------------------------------------------


@dataclass
class Said(Progress):
    """A log of nothing but answers: each line a turn's last message (a JSON string)."""

    def read(self, line: str) -> bool:
        self.results.append((json.loads(line), False))
        return True


class Echo(AgentProgram):
    """All an agent program has to be: what can be chosen, its command, and its log read into answers."""

    name = "Echo"
    models = {"echo-1": "Echo 1"}
    efforts = ("low",)
    defaults = {"person": Choice("echo-1", "low"), "guest": Choice("echo-1", "low")}

    def command(self, *, name, session, fork, choice, servers, instructions, offered=()):
        return ["echo-agent", "--new", session, *(["--from", fork] if fork else []), "--with", choice.model if choice else "-"]

    def progress(self):
        return Said()


def test_another_program_runs_the_asks_and_pagefellow_does_the_rest(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: ["It's a series."])
    with TestClient(make_hub(content, certs, tmp_path, launcher, Echo())) as local:
        settings = local.get("/api/agent-settings").json()
        assert (settings["models"], settings["efforts"]) == ([{"id": "echo-1", "label": "Echo 1"}], ["low"])
        assert settings["person"] == {
            "model": "echo-1",
            "effort": "low",
            "servers": None,
            "read_only": False,
        }  # it doesn't say: asks get them all
        assert settings["terminal"] is None  # nothing to go on with in a terminal: the app offers none
        claudes = {"model": "claude-opus-5-6", "effort": "low"}
        assert local.post(comments_url(), json={"body": "@agent go", "agent": claudes}).status_code == 422  # not this program's
        thread = local.post(comments_url(), json={"body": "@agent what is it?"}).json()["id"]
        wait_for(lambda: len(comments_of(local, thread)) == 2)
        ask(local, thread, "@agent and then?")
        comments = wait_for(lambda: (c := comments_of(local, thread))[3:] and c)
        first, second = runs_on(local)
        assert local.get(f"/api/agent-runs/{first['id']}/steps").json() == {"began": None, "last": None, "steps": [], "notes": []}
    assert [c["body"] for c in comments] == ["@agent what is it?", "It's a series.", "@agent and then?", "It's a series."]
    started, then = (each["command"] for each in launcher.started)
    assert started == ["echo-agent", "--new", first["session"], "--with", "echo-1"]  # the conversation Pagefellow named
    assert then == ["echo-agent", "--new", second["session"], "--from", first["session"], "--with", "echo-1"]  # goes on from it
    assert "and then?" in launcher.started[1]["prompt"] and "what is it?" not in launcher.started[1]["prompt"]  # what it hasn't seen


def test_the_program_is_found_by_its_name_and_claude_code_needs_none(monkeypatch: pytest.MonkeyPatch):
    for name in ("PAGEFELLOW_AGENTS", "PAGEFELLOW_AGENT_PROGRAM"):
        monkeypatch.delenv(name, raising=False)
    assert AgentsConfig().program == ClaudeCode()
    monkeypatch.setenv("PAGEFELLOW_AGENTS", "note")
    assert AgentsConfig.from_environment().program == ClaudeCode()
    monkeypatch.setenv("PAGEFELLOW_AGENT_PROGRAM", "echo")
    with pytest.raises(BadSetting, match="PAGEFELLOW_AGENT_PROGRAM is 'echo'; the agent programs installed here are: claude"):
        AgentsConfig.from_environment()
    installed = [EntryPoint("echo", f"{__name__}:Echo", config.ENTRY_POINT_GROUP)]  # as a package would add it
    monkeypatch.setattr(config, "entry_points", lambda group: installed if group == config.ENTRY_POINT_GROUP else [])
    assert isinstance(AgentsConfig.from_environment().program, Echo)


# ---- Where they run: systemd --------------------------------------------------------------------------------


def test_a_hub_that_should_run_agents_says_at_start_if_it_cant(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("PAGEFELLOW_AGENTS", "run")
    monkeypatch.setattr("pagefellow.agents.launcher.shutil.which", lambda name, **_: None if name == "systemd-run" else f"/usr/bin/{name}")
    with pytest.raises(
        BadSetting, match="PAGEFELLOW_AGENTS=run starts each agent as a systemd user service, and this machine has no systemd-run"
    ):
        AgentsConfig.from_environment()
    monkeypatch.setattr("pagefellow.agents.launcher.shutil.which", lambda name, **_: f"/usr/bin/{name}")
    refused = subprocess.CompletedProcess([], 1, "", "Failed to connect to bus: No medium found\n")
    monkeypatch.setattr("pagefellow.agents.launcher.subprocess.run", lambda *_, **__: refused)
    with pytest.raises(BadSetting, match=r"doesn't answer \(`systemctl --user`: Failed to connect to bus: No medium found\)"):
        AgentsConfig.from_environment()


RUN = Run("r1", FOURIER, "t1", "c1", "Sam", False, "running", "2026-12-11T10:00:00+00:00")


def test_systemd_too_busy_to_answer_is_no_reason_to_give_a_run_up(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    def slow(command, **_):
        raise subprocess.TimeoutExpired(command, 30)

    monkeypatch.setattr("pagefellow.agents.launcher.subprocess.run", slow)
    systemd = SystemdLauncher()
    assert systemd.active(RUN)  # asked again soon: taken for over, its answer would never be posted
    systemd.stop(RUN)
    systemd.start(RUN, ["claude"], tmp_path, tmp_path / "prompt", tmp_path / "log.jsonl")  # it may have started: followed all the same


def test_when_systemd_wont_start_a_run_the_thread_says_what_it_said(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    said = "Failed to start transient service unit: Unit pagefellow-agent-r1.service already exists."

    def refuses(command, **_):
        raise subprocess.CalledProcessError(1, command, "", f"{said}\n")

    monkeypatch.setattr("pagefellow.agents.launcher.subprocess.run", refuses)
    with pytest.raises(LaunchFailed) as failed:
        SystemdLauncher().start(RUN, ["claude"], tmp_path, tmp_path / "prompt", tmp_path / "log.jsonl")
    assert str(failed.value) == f"systemd-run: {said}"  # not the whole command line, instructions and all
