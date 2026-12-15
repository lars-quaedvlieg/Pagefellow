from pathlib import Path

import pygit2
import pytest

from pagefellow.history import History
from pagefellow.pages import PageStore


@pytest.fixture
def repo(tmp_path: Path) -> pygit2.Repository:
    repo = pygit2.init_repository(tmp_path)
    repo.config["user.name"] = "Writer"
    repo.config["user.email"] = "writer@example.com"
    return repo


def messages(repo: pygit2.Repository) -> list[str]:
    return [commit.message for commit in repo.walk(repo.head.target)]


def test_changes_are_grouped_into_one_commit(repo: pygit2.Repository, tmp_path: Path):
    history = History.of(tmp_path)
    store = PageStore(tmp_path, history)
    page = store.create("notes/a", "# A")
    store.save("notes/a", "# A, edited", base=page.version)
    store.create("b", "# B")
    history.commit()
    assert messages(repo) == ["3 changes\n\nCreate notes/a\nEdit notes/a\nCreate b"]
    commit = repo[repo.head.target]
    assert commit.author.name == "Writer"
    assert {entry.name for entry in commit.tree} == {"notes", "b.md"}


def test_a_page_getting_pages_inside_is_one_change_of_its_own(repo: pygit2.Repository, tmp_path: Path):
    history = History.of(tmp_path)
    store = PageStore(tmp_path, history)
    store.create("trip", "# Trip")
    history.commit()
    store.create("trip/day-one", "# Day one")
    history.commit()
    assert messages(repo)[0] == "2 changes\n\ntrip gets pages inside\nCreate trip/day-one"


def test_deletes_and_moves_are_committed_too(repo: pygit2.Repository, tmp_path: Path):
    history = History.of(tmp_path)
    store = PageStore(tmp_path, history)
    store.create("notes/a", "# A")
    store.create("c", "# C")
    history.commit()
    store.move_folder("notes", "archive")
    store.delete("c")
    history.commit()
    assert messages(repo)[0] == "2 changes\n\nMove notes to archive\nDelete c"
    assert [entry.name for entry in repo[repo.head.target].tree] == [".trash", "archive"]  # c waits in the trash


def test_nothing_is_committed_when_the_pages_end_up_unchanged(repo: pygit2.Repository, tmp_path: Path):
    history = History.of(tmp_path)
    store = PageStore(tmp_path, history)
    page = store.create("a", "# A")
    history.commit()
    page = store.save("a", "# Changed", base=page.version)
    store.save("a", "# A", base=page.version)
    history.commit()
    assert messages(repo) == ["Create a"]


def test_no_history_outside_a_git_repository(tmp_path: Path):
    assert History.of(tmp_path) is None


def test_a_move_and_the_links_it_updates_are_one_change(repo: pygit2.Repository, tmp_path: Path):
    history = History.of(tmp_path)
    store = PageStore(tmp_path, history)
    store.create("a", "# A")
    store.create("b", "# B\n\n[A](a)\n")
    history.commit()
    store.move("a", "c")
    history.commit()
    commit = repo[repo.head.target]
    assert commit.message == "Move a to c"
    assert (commit.tree / "b.md").data == b"# B\n\n[A](c)\n"
