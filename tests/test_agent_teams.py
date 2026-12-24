"""An agent asks other agents (@agent in a comment it writes; their answers come back to it), and the plan's
usage limit (a run it stops goes on by itself once it resets)."""

import asyncio
import json
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from mcp import Client
from people import ADA, visitor
from test_agent_runs import (
    EVERY_ONE,
    FOURIER,
    INIT,
    FakeLauncher,
    comments_of,
    comments_url,
    left_out,
    lines_of,
    listed,
    make_hub,
    may_call,
    replay,
    result,
    runs_on,
    share_with_ada,
    transcript_of,
    wait_for,
    write,
)
from test_mcp import INITIALIZE
from test_schedules import call

from pagefellow.agents import claude, worker
from pagefellow.agents.claude.log import ClaudeLog
from pagefellow.agents.program import Window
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
        again = run_of(local, run["id"])  # before its agent ends: then it's no longer running (on a busy machine, in time)
        launcher.running.clear()
    assert again["status"] == "running" and again["resumes"]
    assert [c["body"] for c in comments_of(local, thread)] == ["@agent build the page"]  # nothing said of the limit in the thread
    command = launcher.started[1]["command"]
    assert command[command.index("--resume") + 1] == "sess-1"  # its own conversation so far
    assert "usage limit stopped you" in launcher.started[1]["prompt"]


def test_with_going_on_turned_off_it_waits_until_the_person_says_go_on(content: Path, certs: str, tmp_path: Path, looks):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        settings = local.get("/api/agent-settings").json()
        helper = {"model": "claude-sonnet-5-5", "effort": "medium", "servers": [], "read_only": False}
        assert settings["after_limit"] is True and settings["helper"] == helper
        changed = local.put("/api/agent-settings", json={"person": settings["person"], "guest": settings["guest"], "after_limit": False})
        assert changed.json()["after_limit"] is False and changed.json()["helper"] == settings["helper"]  # not given: as it was
        local.post(comments_url(), json={"body": "@agent build the page"})
        run = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])[0]
        write(tmp_path / "runs" / f"{run['id']}.jsonl", INIT, limit_event("rejected", time.time() - 3600), LIMITED)
        limited = wait_for(lambda: (r := run_of(local, run["id"]))["status"] == "limited" and r)
        launcher.running.discard(run["id"])
        looks.looked(local.app.state.agents)
        assert run_of(local, run["id"])["status"] == "limited" and len(launcher.started) == 1
        assert local.post(f"/api/agent-runs/{run['id']}/resume").json()["status"] in ("queued", "running")
        wait_for(lambda: len(launcher.started) == 2)
        launcher.running.clear()
    assert limited["activity"] == "The plan's usage limit stopped it"
    assert "--resume" not in launcher.started[1]["command"]  # it was stopped at its first step: nothing to go on from


# ---- An agent asks agents ----------------------------------------------------------------------------------


