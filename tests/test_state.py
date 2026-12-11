import sqlite3
from pathlib import Path

from pagefellow.state import FOLDER, MIGRATIONS, State


def test_starred_in_the_order_starred(tmp_path: Path):
    state = State(tmp_path)
    for page in ["b", "a", "b"]:
        state.star(page)
    assert state.starred() == ["b", "a"]
    state.star("b", False)
    assert state.starred() == ["a"]


def test_recent_latest_first_and_limited(tmp_path: Path, monkeypatch):
    monkeypatch.setattr("pagefellow.state.RECENT", 3)
    state = State(tmp_path)
    for page in ["a", "b", "c", "a", "d"]:
        state.visited(page)
    assert state.recent() == ["d", "a", "c"]


def test_follows_pages_that_move_or_go(tmp_path: Path):
    state = State(tmp_path)
    for page in ["notes/a", "notes/b", "other"]:
        state.star(page)
        state.visited(page)
    state.moved(["notes/a", "notes/b", "other"], lambda page: page.replace("notes/", "old/"))
    state.deleted(["other"])
    assert state.starred() == ["old/a", "old/b"]
    assert sorted(state.recent()) == ["old/a", "old/b"]


def test_kept_out_of_the_pages_history_and_shared(tmp_path: Path):
    State(tmp_path).star("a")
    assert (tmp_path / FOLDER / ".gitignore").read_text().endswith("*\n")
    assert State(tmp_path).starred() == ["a"]  # another hub on the same pages (dev and prod) sees it


def test_a_newer_schema_is_used_as_far_as_its_known(tmp_path: Path):
    State(tmp_path).star("a")
    with sqlite3.connect(tmp_path / FOLDER / "state.sqlite") as db:  # dev's newer code ran
        db.execute("CREATE TABLE later (x)")
        db.execute(f"PRAGMA user_version = {len(MIGRATIONS) + 1}")
    assert State(tmp_path).starred() == ["a"]


def test_recording_tables_from_an_earlier_version_are_dropped(tmp_path: Path):
    State(tmp_path).star("a")
    with sqlite3.connect(tmp_path / FOLDER / "state.sqlite") as db:  # as the version that recorded the machine's load left it
        later = (
            "shares",
            "share_people",
            "guest_visits",
            "moves",
            "agent_runs",
            "agent_defaults",
            "thread_reads",
            "push_devices",
            "schedules",
            "agent_steers",
            "agent_teams",
            "agent_options",
        )  # it had none of these yet
        for table in later:
            db.execute(f"DROP TABLE {table}")
        db.execute("CREATE TABLE samples (series, at, value)")
        db.execute("CREATE TABLE leases (name, holder, until)")
        db.execute("PRAGMA user_version = 3")
    assert State(tmp_path).starred() == ["a"]
    with sqlite3.connect(tmp_path / FOLDER / "state.sqlite") as db:
        tables = {name for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert tables == {"starred", "visits", "shares", "share_people", "guest_visits", "moves"} | {
        "agent_runs",
        "agent_defaults",
        "thread_reads",
        "push_devices",
        "schedules",
        "agent_steers",
        "agent_teams",
        "agent_options",
    }


def test_threads_read_follow_their_page_and_can_be_unread(tmp_path: Path):
    state = State(tmp_path)
    state.read("a", "t1", "2026-12-08T10:00:00+00:00")
    state.read("a", "t1", "2026-12-08T11:00:00+00:00")  # read again, further
    state.read("b", "t2", "2026-12-08T09:00:00+00:00")
    assert state.reads() == {("a", "t1"): "2026-12-08T11:00:00+00:00", ("b", "t2"): "2026-12-08T09:00:00+00:00"}
    state.moved(["a"], lambda path: "c" if path == "a" else path)
    state.deleted(["b"])
    assert state.reads() == {("c", "t1"): "2026-12-08T11:00:00+00:00"}
    state.read("c", "t1", None)
    assert state.reads() == {}
