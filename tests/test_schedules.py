"""Scheduled tasks: an ask of @agent that comes by itself, once or again and again, in a new thread each time."""

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp_types import Implementation
from people import ADA, visitor
from test_agent_runs import EVERY_ONE, FOURIER, FakeLauncher, answering, comments_url, left_out, listed, make_hub, may_call, wait_for

from pagefellow.agents.schedules import BadSchedule, Schedule, check_when, in_words, machine_zone, next_due
from pagefellow.files import FileStore
from pagefellow.mcp_server import build

LONDON = "Europe/London"
WEEKLY = {"name": "Weekly tidy-up", "prompt": "Look through this week's changes and tidy up.", "page": FOURIER, "cron": "0 9 * * 1"}


def task(**given) -> Schedule:
    kept = {"id": "t1", "name": "T", "prompt": "P", "path": FOURIER, "cron": None, "at": None, "timezone": LONDON}
    kept |= {"model": None, "effort": None, "paused": False, "created": "2026-12-11T20:00:00+00:00", "made_by": "Ada", "next": None}
    return Schedule(**(kept | given))


# ---- When ------------------------------------------------------------------------------------------------


def test_a_cron_task_comes_due_in_its_time_zone_summer_time_included():
    weekly = task(cron="0 9 * * 1")
    assert next_due(weekly, datetime(2026, 12, 11, 20, tzinfo=UTC)) == "2026-12-14T09:00:00+00:00"  # winter: London is UTC
    assert next_due(weekly, datetime(2027, 6, 1, tzinfo=UTC)) == "2027-06-07T08:00:00+00:00"  # summer: an hour ahead
    assert in_words(weekly) == "At 09:00 on Monday"
    assert in_words(task(cron="30 7 * * 1-5")) == "At 07:30 on Monday through Friday"


def test_a_one_time_task_comes_due_at_its_time_and_says_so():
    once = task(at="2026-12-18T15:00")
    assert next_due(once, datetime(2026, 12, 11, tzinfo=UTC)) == "2026-12-18T15:00:00+00:00"
    assert in_words(once) == "Once, on Fri 18 Dec 2026 at 15:00"


@pytest.mark.parametrize(
    ("cron", "at", "zone", "why"),
    [
        ("0 9 * * 1", "2026-12-18T15:00", LONDON, "either `cron`"),
        (None, None, LONDON, "either `cron`"),
        ("61 * * * *", None, LONDON, "isn't a cron expression"),
        ("@daily", None, LONDON, "five fields"),
        ("*/30 * * * *", None, LONDON, "more often than once an hour"),
        (None, "2026-12-01T09:00", LONDON, "has passed"),
        (None, "next friday", LONDON, "isn't a time"),
        ("0 9 * * 1", None, "Mars/Olympus", "isn't a time zone"),
    ],
)
def test_a_time_that_cant_be_is_refused_with_why(cron, at, zone, why):
    with pytest.raises(BadSchedule, match=why):
        check_when(cron, at, zone, datetime(2026, 12, 11, 20, tzinfo=UTC))


def test_every_hour_is_as_often_as_a_task_comes():
    assert check_when("0 * * * *", None, LONDON, datetime(2026, 12, 11, 20, tzinfo=UTC)) is None


