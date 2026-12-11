"""Agent teams (an agent at work asks helpers, whose answers come back to it) and the plan's usage limit
(a run it stops goes on by itself once it resets)."""

import asyncio
import json
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from mcp import Client
from test_agent_runs import (
    FOURIER,
    INIT,
    FakeLauncher,
    comments_of,
    comments_url,
    lines_of,
    make_hub,
    replay,
    result,
    runs_on,
    transcript_of,
    wait_for,
    write,
)
from test_schedules import call

from pagefellow.agents import claude, worker
from pagefellow.agents.claude.log import ClaudeLog
from pagefellow.agents.program import Choice, Window
from pagefellow.agents.run import CantAskHelpers
from pagefellow.agents.worker import AGENT
from pagefellow.brand import RUN_HEADER, SHORT_NAME
from pagefellow.files import FileStore
from pagefellow.mcp_server import build


def limit_event(status: str, resets: float, used: float = 0.5) -> dict:
    """What Claude Code says of the plan's usage limits as it goes."""
    window = {"utilization": used, "resetsAt": resets, "status": status}
    info = {"status": status, "resetsAt": resets, "rateLimitType": "five_hour", "overageStatus": "rejected"}
    return {"type": "rate_limit_event", "rate_limit_info": {**info, "unifiedWindows": {"five_hour": window}}}


LIMITED = {"type": "result", "subtype": "success", "is_error": True, "result": "You've hit your limit · resets 8:50am"}


def test_its_log_says_how_much_of_the_usage_limits_is_used_and_when_one_is_reached():
    progress = ClaudeLog()
    progress.read(json.dumps(limit_event("allowed", 1_800_000_000, used=0.66)))
    assert progress.limits == (Window("5-hour", 0.66, 1_800_000_000, False),) and progress.limited is None
    progress.read(json.dumps(limit_event("rejected", 1_800_000_000, used=1.02)))
    assert progress.limited == 1_800_000_000 and progress.limits[0].reached
    allowed = limit_event("rejected", 1_800_000_000)
    allowed["rate_limit_info"]["overageStatus"] = "allowed"  # it goes on with extra usage: not stopped
    progress.read(json.dumps(allowed))
    assert progress.limited is None


def key_of(started: dict) -> str:
    """A run's own key to Pagefellow's MCP server, from its command."""
    command = started["command"]
    return json.loads(command[command.index("--mcp-config") + 1])["mcpServers"][SHORT_NAME]["headers"][RUN_HEADER]


def run_of(local: TestClient, run: str, page: str = FOURIER) -> dict:
    return next(r for r in runs_on(local, page) if r["id"] == run)


# ---- The usage limit ----------------------------------------------------------------------------------------


def test_a_run_the_usage_limit_stops_goes_on_from_its_own_conversation_once_it_resets(
    content: Path, certs: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(claude, "PROJECTS", tmp_path / "claude-projects")
    transcript_of(tmp_path, "sess-1", tokens=10_000, idle_minutes=1)  # what it did before the limit
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        thread = local.post(comments_url(), json={"body": "@agent build the page"}).json()["id"]
        run = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])[0]
        log = tmp_path / "runs" / f"{run['id']}.jsonl"
        write(log, INIT, limit_event("rejected", time.time() - worker.AFTER_RESET_SECONDS - 1), LIMITED)
        wait_for(lambda: lines_of(launcher.started[0]["input"])[-1] == "")  # its input ended: Claude Code ends
        launcher.running.discard(run["id"])
        wait_for(lambda: len(launcher.started) == 2)  # it reset just now (in the past here): it went on by itself
        launcher.running.clear()
        again = run_of(local, run["id"])
    assert again["status"] == "running" and again["resumes"]
    assert [c["body"] for c in comments_of(local, thread)] == ["@agent build the page"]  # nothing said of the limit in the thread
    command = launcher.started[1]["command"]
    assert command[command.index("--resume") + 1] == "sess-1"  # its own conversation so far
    assert "usage limit stopped you" in launcher.started[1]["prompt"]


def test_with_going_on_turned_off_it_waits_until_the_person_says_go_on(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        settings = local.get("/api/agent-settings").json()
        assert settings["after_limit"] is True and settings["helper"] == {"model": "claude-sonnet-5-5", "effort": "medium"}
        changed = local.put("/api/agent-settings", json={"person": settings["person"], "guest": settings["guest"], "after_limit": False})
        assert changed.json()["after_limit"] is False and changed.json()["helper"] == settings["helper"]  # not given: as it was
        local.post(comments_url(), json={"body": "@agent build the page"})
        run = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])[0]
        write(tmp_path / "runs" / f"{run['id']}.jsonl", INIT, limit_event("rejected", time.time() - 3600), LIMITED)
        limited = wait_for(lambda: (r := run_of(local, run["id"]))["status"] == "limited" and r)
        launcher.running.discard(run["id"])
        time.sleep(0.3)
        assert run_of(local, run["id"])["status"] == "limited" and len(launcher.started) == 1
        assert local.post(f"/api/agent-runs/{run['id']}/resume").json()["status"] in ("queued", "running")
        wait_for(lambda: len(launcher.started) == 2)
        launcher.running.clear()
    assert limited["activity"] == "The plan's usage limit stopped it"
    assert "--resume" not in launcher.started[1]["command"]  # it was stopped at its first step: nothing to go on from


# ---- Agent teams --------------------------------------------------------------------------------------------


