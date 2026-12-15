from pathlib import Path

import pygit2
import pytest
from fastapi.testclient import TestClient

from pagefellow.app import create_app
from pagefellow.history import Author, History
from pagefellow.history.versions import PageVersions, VersionNotFound
from pagefellow.pages import PageStore

ADA = Author("Ada", agent=False)
AGENT = Author("Claude Code", agent=True)


@pytest.fixture
def store(tmp_path: Path) -> PageStore:
    repo = pygit2.init_repository(str(tmp_path), initial_head="main")
    repo.config["user.name"] = "Ada"
    repo.config["user.email"] = "ada@example.com"
    return PageStore(tmp_path, History(repo, quiet=3600))  # commits when the test says


def edit(store: PageStore, path: str, content: str, by: Author = ADA) -> None:
    store.update(path, lambda _: content, by=by)
    assert store.history
    store.history.commit()


def test_a_pages_versions_newest_first_with_who_and_what(store: PageStore):
    store.create("notes/a", "# A\n\none\n")
    store.history.commit()  # type: ignore[union-attr]
    edit(store, "notes/a", "# A\n\none\ntwo\n", by=AGENT)
    edit(store, "notes/a", "# A\n\none, two\n")
    versions = PageVersions(store).list("notes/a").versions
    assert [(v.change, v.author) for v in versions] == [("edited", ADA), ("edited", AGENT), ("created", ADA)]


def test_versions_follow_the_page_through_a_move(store: PageStore):
    store.create("a", "# A\n")
    store.history.commit()  # type: ignore[union-attr]
    store.move("a", "notes/a")
    store.history.commit()  # type: ignore[union-attr]
    edit(store, "notes/a", "# A\n\nmore\n")
    versions = PageVersions(store).list("notes/a").versions
    assert [(v.change, v.path, v.moved_from) for v in versions] == [
        ("edited", "notes/a.md", None),
        ("moved", "notes/a.md", "a.md"),
        ("created", "a.md", None),
    ]


def test_what_each_version_changed_and_what_waits_to_be_recorded(store: PageStore):
    store.create("a", "# A\n\none\n")
    store.history.commit()  # type: ignore[union-attr]
    edit(store, "a", "# A\n\ntwo\n")
    versions = PageVersions(store)
    newest, first = versions.list("a").versions
    assert versions.text("a", newest.id[:7]).content == "# A\n\ntwo\n"
    assert versions.text("a", newest.id).previous == "# A\n\none\n"
    assert versions.text("a", first.id).previous is None  # where it began

    store.update("a", lambda _: "# A\n\nthree\n")  # saved, not yet in the history
    assert versions.list("a").pending
    now = versions.text("a", "now")
    assert (now.content, now.previous) == ("# A\n\nthree\n", "# A\n\ntwo\n")
    with pytest.raises(VersionNotFound):
        versions.text("a", "0000000")


def test_any_two_versions_compare(store: PageStore):
    store.create("a", "# A\n\none\n")
    store.history.commit()  # type: ignore[union-attr]
    edit(store, "a", "# A\n\ntwo\n")
    edit(store, "a", "# A\n\nthree\n", by=AGENT)
    versions = PageVersions(store)
    newest, _, first = versions.list("a").versions
    compared = versions.text("a", newest.id, against=first.id)
    assert (compared.content, compared.previous) == ("# A\n\nthree\n", "# A\n\none\n")
    store.update("a", lambda _: "# A\n\nfour\n")
    assert versions.text("a", "now", against=first.id).previous == "# A\n\none\n"
    with pytest.raises(VersionNotFound):
        versions.text("a", newest.id, against="0000000")


def test_restoring_is_a_new_version_on_top(store: PageStore):
    store.create("a", "# A\n\none\n")
    store.history.commit()  # type: ignore[union-attr]
    edit(store, "a", "# A\n\ntwo\n", by=AGENT)
    versions = PageVersions(store)
    first = versions.list("a").versions[-1]
    assert versions.restore("a", first.id).content == "# A\n\none\n"
    store.history.commit()  # type: ignore[union-attr]
    listed = versions.list("a").versions
    assert len(listed) == 3 and listed[0].author == ADA
    assert listed[0].message.startswith("Restore a to its version of ")


def test_over_the_api(tmp_path: Path):
    repo = pygit2.init_repository(str(tmp_path), initial_head="main")
    repo.config["user.name"] = "Ada"
    repo.config["user.email"] = "ada@example.com"
    with TestClient(create_app(tmp_path, tmp_path / "dist", connectors={})) as client:
        client.post("/api/pages", json={"path": "notes/a", "content": "# A\n\none\n"})
        page = client.get("/api/pages/notes/a").json()
        client.put("/api/pages/notes/a", json={"content": "# A\n\ntwo\n", "base": page["version"]})
        not_yet = client.get("/api/history", params={"page": "notes/a"}).json()
        assert not_yet == {"versions": [], "pending": True}  # saved, but not in the history yet
    # Shutting down recorded it.

    with TestClient(create_app(tmp_path, tmp_path / "dist", connectors={})) as client:
        history = client.get("/api/history", params={"page": "notes/a"}).json()
        [version] = history["versions"]
        assert version["author"] == {"name": "Ada", "agent": False, "guest": False} and version["change"] == "created"
        assert not history["pending"] and not version["restored"]
        text = client.get(f"/api/history/{version['id']}", params={"page": "notes/a"}).json()
        assert text == {"content": "# A\n\ntwo\n", "previous": None}
        assert client.get("/api/history/abc1234", params={"page": "notes/a"}).status_code == 404

        current = client.get("/api/pages/notes/a").json()["version"]
        client.put("/api/pages/notes/a", json={"content": "# A\n\nthree\n", "base": current})
        restored = client.post(f"/api/history/{version['id']}/restore", params={"page": "notes/a"}).json()
        assert restored["content"] == "# A\n\ntwo\n"
