"""What open pages hear of: files that change (the watcher), and an agent's steps."""

import asyncio
import contextlib
import json
import threading
from collections.abc import AsyncIterator, Iterator
from pathlib import Path

from conftest import retrying
from fastapi.testclient import TestClient
from people import ADA, token, visitor
from test_agent_runs import FOURIER, FakeLauncher, comments_url, make_hub, runs_on, share_with_ada, wait_for, write

from pagefellow.events import ContentWatcher
from pagefellow.state import FOLDER as STATE


async def listening(watcher: ContentWatcher) -> AsyncIterator[list[str]]:
    """What the watcher tells from now on: after the empty batch that says so."""
    updates = watcher.subscribe()
    assert await asyncio.wait_for(anext(updates), timeout=5) == []
    return updates


async def first_change(root: Path, change, state: Path | None = None) -> list[str]:
    watcher = ContentWatcher(root, state)
    watcher.start()
    try:
        updates = await listening(watcher)
        return await retrying(change, anext(updates))  # until the watcher, which doesn't say when it's up, has heard it
    finally:
        await watcher.stop()


def test_reports_changed_pages_by_path(tmp_path: Path):
    (tmp_path / "notes").mkdir()
    page = tmp_path / "notes" / "a.md"
    assert asyncio.run(first_change(tmp_path, lambda: page.write_text("# A"))) == ["notes/a"]


def test_ignores_hidden_files_like_git(tmp_path: Path):
    (tmp_path / ".git").mkdir()

    def change():
        (tmp_path / ".git" / "index").write_text("x")  # ignored
        (tmp_path / "b.md").write_text("# B")

    assert asyncio.run(first_change(tmp_path, change)) == ["b"]


def test_a_pages_comments_changing_is_the_page_changing(tmp_path: Path):
    (tmp_path / ".comments" / "notes").mkdir(parents=True)
    comments = tmp_path / ".comments" / "notes" / "a.json"
    assert asyncio.run(first_change(tmp_path, lambda: comments.write_text("{}"))) == ["notes/a"]


def test_a_new_folder_of_comments_stands_for_the_pages_they_are_on(tmp_path: Path):
    """Its files can go unheard: the watcher only hears of them from a moment after the folder was made."""
    watcher = ContentWatcher(tmp_path)
    comments = tmp_path / ".comments" / "notes"
    (comments / "deeper").mkdir(parents=True)
    (comments / "deeper" / "a.json").write_text("{}")
    assert watcher.paths_of([comments]) == watcher.paths_of([comments.parent]) == ["notes/deeper/a"]
    assert watcher.paths_of([tmp_path / ".comments" / "gone"]) == []  # again already
    (tmp_path / "project" / ".git").mkdir(parents=True)
    (tmp_path / "project" / "a.md").write_text("# A")
    assert watcher.paths_of([tmp_path / "project"]) == ["project"]  # not all that's in it, which may be a lot


def test_folder_settings_stand_for_their_folder_and_state_for_dot_hub(tmp_path: Path):
    (tmp_path / "notes").mkdir()
    (tmp_path / STATE).mkdir()

    def change():
        (tmp_path / "notes" / ".folder.yaml").write_text("space: true")
        (tmp_path / ".folder.yaml").write_text("order: [notes/]")
        (tmp_path / STATE / "state.sqlite").write_text("x")

    seen: set[str] = set()

    async def collect():
        watcher = ContentWatcher(tmp_path)
        watcher.start()
        try:
            updates = await listening(watcher)
            seen.update(await retrying(change, anext(updates)))
            while seen != {"notes", "", STATE}:
                seen.update(await asyncio.wait_for(anext(updates), timeout=5))
        finally:
            await watcher.stop()

    asyncio.run(collect())
    assert seen == {"notes", "", STATE}


def test_the_state_kept_elsewhere_is_watched_there_and_told_as_ever(tmp_path: Path):
    content, elsewhere = tmp_path / "content", tmp_path / "dev-state"
    content.mkdir()
    elsewhere.mkdir()
    assert asyncio.run(first_change(content, lambda: (elsewhere / "state.sqlite").write_text("x"), elsewhere)) == [STATE]


# ---- Over /api/events ------------------------------------------------------------------------------------


@contextlib.contextmanager
def open_page(local: TestClient, app, email: str | None = None) -> Iterator[list[dict]]:
    """What a page that's open hears meanwhile: the person's, or a guest's (`email`). It's asked in
    Pagefellow's own loop, as a server would: the test client waits for an answer to end, and this one doesn't."""
    heard: list[dict] = []
    connected = threading.Event()
    headers = [(b"cf-access-jwt-assertion", token(email).encode())] if email else []
    scope = {"type": "http", "method": "GET", "path": "/api/events", "query_string": b"", "headers": headers}

    async def receive():
        await asyncio.Event().wait()  # it doesn't leave

    async def send(message):
        if message["type"] == "http.response.start":
            asyncio.get_running_loop().call_later(0.05, connected.set)  # it listens by then
        lines = message.get("body", b"").decode().splitlines()
        heard.extend(json.loads(line.removeprefix("data:")) for line in lines if line.startswith("data:"))

    task = local.portal.start_task_soon(app.state.front_door if email else app, scope, receive, send)
    assert connected.wait(5)
    try:
        yield heard
    finally:
        task.cancel()