def test_in_a_team_folder_an_agent_asks_helpers_and_answers_once_their_answers_came_back(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        assert local.put(f"/api/agent-teams/{FOURIER}").json() == [FOURIER]
        thread = local.post(comments_url(), json={"body": "@agent write it up, with helpers"}).json()["id"]
        lead = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])[0]
        lead_log, lead_input = tmp_path / "runs" / f"{lead['id']}.jsonl", launcher.started[0]["input"]
        helper = app.state.agents.ask_helper(key_of(launcher.started[0]), FOURIER, "Check the proof in section 2", AGENT)
        wait_for(lambda: len(launcher.started) == 2)
        # Its turn ends while the helper works: a note on how far it is, not its answer.
        write(lead_log, INIT, replay(json.loads(lines_of(lead_input)[0])["uuid"]), result("Asked a helper to check the proof."))
        wait_for(lambda: len(comments_of(local, thread)) == 2)
        assert run_of(local, lead["id"])["status"] == "running"
        write(tmp_path / "runs" / f"{helper.id}.jsonl", INIT, result("The proof holds."))
        sent = wait_for(lambda: len(lines_of(lead_input)) == 3 and json.loads(lines_of(lead_input)[1]))
        helped = comments_of(local, helper.thread)
        write(lead_log, replay(sent["uuid"]), result("Written up; the proof holds."))
        wait_for(lambda: run_of(local, lead["id"])["status"] == "answered")
        [listed] = local.get(f"/api/agent-runs/{lead['id']}/helpers").json()
        launcher.running.clear()
    assert "agent team folder" in launcher.started[0]["prompt"] and "ask_helper" in launcher.started[0]["prompt"]
    assert "You're a helper" in launcher.started[1]["prompt"] and "Check the proof in section 2" in launcher.started[1]["prompt"]
    assert launcher.started[1]["command"][launcher.started[1]["command"].index("--model") + 1] == "claude-sonnet-5-5"
    assert [c["body"] for c in helped] == ["Check the proof in section 2", "The proof holds."]  # in a thread of its own
    assert sent["uuid"] == worker.message_id(helped[1]["id"]) and "The proof holds." in sent["message"]["content"]
    assert [c["body"] for c in comments_of(local, thread)][1:] == ["Asked a helper to check the proof.", "Written up; the proof holds."]
    assert listed["run"]["status"] == "answered" and listed["run"]["lead"] == lead["id"] and listed["page_title"]


def test_helpers_cant_ask_helpers_and_outside_a_team_folder_a_helper_waits_for_the_person(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    agents = app.state.agents
    with TestClient(app) as local:
        local.post(comments_url(), json={"body": "@agent plan it"})
        wait_for(lambda: launcher.started)
        waits = agents.ask_helper(key_of(launcher.started[0]), FOURIER, "Draft section 1", AGENT)
        assert waits.status == "waiting"  # not a team folder: the person decides
        local.put(f"/api/agent-teams/{FOURIER}")
        helper = agents.ask_helper(key_of(launcher.started[0]), FOURIER, "Draft section 2", AGENT, choice=Choice("claude-haiku-5-5", "low"))
        wait_for(lambda: len(launcher.started) == 2)
        with pytest.raises(CantAskHelpers, match="helpers can't ask helpers"):
            agents.ask_helper(key_of(launcher.started[1]), FOURIER, "Draft section 3", AGENT)
        with pytest.raises(CantAskHelpers, match="in a new thread"):  # not in its own thread: one thread each
            agents.ask_helper(key_of(launcher.started[0]), FOURIER, "Draft section 3", AGENT, thread=helper.thread, reply_to=helper.comment)
        with pytest.raises(CantAskHelpers, match="key"):
            agents.ask_helper("not-a-key", FOURIER, "Draft section 4", AGENT)
        refused = call(app, "ask_helper", ask="Draft section 5")  # an agent that isn't one of this hub's runs
        assert refused.is_error and "Only an @agent run of this hub" in str(refused.content)
        lead = launcher.started[0]["run"].id
        local.post(f"/api/agent-runs/{lead}/stop")  # its team goes with it
        stopped = {r["id"]: r["status"] for r in runs_on(local)}
        launcher.running.clear()
    assert stopped[waits.id] == stopped[helper.id] == stopped[lead] == "stopped"
    assert launcher.started[1]["command"][launcher.started[1]["command"].index("--model") + 1] == "claude-haiku-5-5"


def test_only_the_person_makes_team_folders_and_they_follow_their_folder(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        assert local.put("/api/agent-teams/notes/fourier").json() == ["notes/fourier"]
        agents = app.state.agents
        assert agents.team_of("notes/fourier") == "notes/fourier" and agents.team_of("notes/fourier/proof") == "notes/fourier"
        assert agents.team_of("notes/other") is None
        assert local.delete("/api/agent-teams/notes/fourier").json() == []
        assert local.put("/api/agent-teams/notes/nothing-here").status_code == 404
        names = [tool.name for tool in asyncio.run(tools_of(app)).tools]
    assert "ask_helper" in names and "usage_limits" in names and not any("team" in name for name in names)


async def tools_of(app):
    agents = app.state.agents
    server = build(agents.store, agents.comments, FileStore(agents.store), {}, agents=agents)
    async with Client(server) as client:
        return await client.list_tools()


def test_agents_see_how_much_of_the_usage_limits_is_used(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        assert "Not known yet" in str(call(app, "usage_limits").content)
        local.post(comments_url(), json={"body": "@agent plan it"})
        run = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])[0]
        write(tmp_path / "runs" / f"{run['id']}.jsonl", INIT, limit_event("allowed", time.time() + 7200, used=0.4))
        wait_for(lambda: app.state.agents.usage()[0])
        said = str(call(app, "usage_limits").content)
        launcher.running.clear()
    assert "5-hour limit: 40% used" in said and "(in 2.0 h)" in said