def test_the_machines_time_zone_is_its_iana_name(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("TZ", "America/New_York")
    assert machine_zone() == "America/New_York"
    monkeypatch.setenv("TZ", "Nowhere/Special")
    ZoneInfo(machine_zone())  # whatever the machine has, or UTC


# ---- Setting one up ------------------------------------------------------------------------------------------


def test_the_person_sets_up_lists_pauses_and_deletes_a_task(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json={**WEEKLY, "timezone": LONDON})
        assert made.status_code == 201, made.text
        made = made.json()
        assert made["when"] == "At 09:00 on Monday" and made["page_title"] == "Fourier" and not made["paused"]
        assert datetime.fromisoformat(made["next"]) > datetime.now(UTC) and made["last_run"] is None
        assert [t["id"] for t in local.get("/api/schedules").json()] == [made["id"]]
        paused = local.patch(f"/api/schedules/{made['id']}", json={"paused": True}).json()
        assert paused["paused"] and paused["name"] == "Weekly tidy-up" and paused["cron"] == "0 9 * * 1"
        changed = local.patch(f"/api/schedules/{made['id']}", json={"at": "2099-01-01T08:00", "paused": False}).json()
        assert (changed["cron"], changed["at"], changed["next"]) == (None, "2099-01-01T08:00", "2099-01-01T08:00:00+00:00")
        assert local.delete(f"/api/schedules/{made['id']}").status_code == 204
        assert local.get("/api/schedules").json() == []
        assert local.delete(f"/api/schedules/{made['id']}").status_code == 404


def test_a_tasks_runs_get_its_own_mcp_servers_and_only_read_with_them_unless_the_person_says_otherwise(
    content: Path, certs: str, tmp_path: Path, mcp_status: None
):
    launcher = FakeLauncher(answering("Done."))
    with TestClient(make_hub(content, certs, tmp_path, launcher)) as local:
        listed(local)
        plain = local.post("/api/schedules", json=WEEKLY).json()
        assert (plain["servers"], plain["read_only"]) == (None, True)
        mail = local.post("/api/schedules", json={**WEEKLY, "servers": ["claude.ai Gmail"]}).json()
        assert (mail["servers"], mail["read_only"], mail["model"]) == (["claude.ai Gmail"], True, None)
        renamed = local.patch(f"/api/schedules/{mail['id']}", json={"name": "Mail"}).json()
        assert (renamed["servers"], renamed["read_only"]) == (["claude.ai Gmail"], True)  # not given: as they were
        assert local.patch(f"/api/schedules/{mail['id']}", json={"servers": ["a,b"]}).status_code == 422
        older = local.post("/api/schedules", json={**WEEKLY, "read_only": False}).json()["id"]  # as one from before tasks had their own
        assert not local.patch(f"/api/schedules/{older}", json={"name": "Older"}).json()["read_only"]
        assert local.patch(f"/api/schedules/{older}", json={"servers": ["garmin"]}).json()["read_only"]  # its first ones: to read with
        assert local.patch(f"/api/schedules/{older}", json={"servers": ["garmin"], "read_only": False}).json()["read_only"] is False
        assert local.patch(f"/api/schedules/{older}", json={"servers": []}).json()["read_only"] is False  # then as the person set it
        for at, (task_id, change) in enumerate(
            [(plain["id"], {}), (mail["id"], {}), (mail["id"], {"read_only": False}), (mail["id"], {"servers": []})]
        ):
            assert local.patch(f"/api/schedules/{task_id}", json=change).status_code == 200
            assert local.post(f"/api/schedules/{task_id}/run").status_code == 200
            wait_for(lambda at=at: len(launcher.started) == at + 1)
            wait_for(lambda t=task_id: {s["id"]: s for s in local.get("/api/schedules").json()}[t]["last_status"] == "answered")
    default, reading, writing, none = (run["command"] for run in launcher.started)
    assert left_out(default) == EVERY_ONE  # the person's default: none
    assert may_call(reading, "mcp__claude_ai_Gmail__search_threads") and not may_call(reading, "mcp__claude_ai_Gmail__send_message")
    assert not may_call(reading, "mcp__garmin__get_sleep")
    assert may_call(writing, "mcp__claude_ai_Gmail__send_message") and not may_call(writing, "mcp__garmin__get_sleep")
    assert left_out(none) == EVERY_ONE


def test_a_task_that_cant_be_is_refused(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        assert local.post("/api/schedules", json={**WEEKLY, "cron": "* * * * *"}).status_code == 422
        assert local.post("/api/schedules", json={**WEEKLY, "page": "notes/nowhere"}).status_code == 404
        assert local.post("/api/schedules", json={**WEEKLY, "name": " "}).status_code == 422
        assert local.post("/api/schedules", json={**WEEKLY, "agent": {"model": "gpt-4", "effort": "low"}}).status_code == 422
        assert local.get("/api/schedules").json() == []


def test_guests_have_no_scheduled_tasks(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        local.put("/api/shares/folder/notes", json={"people": [ADA], "comments": True, "agent": "run"})
        assert local.post("/api/schedules", json=WEEKLY).status_code == 201
        guest = visitor(app, ADA)
        assert guest.get("/api/schedules").status_code == 404
        assert guest.post("/api/schedules", json=WEEKLY).status_code in (404, 405)


def test_a_hub_without_agents_has_no_scheduled_tasks(content: Path, tmp_path: Path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<div id=root></div>")
    from pagefellow.app import create_app

    with TestClient(create_app(content, dist)) as local:
        assert local.get("/api/schedules").status_code == 404


def test_a_task_follows_its_page_and_waits_in_the_trash_with_it(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json=WEEKLY).json()
        assert local.patch(f"/api/pages/{FOURIER}", json={"to": "notes/deep/fourier"}).status_code == 204
        assert [t["page"] for t in local.get("/api/schedules").json()] == ["notes/deep/fourier"]

        item = local.delete("/api/folders/notes/deep").json()  # into the trash: the task waits there with its page
        assert item["tasks"] == 1
        assert local.get("/api/schedules").json() == []
        assert local.get(f"/api/schedules/{made['id']}").status_code == 404
        assert [i["tasks"] for i in local.get("/api/trash").json()] == [1]
        local.post("/api/pages", json={"path": "notes/deep/fourier", "content": "# Another\n"})  # its old address taken meanwhile
        assert local.delete("/api/pages/notes/deep/fourier").json()["tasks"] == 0  # not the task of the page there before

        assert local.post(f"/api/trash/{item['id']}/restore").json() == {"path": "notes/deep-2/index"}  # Undo: back where the page is
        [back] = local.get("/api/schedules").json()
        assert (back["id"], back["page"], back["next"]) == (made["id"], "notes/deep-2/fourier", made["next"])

        item = local.delete("/api/pages/notes/deep-2/fourier").json()
        assert local.delete(f"/api/trash/{item['id']}").status_code == 204  # gone for good: the task with it
        assert app.state.agents.state.tasks_in_trash() == {}
        assert local.get("/api/schedules").json() == []


def test_a_task_in_the_trash_doesnt_come_due_and_is_back_from_its_next_time_on(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json=WEEKLY).json()
        schedules = app.state.agents.schedules
        item = local.delete(f"/api/pages/{FOURIER}").json()
        due = datetime.fromisoformat(made["next"])
        assert schedules.come_due(due + timedelta(days=1)) == []
        local.post(f"/api/trash/{item['id']}/restore")
        [back] = local.get("/api/schedules").json()
        assert back["next"] == (due + timedelta(days=7)).isoformat()  # not the Monday it missed in the trash
        assert schedules.come_due(due + timedelta(days=1)) == []
        assert len(schedules.come_due(due + timedelta(days=7, seconds=30))) == 1


# ---- Coming due ---------------------------------------------------------------------------------------------


def threads_on(local: TestClient, page: str = FOURIER) -> list[dict]:
    return local.get(comments_url(page)).json()


def test_a_task_that_comes_due_asks_in_a_new_thread_and_the_agent_answers_there(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("Nothing to tidy this week."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json={**WEEKLY, "timezone": LONDON}).json()
        due = datetime.fromisoformat(made["next"])
        [run] = app.state.agents.schedules.come_due(due + timedelta(seconds=30))
        [thread] = wait_for(lambda: (t := threads_on(local)) and len(t[0]["comments"]) == 2 and t)
        ask, answer = thread["comments"]
        assert ask["schedule"] == made["id"] and ask["body"] == WEEKLY["prompt"] and not ask["author"]["agent"]
        assert answer["body"] == "Nothing to tidy this week." and answer["run"] == run.id
        assert thread["anchor"] is None and thread["runs"][0]["schedule"] == made["id"]
        now = local.get("/api/schedules").json()[0]
        assert now["last"] == made["next"] and now["last_status"] == "answered" and now["last_thread"] == thread["id"]
        assert datetime.fromisoformat(now["next"]) == due + timedelta(days=7)
        # The next week: a new thread, a new conversation, told where the run before answered.
        app.state.agents.schedules.come_due(due + timedelta(days=7, seconds=30))
        wait_for(lambda: len(threads_on(local)) == 2 and all(len(t["comments"]) == 2 for t in threads_on(local)))
    first, second = launcher.started
    for started in (first, second):
        assert "--resume" not in started["command"]
        assert 'scheduled task of the person\'s, "Weekly tidy-up" (At 09:00 on Monday, Europe/London time)' in started["prompt"]
        assert WEEKLY["prompt"] in started["prompt"] and "runs late" not in started["prompt"]
    assert "This is its first run." in first["prompt"] and "It came due Mon " in first["prompt"]
    assert "Its previous run was on Mon " in second["prompt"] and "ran it by hand" not in second["prompt"]
    assert f"in thread `{thread['id']}` on `{FOURIER}`" in second["prompt"]


def test_a_task_missed_while_the_hub_was_off_comes_due_once_late(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering())
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json={**WEEKLY, "cron": "0 9 * * *"}).json()
        three_days_on = datetime.fromisoformat(made["next"]) + timedelta(days=3, hours=2)
        assert len(app.state.agents.schedules.come_due(three_days_on)) == 1
        assert app.state.agents.schedules.come_due(three_days_on) == []  # once, not for each day missed
        wait_for(lambda: launcher.started)
        assert datetime.fromisoformat(local.get("/api/schedules").json()[0]["next"]) > three_days_on
    assert "runs late (the hub was off, or the task paused, at that time)" in launcher.started[0]["prompt"]


def test_a_task_has_its_planned_time_once_its_run_exists(content: Path, certs: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """The worker may start a run the moment it's there (it's woken, or it looks): by then the task must say when it
    planned it, or the run isn't told it's late."""
    app = make_hub(content, certs, tmp_path, FakeLauncher(answering()))
    with TestClient(app) as local:
        runs = app.state.agents
        schedules = runs.schedules
        made = local.post("/api/schedules", json={**WEEKLY, "cron": "0 9 * * *"}).json()
        seen = []
        changed = runs.changed

        def look_then_wake(run):  # as the worker is woken: the run is kept by now
            if run.schedule == made["id"]:
                task = schedules.get(run.schedule)
                seen.append((task.last_run, task.last))
            return changed(run)

        monkeypatch.setattr(runs, "changed", look_then_wake)
        late = datetime.fromisoformat(made["next"]) + timedelta(days=3, hours=2)
        (run,) = schedules.come_due(late)
        assert seen[0] == (run.id, made["next"])
        due = schedules.due_of(run)
        assert due and due.late and due.planned == datetime.fromisoformat(made["next"])


def test_a_task_skips_its_time_while_its_run_before_is_still_at_work(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)  # keeps going until stopped
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json={**WEEKLY, "cron": "0 9 * * *"}).json()
        due = datetime.fromisoformat(made["next"])
        app.state.agents.schedules.come_due(due)
        wait_for(lambda: launcher.running)
        assert app.state.agents.schedules.come_due(due + timedelta(days=1)) == []
        now = local.get("/api/schedules").json()[0]
        assert now["note"].startswith("Skipped ") and now["note"].endswith("its run before was still at work")
        assert len(threads_on(local)) == 1


def test_a_paused_task_doesnt_come_due_and_run_now_runs_it_all_the_same(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering())
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json={**WEEKLY, "cron": None, "at": "2099-01-01T08:00"}).json()
        local.patch(f"/api/schedules/{made['id']}", json={"paused": True})
        assert app.state.agents.schedules.come_due(datetime(2099, 1, 2, tzinfo=UTC)) == []
        ran = local.post(f"/api/schedules/{made['id']}/run").json()
        assert ran["next"] is None and ran["last_run"]  # a one-time task that has run
        wait_for(lambda: len(threads_on(local)) == 1 and len(threads_on(local)[0]["comments"]) == 2)
        local.patch(f"/api/schedules/{made['id']}", json={"paused": False})
        assert app.state.agents.schedules.come_due(datetime(2099, 1, 2, tzinfo=UTC)) == []  # never again
    assert "The person ran it by hand, now" in launcher.started[0]["prompt"]


def test_at_agent_in_a_tasks_prompt_asks_only_once(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering())
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json={**WEEKLY, "prompt": "@agent summarise the week"}).json()
        local.post(f"/api/schedules/{made['id']}/run")
        wait_for(lambda: launcher.started)
        wait_for(lambda: len(threads_on(local)[0]["comments"]) == 2)
        assert len(threads_on(local)[0]["runs"]) == 1


def test_a_task_runs_with_its_own_model_or_the_persons_default(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering())
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        own = local.post("/api/schedules", json={**WEEKLY, "agent": {"model": "claude-sonnet-5-5", "effort": "low"}}).json()
        default = local.post("/api/schedules", json=WEEKLY).json()
        local.post(f"/api/schedules/{own['id']}/run")
        local.post(f"/api/schedules/{default['id']}/run")
        wait_for(lambda: len(launcher.started) == 2)
        person = local.get("/api/agent-settings").json()["person"]
    by_task = {s["run"].schedule: s["command"] for s in launcher.started}
    assert by_task[own["id"]][by_task[own["id"]].index("--model") + 1] == "claude-sonnet-5-5"
    assert by_task[default["id"]][by_task[default["id"]].index("--model") + 1] == person["model"]


# ---- Agents set them up --------------------------------------------------------------------------------------


def call(app, tool: str, **arguments):
    """Calls one of the hub's tools as Claude Code would."""
    agents = app.state.agents

    async def go():
        server = build(agents.store, agents.comments, FileStore(agents.store), {}, agents=agents)
        async with Client(server, client_info=Implementation(name="claude-code", version="1")) as client:
            return await client.call_tool(tool, arguments)

    return asyncio.run(go())


def test_an_agent_sets_up_lists_changes_and_deletes_a_task(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        made = call(app, "schedule_task", **WEEKLY, timezone=LONDON)
        assert not made.is_error, made.content
        task = made.structured_content
        assert task["made_by"] == "Claude Code" and task["when"] == "At 09:00 on Monday"
        [listed] = call(app, "list_scheduled_tasks").structured_content["result"]
        assert listed["id"] == task["id"]
        changed = call(app, "change_scheduled_task", task=task["id"], cron="30 7 * * 1-5").structured_content
        assert changed["when"] == "At 07:30 on Monday through Friday"
        refused = call(app, "schedule_task", **{**WEEKLY, "cron": "*/5 * * * *"})
        assert refused.is_error and "more often than once an hour" in refused.content[0].text
        assert not call(app, "delete_scheduled_task", task=task["id"]).is_error
        assert local.get("/api/schedules").json() == []


def test_an_agent_gives_a_task_the_persons_servers_by_name_to_read_with(content: Path, certs: str, tmp_path: Path, mcp_status: None):
    app = make_hub(content, certs, tmp_path, FakeLauncher(answering()))
    with TestClient(app) as local:
        listed(local)
        wrong = call(app, "schedule_task", **WEEKLY, servers=["Gmail"])  # its label, not its name
        assert wrong.is_error and "'garmin', 'claude.ai Gmail'" in wrong.content[0].text
        task = call(app, "schedule_task", **WEEKLY, servers=["claude.ai Gmail"]).structured_content
        assert (task["servers"], task["read_only"]) == (["claude.ai Gmail"], True)
        changed = call(app, "change_scheduled_task", task=task["id"], servers=["garmin"], read_only=False).structured_content
        assert (changed["servers"], changed["read_only"]) == (["garmin"], False)
        assert call(app, "change_scheduled_task", task=task["id"], servers=[]).structured_content["servers"] == []


def test_without_agents_there_are_no_tools_for_tasks(tmp_path: Path):
    from pagefellow.comments import CommentStore
    from pagefellow.pages import PageStore

    store = PageStore(tmp_path, None)
    server = build(store, CommentStore(store), FileStore(store), {})

    async def names():
        async with Client(server) as client:
            return {tool.name for tool in (await client.list_tools()).tools}

    assert "schedule_task" not in asyncio.run(names())


def test_a_task_that_cant_post_its_thread_says_why_and_doesnt_try_again_and_again(content: Path, certs: str, tmp_path: Path):
    app = make_hub(content, certs, tmp_path, None)
    with TestClient(app) as local:
        made = local.post("/api/schedules", json=WEEKLY).json()
        due = datetime.fromisoformat(made["next"])
        schedules = app.state.agents.schedules
        start = schedules.runs.comments.start
        schedules.runs.comments.start = lambda *args, **kwargs: (_ for _ in ()).throw(OSError("disk full"))
        try:
            assert schedules.come_due(due) == []
            assert schedules.come_due(due + timedelta(minutes=1)) == []
        finally:
            schedules.runs.comments.start = start
        now = local.get("/api/schedules").json()[0]
        assert now["note"].startswith("Couldn't run Mon ") and now["note"].endswith("disk full")
        assert datetime.fromisoformat(now["next"]) == due + timedelta(days=7) and threads_on(local) == []