def asks(heard: list[dict]) -> list[dict]:
    return [ask for change in heard for ask in change["asks"]]


def step(tmp_path: Path, run: dict, name: str) -> None:
    """The agent of a running ask reads a file."""
    call = {"type": "tool_use", "id": name, "name": "Read", "input": {"file_path": f"/home/x/{name}"}}
    write(tmp_path / "runs" / f"{run['id']}.jsonl", {"type": "assistant", "message": {"id": name, "content": [call]}})


def test_a_connection_says_something_at_once_so_no_proxy_holds_it_back(content: Path, certs: str, tmp_path: Path):
    """The page loads what it missed once it's connected, and behind Cloudflare it only hears that with the first bytes."""
    app = make_hub(content, certs, tmp_path, FakeLauncher(lambda run, command: None))
    with TestClient(app) as local:
        share_with_ada(local, "run")
        for email in (None, ADA):  # the person's page, and a guest's
            with open_page(local, app, email) as heard:
                wait_for(lambda heard=heard: heard, seconds=5)  # nothing changed, and the ping comes only after 15 s
                assert heard[0] == {"paths": [], "asks": []}


def test_an_agents_steps_come_as_they_are_so_nothing_is_loaded_for_them(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local, open_page(local, app) as heard:
        thread = local.post(comments_url(), json={"body": "@agent go"}).json()
        wait_for(lambda: [ask for ask in asks(heard) if ask["run"]["status"] == "running"])
        step(tmp_path, asks(heard)[-1]["run"], "notes.md")
        told = wait_for(lambda: [ask for ask in asks(heard) if ask["run"]["activity"] == "Reading notes.md"])[-1]
        assert (told["page"], told["thread"]) == (FOURIER, thread["id"])
        assert told["run"] == runs_on(local)[0]  # what loading the thread would say
        step(tmp_path, told["run"], "next.md")  # right after: told too, a moment later
        wait_for(lambda: asks(heard)[-1]["run"]["activity"] == "Reading next.md")
        local.post(f"/api/agent-runs/{told['run']['id']}/stop")
        wait_for(lambda: asks(heard)[-1]["run"]["status"] == "stopped")
    assert not [name for change in heard for name in change["paths"] if name.startswith(".agent")]  # asks aren't pages


def test_a_guest_hears_only_of_asks_in_threads_they_see_and_not_what_others_do(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(lambda run, command: None)
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        share_with_ada(local, "run")  # of the comments, only their own
        with open_page(local, app, ADA) as heard:
            local.post(comments_url(), json={"body": "@agent look at ~/secret-project"})
            [persons] = wait_for(lambda: [run for run in runs_on(local) if run["status"] == "running"])
            visitor(app, ADA).post(comments_url(), json={"body": "@agent and this?"})
            [theirs] = wait_for(lambda: [run for run in runs_on(local) if run["asker"] == ADA and run["status"] == "running"])
            step(tmp_path, persons, "secret.md")
            step(tmp_path, theirs, "fourier.md")
            wait_for(lambda: [ask for ask in asks(heard) if ask["run"]["activity"] == "Reading fourier.md"])
            assert {ask["run"]["asker"] for ask in asks(heard)} == {ADA}

            share_with_ada(local, "run", see_comments=True)  # now all of them: how far the person's is, not what it does
            step(tmp_path, persons, "more-secret.md")
            told = wait_for(lambda: [ask["run"] for ask in asks(heard) if ask["run"]["id"] == persons["id"]])
            assert {run["status"] for run in told} == {"running"} and "secret" not in json.dumps(heard)
            assert all(run["session"] is None for run in told)
        for run in (persons, theirs):
            local.post(f"/api/agent-runs/{run['id']}/stop")


def test_a_page_that_links_to_a_file_elsewhere_is_still_a_page_and_the_watcher_goes_on(tmp_path: Path):
    """Followed, the link led out of the folder, and the error ended the watcher: no page heard of a change again."""
    pages, elsewhere = tmp_path / "pages", tmp_path / "elsewhere.md"
    pages.mkdir()
    elsewhere.write_text("# Elsewhere")
    watcher = ContentWatcher(pages)
    (pages / "linked.md").symlink_to(elsewhere)
    assert watcher.path_of(pages / "linked.md") == "linked"
    assert watcher.path_of(tmp_path / "outside.md") is None

    def change():
        (pages / "another.md").unlink(missing_ok=True)  # (made again each time, until the watcher hears it)
        (pages / "another.md").symlink_to(elsewhere)
        (pages / "b.md").write_text("# B")

    assert "b" in asyncio.run(first_change(pages, change))
