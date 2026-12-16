"""The trash (`pagefellow.trash`): deleted pages wait there a week, to be restored or deleted for good."""

import asyncio
import base64
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pygit2
import pytest
from conftest import eventually
from fastapi.testclient import TestClient

from pagefellow.app import create_app
from pagefellow.comments import CommentStore
from pagefellow.events import ContentWatcher
from pagefellow.files import FileStore
from pagefellow.history import Author, History
from pagefellow.pages import PageNotFound, PageStore
from pagefellow.state import State
from pagefellow.trash import KEEP, NotInTrash, keep_tidy

ME = Author("Robin", agent=False)
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==")


@pytest.fixture
def store(tmp_path: Path) -> PageStore:
    repo = pygit2.init_repository(str(tmp_path), initial_head="main")
    repo.config["user.name"] = "Ada"
    repo.config["user.email"] = "ada@example.com"
    return PageStore(tmp_path, History(repo, quiet=3600))


@pytest.fixture
def comments(store: PageStore) -> CommentStore:
    comments = CommentStore(store)
    store.observers.append(comments)
    return comments


def test_a_deleted_page_waits_in_the_trash_with_its_comments_and_comes_back(store: PageStore, comments: CommentStore):
    store.create("notes/fourier", "# Fourier series\n\nWaves.\n")
    comments.start("notes/fourier", "Is this right?", ME, None)
    item = store.delete("notes/fourier")
    assert (item.path, item.title, item.folder, item.pages) == ("notes/fourier", "Fourier series", False, 1)
    assert item.until == item.at + KEEP
    with pytest.raises(PageNotFound):
        store.get("notes/fourier")
    assert "notes/fourier" not in [page.path for page in store.index.pages()]  # not in the tree, nor in search
    assert [t.path for t in store.trash.items()] == ["notes/fourier"]
    assert store.restore(item.id) == "notes/fourier"
    assert store.get("notes/fourier").content == "# Fourier series\n\nWaves.\n"
    assert [t.comments[0].body for t in comments.threads("notes/fourier")] == ["Is this right?"]
    assert store.trash.items() == []
    assert not (store.root / ".trash" / item.id).exists()  # nothing left behind
    with pytest.raises(NotInTrash):
        store.restore(item.id)


def test_a_page_with_pages_inside_goes_and_comes_back_with_them(store: PageStore, comments: CommentStore):
    store.create("trip/index", "# Trip\n")
    store.create("trip/day-one", "# Day one\n")
    store.create("trip/days/two", "# Day two\n")
    comments.start("trip/days/two", "Rainy", ME, None)
    item = store.delete_folder("trip")
    assert (item.title, item.folder, item.pages) == ("Trip", True, 4)  # `days`, without a page of its own, shows as one
    assert not (store.root / "trip").exists()
    assert store.restore(item.id) == "trip/index"
    assert store.get("trip/day-one").title == "Day one"
    assert [t.comments[0].body for t in comments.threads("trip/days/two")] == ["Rainy"]


def test_a_folder_without_a_page_of_its_own_goes_and_comes_back_with_its_comments(store: PageStore, comments: CommentStore):
    store.create("trip/days/one", "# Day one\n")
    comments.start("trip/index", "Where to?", ME, None)  # on the folder's own page, which nobody wrote
    comments.start("trip/days/index", "How many?", ME, None)
    item = store.delete_folder("trip")
    assert (item.folder, item.pages) == (True, 3)  # it shows as a page, with two inside (`days` and `one`)
    assert not list((store.root / ".comments").rglob("*.json"))  # they went with it
    assert store.restore(item.id) == "trip/index"
    assert [t.comments[0].body for t in comments.threads("trip/index")] == ["Where to?"]
    assert [t.comments[0].body for t in comments.threads("trip/days/index")] == ["How many?"]


def test_restored_beside_a_page_that_took_its_address_meanwhile(store: PageStore, comments: CommentStore):
    store.create("notes/a", "# A\n\nOld.\n")
    comments.start("notes/a", "Old thread", ME, None)
    item = store.delete("notes/a")
    store.create("notes/a", "# A\n\nNew.\n")
    assert store.restore(item.id) == "notes/a-2"
    assert store.get("notes/a-2").content == "# A\n\nOld.\n"
    assert store.get("notes/a").content == "# A\n\nNew.\n"
    assert [t.comments[0].body for t in comments.threads("notes/a-2")] == ["Old thread"]
    assert comments.threads("notes/a") == []


def test_restored_into_a_page_that_has_no_pages_inside_any_more(store: PageStore):
    store.create("notes/index", "# Notes\n")
    store.create("notes/a", "# A\n")
    item = store.delete("notes/a")
    store.delete_folder("notes")  # its own page goes too, as its own item
    store.create("notes", "# Notes again\n")
    assert store.restore(item.id) == "notes/a"
    assert store.get("notes").content == "# Notes again\n"  # it got its folder for it


def test_same_name_twice_is_two_items(store: PageStore):
    for text in ("one", "two"):
        store.create("a", f"# A\n\n{text}\n")
        store.delete("a")
    first, second = store.trash.items()
    assert first.id != second.id
    store.restore(first.id)
    store.restore(second.id)
    assert {store.get("a").content, store.get("a-2").content} == {"# A\n\none\n", "# A\n\ntwo\n"}