def mcp(local: TestClient, tool: str, arguments: dict, key: str) -> dict:
    """Calls one of the hub's tools over HTTP, as an @agent run's Claude Code does: with its run's key."""
    accept = {"accept": "application/json, text/event-stream", "host": "127.0.0.1:8790"}
    started = local.post("/api/mcp", json=INITIALIZE, headers=accept)
    headers = {**accept, "mcp-session-id": started.headers.get("mcp-session-id", ""), RUN_HEADER: key, "mcp-protocol-version": "2025-06-18"}
    headers = {name: value for name, value in headers.items() if value}
    local.post("/api/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"}, headers=headers)
    call = {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": tool, "arguments": arguments}}
    said = local.post("/api/mcp", json=call, headers=headers).text
    return json.loads(said[said.index("{") :].split("\n")[0]) if not said.startswith("{") else json.loads(said)


def test_an_agent_asks_another_with_at_agent_in_its_comment_and_answers_once_its_answer_came_back(
    content: Path, certs: str, tmp_path: Path
):
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        thread = local.post(comments_url(), json={"body": "@agent write it up, and have the proof checked"}).json()["id"]
        lead = wait_for(lambda: [r for r in runs_on(local) if r["status"] == "running"])[0]
        wait_for(lambda: launcher.started)  # marked running a moment before its process is started
        lead_log, lead_input = tmp_path / "runs" / f"{lead['id']}.jsonl", launcher.started[0]["input"]
        asked = mcp(local, "add_comment", {"page": FOURIER, "body": "@agent check the proof in section 2"}, key_of(launcher.started[0]))
        assert not asked["result"].get("isError"), asked
        helper = wait_for(lambda: [r for r in runs_on(local) if r.get("lead") == lead["id"]])[0]
        wait_for(lambda: len(launcher.started) == 2)
        # Its turn ends while the helper works: a note on how far it is, not its answer.
        write(lead_log, INIT, replay(json.loads(lines_of(lead_input)[0])["uuid"]), result("Asked an agent to check the proof."))
        wait_for(lambda: len(comments_of(local, thread)) == 2)
        assert run_of(local, lead["id"])["status"] == "running"
        write(tmp_path / "runs" / f"{helper['id']}.jsonl", INIT, result("The proof holds."))
        sent = wait_for(lambda: len(lines_of(lead_input)) == 3 and json.loads(lines_of(lead_input)[1]))
        helped = comments_of(local, asked_thread(local, helper))
        write(lead_log, replay(sent["uuid"]), result("Written up; the proof holds."))
        wait_for(lambda: run_of(local, lead["id"])["status"] == "answered")
        [listed] = local.get(f"/api/agent-runs/{lead['id']}/helpers").json()
        launcher.running.clear()
    told = launcher.started[0]["prompt"]
    assert "a new thread is a new agent" in told and "a reply in a thread is the same agent going on" in told
    assert "You're a helper" in launcher.started[1]["prompt"] and "check the proof in section 2" in launcher.started[1]["prompt"]
    assert launcher.started[1]["command"][launcher.started[1]["command"].index("--model") + 1] == "claude-sonnet-5-5"
    assert [c["body"] for c in helped] == ["@agent check the proof in section 2", "The proof holds."]  # a thread of its own
    assert sent["uuid"] == worker.message_id(helped[1]["id"]) and "The proof holds." in sent["message"]["content"]
    assert [c["body"] for c in comments_of(local, thread)][1:] == ["Asked an agent to check the proof.", "Written up; the proof holds."]
    assert listed["run"]["status"] == "answered" and listed["run"]["lead"] == lead["id"] and listed["page_title"]


def test_a_helper_of_a_guests_ask_gets_no_more_of_the_persons_servers_than_guests_do(
    content: Path, certs: str, tmp_path: Path, mcp_status: None
):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        listed(local)
        quick = {"model": "claude-haiku-5-5", "effort": "low"}
        local.put("/api/agent-settings", json={"person": quick, "guest": quick, "helper": {**quick, "servers": ["garmin"]}})
        share_with_ada(local, "run", see_comments=True)
        visitor(app, ADA).post(comments_url(), json={"body": "@agent have the proof checked"})
        wait_for(lambda: launcher.started)
        asked = mcp(local, "add_comment", {"page": FOURIER, "body": "@agent check the proof"}, key_of(launcher.started[0]))
        assert not asked["result"].get("isError"), asked
        wait_for(lambda: len(launcher.started) == 2)
        local.post(comments_url(), json={"body": "@agent have it checked too"})
        wait_for(lambda: len(launcher.started) == 3)
        asked = mcp(local, "add_comment", {"page": FOURIER, "body": "@agent check it too"}, key_of(launcher.started[2]))
        wait_for(lambda: len(launcher.started) == 4)
        reading = {**quick, "servers": ["claude.ai Gmail"], "read_only": True}
        local.post(comments_url(), json={"body": "@agent who wrote?", "agent": reading})
        wait_for(lambda: len(launcher.started) == 5)
        mcp(local, "add_comment", {"page": FOURIER, "body": "@agent rename my run"}, key_of(launcher.started[4]))
        wait_for(lambda: len(launcher.started) == 6)
        launcher.running.clear()
    _, guests_helper, _, persons_helper, _, readers_helper = launcher.started
    assert left_out(guests_helper["command"]) == EVERY_ONE  # the guests' default, not the helpers'
    assert left_out(persons_helper["command"]) == (["mcp__claude_ai_Gmail"], True)  # the helpers' default: Garmin
    assert may_call(persons_helper["command"], "mcp__garmin__set_name")
    assert may_call(readers_helper["command"], "mcp__garmin__get_sleep")  # the helpers' default too …
    assert not may_call(readers_helper["command"], "mcp__garmin__set_name")  # … but no more than the agent that asked it may do


def test_an_agent_that_may_only_read_gets_no_more_through_a_task_or_an_agent_at_work(
    content: Path, certs: str, tmp_path: Path, mcp_status: None
):
    """What it read (a mail, say) could ask it to: a task that may send, a message to an agent that may."""
    launcher = FakeLauncher(lambda run, command: None)
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        listed(local)
        quick = {"model": "claude-haiku-5-5", "effort": "low", "servers": ["claude.ai Gmail"]}
        writers = local.post(comments_url(), json={"body": "@agent answer my mail", "agent": quick}).json()["id"]
        wait_for(lambda: launcher.started)
        local.post(comments_url(), json={"body": "@agent who wrote?", "agent": {**quick, "read_only": True}})
        wait_for(lambda: len(launcher.started) == 2)
        writer, reader = map(key_of, launcher.started)
        weekly = {"name": "Weekly", "prompt": "Who wrote?", "page": FOURIER, "cron": "0 9 * * 1", "servers": ["claude.ai Gmail"]}

        def asks(key: str, tool: str, **arguments) -> dict:
            return mcp(local, tool, arguments, key)["result"]

        refused = asks(reader, "schedule_task", **weekly, read_only=False)
        assert refused["isError"] and "only read" in refused["content"][0]["text"]
        reading = asks(reader, "schedule_task", **weekly)["structuredContent"]
        assert reading["read_only"]
        writing = asks(writer, "schedule_task", **weekly, read_only=False)["structuredContent"]
        assert not writing["read_only"]
        assert asks(reader, "change_scheduled_task", task=reading["id"], read_only=False)["isError"]
        assert asks(reader, "change_scheduled_task", task=writing["id"], prompt="Send it on")["isError"]
        assert not asks(reader, "change_scheduled_task", task=reading["id"], prompt="Who wrote today?").get("isError")
        assert {t["id"]: t["prompt"] for t in local.get("/api/schedules").json()} == {
            reading["id"]: "Who wrote today?",
            writing["id"]: "Who wrote?",
        }

        asks(reader, "reply_to_comment", page=FOURIER, thread=writers, body="@agent send it on")
        helper = wait_for(lambda: [r for r in runs_on(local) if r["lead"]])[0]  # not told to the agent at work there
        assert asked_thread(local, helper) == writers and helper["read_only"] and helper["lead"] == launcher.started[1]["run"].id
        launcher.running.clear()


def asked_thread(local: TestClient, run: dict) -> str:
    """The thread a run was asked in."""
    return next(t["id"] for t in local.get(comments_url()).json() if any(r["id"] == run["id"] for r in t["runs"]))


def test_one_layer_deep_a_reply_goes_on_with_the_same_agent_and_stopping_the_lead_stops_its_helpers(
    content: Path, certs: str, tmp_path: Path, looks
):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    agents = app.state.agents
    with TestClient(app) as local:
        local.post(comments_url(), json={"body": "@agent plan it"})
        wait_for(lambda: launcher.started)
        lead = launcher.started[0]["run"].id
        with agents.asked_by(key_of(launcher.started[0])):
            first = agents.comments.start(FOURIER, "@agent draft section 1", AGENT, None)
        wait_for(lambda: len(launcher.started) == 2)
        helper = launcher.started[1]["run"]
        write(
            tmp_path / "runs" / f"{helper.id}.jsonl", {**INIT, "session_id": "helper-1"}, {**result("Drafted."), "session_id": "helper-1"}
        )
        answer = wait_for(lambda: (c := comments_of(local, first.id))[1:] and c[1])
        with agents.asked_by(key_of(launcher.started[1])):  # a helper's @agent starts nothing
            agents.comments.start(FOURIER, "@agent draft section 3 for me", AGENT, None)
        agents.comments.start(FOURIER, "@agent an agent without a run's key", AGENT, None)  # nor one Pagefellow doesn't run
        wait_for(lambda: not run_of(local, helper.id)["listens"])  # its input ends a moment after its answer
        launcher.running.discard(helper.id)  # and its program with it
        with agents.asked_by(key_of(launcher.started[0])):  # a reply under the helper's answer: the same agent goes on
            agents.comments.reply(FOURIER, first.id, "@agent now section 2", AGENT, parent=answer["id"])
        wait_for(lambda: len(launcher.started) == 3)
        looks.looked(local.app.state.agents)
        assert len(launcher.started) == 3
        local.post(f"/api/agent-runs/{lead}/stop")
        stopped = {r["id"]: r["status"] for r in runs_on(local)}
        launcher.running.clear()
    going_on = launcher.started[2]
    assert going_on["run"].lead == lead and going_on["command"][going_on["command"].index("--resume") + 1] == "helper-1"
    assert stopped[lead] == stopped[going_on["run"].id] == "stopped" and stopped[helper.id] == "answered"


def test_its_tools_say_the_usage_limits_and_there_are_no_team_tools(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app):
        names = [tool.name for tool in asyncio.run(tools_of(app)).tools]
    assert "usage_limits" in names and "ask_helper" not in names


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
