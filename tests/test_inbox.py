"""The inbox: every comment thread on every page in one place, with up to when the person read each."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from people import ADA, visitor
from test_agent_runs import FakeLauncher, answering, make_hub, wait_for

from pagefellow.app import create_app
from pagefellow.comments import CommentStore, Origin
from pagefellow.comments import routes as comments_routes
from pagefellow.history import Author
from pagefellow.index import Index
from pagefellow.pages import PageStore


def comments_url(page: str, *rest: str) -> str:
    return "/api/comments" + "".join(f"/{part}" for part in rest) + f"?page={page}"


def inbox(local: TestClient) -> list[dict]:
    answer = local.get("/api/inbox")
    assert answer.status_code == 200
    return answer.json()


def test_threads_of_every_page_with_their_page_and_when_they_were_read(hub):
    _, local = hub
    on_fourier = local.post(comments_url("notes/fourier"), json={"body": "Check the sign"}).json()
    local.post(comments_url("loose"), json={"body": "Whole page"})
    found = {item["page"]: item for item in inbox(local)}
    assert set(found) == {"notes/fourier", "loose"}
    assert found["notes/fourier"]["title"] == "Fourier"
    assert found["notes/fourier"]["thread"]["comments"][0]["body"] == "Check the sign"
    assert found["notes/fourier"]["thread"]["runs"] == [] and found["notes/fourier"]["read"] is None

    seen = on_fourier["comments"][-1]["created"]
    mark = {"page": "notes/fourier", "thread": on_fourier["id"], "up_to": seen}
    assert local.put("/api/inbox/read", json=mark).status_code == 204
    assert {item["page"]: item["read"] for item in inbox(local)} == {"notes/fourier": seen, "loose": None}

    local.put("/api/inbox/read", json={**mark, "up_to": None})  # unread again
    assert all(item["read"] is None for item in inbox(local))


def test_a_thread_on_a_folders_page_nobody_wrote_yet_is_there(hub, content: Path):
    _, local = hub
    local.post(comments_url("notes/deep"), json={"body": "What goes here?"})  # `notes/deep` has no index.md
    [item] = inbox(local)
    assert (item["page"], item["title"], item["icon"]) == ("notes/deep/index", "deep", None)
    assert not (content / "notes" / "deep" / "index.md").exists()  # a comment doesn't write the page

    page = local.get("/api/pages/notes/deep/index").json()
    written = {"content": "# Deep things\n", "base": page["version"]}
    assert local.put("/api/pages/notes/deep/index", json=written).status_code == 200
    [item] = inbox(local)  # once it's written: still there, once
    assert item["title"] == "Deep things"


def test_a_deleted_pages_threads_are_gone_also_if_their_file_stayed(hub, content: Path):
    _, local = hub
    local.post(comments_url("loose"), json={"body": "Hm"})
    kept = (content / ".comments" / "loose.json").read_bytes()
    assert local.delete("/api/pages/loose").status_code == 200  # into the trash
    (content / ".comments" / "loose.json").write_bytes(kept)  # left behind, as when the page is deleted outside the app
    assert inbox(local) == []


def test_a_read_mark_follows_its_page_when_it_moves(hub):
    _, local = hub
    thread = local.post(comments_url("loose"), json={"body": "Hm"}).json()
    local.put("/api/inbox/read", json={"page": "loose", "thread": thread["id"], "up_to": "2026-12-08T10:00:00+00:00"})
    assert local.patch("/api/pages/loose", json={"to": "notes/loose"}).status_code in (200, 204)
    [item] = inbox(local)
    assert (item["page"], item["read"]) == ("notes/loose", "2026-12-08T10:00:00+00:00")
    refused = local.put("/api/inbox/read", json={"page": "nowhere", "thread": thread["id"], "up_to": None})
    assert refused.status_code == 404


def test_a_thread_the_device_has_already_is_only_named(hub):
    _, local = hub
    threads = {page: local.post(comments_url(page), json={"body": f"On {page}"}).json() for page in ("loose", "notes/fourier")}
    has = {item["page"]: item["version"] for item in inbox(local)}

    def since() -> dict[str, dict]:
        answer = local.post("/api/inbox", json={"versions": [*has.values(), "of-a-thread-since-deleted"]})
        assert answer.status_code == 200
        return {item["page"]: item for item in answer.json()}

    assert {page: (item["version"], item["thread"]) for page, item in since().items()} == {page: (has[page], None) for page in has}

    local.post(comments_url("loose", threads["loose"]["id"], "replies"), json={"body": "Another thing"})
    changed = since()
    assert [c["body"] for c in changed["loose"]["thread"]["comments"]] == ["On loose", "Another thing"]
    assert changed["loose"]["version"] != has["loose"] and changed["notes/fourier"]["thread"] is None

    # Reading one changes its mark, not the thread.
    at = "2026-12-08T10:00:00+00:00"
    local.put("/api/inbox/read", json={"page": "notes/fourier", "thread": threads["notes/fourier"]["id"], "up_to": at})
    assert (since()["notes/fourier"]["read"], since()["notes/fourier"]["thread"]) == (at, None)

    local.delete(comments_url("loose", threads["loose"]["id"]))
    assert set(since()) == {"notes/fourier"}


def test_resolved_threads_only_the_latest(hub, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(comments_routes, "RESOLVED_IN_INBOX", 1)
    _, local = hub
    threads = [local.post(comments_url("loose"), json={"body": f"Thread {n}"}).json() for n in range(3)]
    for thread in threads[:2]:
        local.patch(comments_url("loose", thread["id"]), json={"resolved": True})
    shown = {item["thread"]["comments"][0]["body"]: item["thread"]["resolved"] for item in inbox(local)}
    assert shown == {"Thread 1": True, "Thread 2": False}  # the open one, and the latest resolved


def test_an_ask_of_the_agent_shows_with_its_run(content: Path, certs: str, tmp_path: Path):
    launcher = FakeLauncher(answering("Fixed the sign."))
    app = make_hub(content, certs, tmp_path, launcher)
    with TestClient(app) as local:
        local.post(comments_url("notes/fourier"), json={"body": "@agent check the sign"})
        [item] = wait_for(lambda: [i for i in inbox(local) if len(i["thread"]["comments"]) == 2])  # answered
    assert [c["body"] for c in item["thread"]["comments"]] == ["@agent check the sign", "Fixed the sign."]
    assert [run["comment"] for run in item["thread"]["runs"]] == [item["thread"]["comments"][0]["id"]]


def test_the_inbox_is_the_persons(hub):
    app, local = hub
    local.put("/api/shares?kind=page&path=notes/fourier", json={"people": [ADA], "comments": True})
    ada = visitor(app, ADA)
    assert ada.get("/api/inbox").status_code in (403, 404)
    assert ada.post("/api/inbox", json={"versions": []}).status_code in (403, 404, 405)
    assert ada.put("/api/inbox/read", json={"page": "notes/fourier", "thread": "abcdef", "up_to": None}).status_code in (403, 404, 405)


def test_threads_going_on_from_an_answer_elsewhere_show_both_ways_and_the_folder_is_read_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Each thread the inbox showed read every page's comments and the whole folder again: all of it, once now."""
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "fourier.md").write_text("# Fourier\n")
    (pages / "laplace.md").write_text("# Laplace\n")
    with TestClient(create_app(pages, tmp_path / "dist")) as local:
        comments = CommentStore(PageStore(pages))  # as an agent's answer is made: through the store
        asked = comments.start("fourier", "@agent the first question", Author("Ada", agent=False), None)
        answer = comments.reply("fourier", asked.id, "An answer.", Author("Claude Code", agent=True), run="run1")
        origin = Origin("fourier", asked.id, answer.comments[-1].id, "run1")
        on = comments.start("laplace", "The same, for Laplace", Author("Ada", agent=False), None, origin=origin)
        for n in range(5):
            comments.start("laplace", f"Another {n}", Author("Ada", agent=False), None)

        scans, scan = [], Index.pages

        def counted(index: Index):
            scans.append(index)
            return scan(index)

        monkeypatch.setattr(Index, "pages", counted)
        found = {item["thread"]["id"]: item["thread"] for item in inbox(local)}
    assert len(scans) <= 3  # every thread, the inbox's titles, the links': not one more a thread (it was 9 here)
    shown = found[on.id]["origin"]
    assert (shown["page"], shown["thread"], shown["title"], shown["said"]) == ("fourier", asked.id, "Fourier", "An answer.")
    assert found[asked.id]["continued"] == [
        {"comment": answer.comments[-1].id, "page": "laplace", "title": "Laplace", "thread": on.id, "said": "The same, for Laplace"}
    ]