def test_deleting_for_good_emptying_and_a_week_passing(store: PageStore):
    for name in ("a", "b", "c"):
        store.create(name, f"# {name.upper()}\n")
        store.delete(name)
    c, b, a = store.trash.items()  # newest first
    store.trash.purge(b.id)
    assert [t.path for t in store.trash.items()] == ["c", "a"]
    assert store.trash.expire(now=a.at + KEEP - timedelta(seconds=1)) == 0
    assert store.trash.expire(now=a.at + KEEP) == 1
    assert store.trash.expire(now=c.at + KEEP) == 1
    assert store.trash.items() == []
    store.create("d", "# D\n")
    item = store.delete("d")  # not in the history yet: it waits for a minute of quiet
    assert store.trash.empty() == 1
    assert store.trash.items() == []
    assert store.history
    store.history.commit()
    assert store.history.latest(f".trash/{item.id}/d.md") == b"# D\n"  # committed before it went
    with pytest.raises(NotInTrash):
        store.trash.purge(a.id)


def test_only_items_of_the_trash_are_reached(store: PageStore):
    store.create("a", "# A\n")
    store.delete("a")
    (store.root / ".trash" / "stray").mkdir()  # not an item: no `trashed.json`
    assert len(store.trash.items()) == 1
    for name in ("stray", "..", "../a", ".git", ""):
        with pytest.raises(NotInTrash):
            store.trash.get(name)


def test_images_go_with_a_trashed_page_and_come_back_with_it(store: PageStore):
    files = FileStore(store)
    store.observers.append(files)
    image = files.add(PNG, "chart.png")
    store.create("a", f"# A\n\n![chart]({image.url})\n")
    assert store.history
    store.history.commit()
    os.utime(store.root / ".files" / image.name, (0, 0))  # added long ago
    item = store.delete("a")
    assert not (store.root / ".files" / image.name).exists()  # in the history, as for any image no page links to
    store.restore(item.id)
    assert (store.root / ".files" / image.name).read_bytes() == PNG


def test_stars_go_with_the_page_and_stay_gone(store: PageStore, tmp_path: Path):
    state = State(tmp_path)
    store.observers.append(state)
    store.create("a", "# A\n")
    state.star("a")
    item = store.delete("a")
    store.restore(item.id)
    assert state.starred() == []


def test_the_history_says_what_happened(store: PageStore):
    store.create("a", "# A\n")
    assert store.history
    store.history.commit()
    item = store.delete("a")
    store.history.commit()
    store.restore(item.id)
    store.history.commit()
    repo = store.history.repo
    assert [c.message for c in repo.walk(repo.head.target)][:2] == ["Restore a from the trash", "Delete a"]
    versions = store.history.versions("a.md")
    assert versions[0].moved_from and versions[0].moved_from.startswith(".trash/")


def test_the_watcher_tells_open_apps_when_the_trash_changes(tmp_path: Path):
    watcher = ContentWatcher(tmp_path)
    assert watcher.path_of(tmp_path / ".trash" / "20261215-120000-a" / "a.md") == ".trash"
    assert watcher.path_of(tmp_path / ".trash" / "20261215-120000-a" / ".comments" / "a.json") == ".trash"


@pytest.fixture
def client(tmp_path: Path):
    content = tmp_path / "content"
    (content / "notes").mkdir(parents=True)
    (content / "index.md").write_text("# Home\n")
    (content / "notes" / "index.md").write_text("# Notes\n")
    (content / "notes" / "a.md").write_text("# A\n")
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<div id=root></div>")
    with TestClient(create_app(content, dist)) as client:
        yield client


def test_the_trash_over_the_api(client: TestClient):
    item = client.delete("/api/pages/notes/a").json()
    assert (item["path"], item["title"], item["pages"]) == ("notes/a", "A", 1)
    assert datetime.fromisoformat(item["until"]) - datetime.fromisoformat(item["at"]) == KEEP
    assert [t["id"] for t in client.get("/api/trash").json()] == [item["id"]]
    assert client.post(f"/api/trash/{item['id']}/restore").json() == {"path": "notes/a"}
    assert client.get("/api/pages/notes/a").json()["title"] == "A"
    assert client.post(f"/api/trash/{item['id']}/restore").status_code == 404

    folder = client.delete("/api/folders/notes").json()
    assert (folder["folder"], folder["pages"], folder["tasks"]) == (True, 2, 0)
    assert client.delete(f"/api/trash/{folder['id']}").status_code == 204
    assert client.get("/api/trash").json() == []
    assert client.get("/api/pages/notes/a").status_code == 404
    assert client.delete(f"/api/trash/{folder['id']}").status_code == 404

    client.post("/api/pages", json={"path": "b", "content": "# B\n"})
    client.delete("/api/pages/b")
    assert client.delete("/api/trash").status_code == 204
    assert client.get("/api/trash").json() == []


def test_pagefellow_deletes_what_has_been_in_the_trash_a_week_by_itself(store: PageStore):
    store.create("old", "# Old\n")
    store.create("new", "# New\n")
    old = store.delete("old")
    store.delete("new")
    about = old.root / "trashed.json"
    week_ago = (datetime.now(UTC) - KEEP - timedelta(minutes=1)).isoformat()
    about.write_text(about.read_text().replace(old.at.isoformat(), week_ago))

    async def tidy_once():
        tidying = asyncio.create_task(keep_tidy(store.trash, every=3600))
        await eventually(lambda: [t.path for t in store.trash.items()] == ["new"])  # tidied at once, then every hour
        tidying.cancel()

    asyncio.run(tidy_once())
    assert [t.path for t in store.trash.items()] == ["new"]
