"""Recordings (`pagefellow.recordings`): sound comes in, is written down, and becomes a page. With a stand-in for
the speech program (`fake_speech.py`): a tenth of a second of sound at level 5 is the word "5"."""

import ast
import json
import re
import sys
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pygit2
import pytest
from fastapi.testclient import TestClient
from people import ADA, signed_in, visitor
from starlette.websockets import WebSocketDisconnect
from test_agent_runs import FakeLauncher

import pagefellow
from pagefellow.agents.config import AgentsConfig
from pagefellow.app import create_app
from pagefellow.environment import BadSetting
from pagefellow.history import Author
from pagefellow.pages import AlreadyExists, PageNotFound
from pagefellow.recordings import page as pages_of
from pagefellow.recordings.claude import ClaudeCode
from pagefellow.recordings.config import RecordingsConfig
from pagefellow.recordings.recorder import Recorder, made_at
from pagefellow.recordings.schemas import RecordingPiece
from pagefellow.recordings.speech import MODELS
from pagefellow.recordings.store import RecordingStore, wav_header
from pagefellow.recordings.write_up import About, Ask, Better, WriteUp, parts, tagged
from pagefellow.signin import SignIn

FAKE = Path(__file__).with_name("fake_speech.py")
CLAUDE = (sys.executable, str(Path(__file__).with_name("fake_claude.py")))
ID = "0123456789abcdef"
START = {"type": "start", "started": "2026-12-10T17:40:00+01:00"}


def command(*arguments: str) -> tuple[str, ...]:
    return (sys.executable, str(FAKE), *arguments)


def config(*listen: str, claude: bool = False) -> RecordingsConfig:
    return RecordingsConfig(
        listen=command(*(listen or ("listen",))),
        encode=command("encode"),
        decode=command("decode"),
        claude=CLAUDE,
        model="stand-in" if claude else None,
    )


def at(start: int, *levels: int) -> bytes:
    """What the app sends: sound, and the tenth of a second it starts at."""
    return (1600 * start).to_bytes(4, "little") + said(*levels)


def said(*levels: int) -> bytes:
    """Sound: a tenth of a second at each level."""
    return b"".join(level.to_bytes(2, "little") * 1600 for level in levels)


def app_of(content: Path, tmp_path: Path, how: RecordingsConfig | None, signin: SignIn | None = None):
    (tmp_path / "dist").mkdir(exist_ok=True)
    return create_app(content, tmp_path / "dist", recordings_config=how, signin=signin)


@pytest.fixture
def local(content: Path, tmp_path: Path):
    with TestClient(app_of(content, tmp_path, config())) as client:
        yield client


def until(socket, kind: str) -> tuple[dict, list[dict]]:
    """The next message of a kind, and what came before it."""
    before = []
    while (message := socket.receive_json())["type"] != kind:
        assert "went wrong" not in (message.get("problem") or ""), message  # nothing more would come
        before.append(message)
    return message, before


def record(client: TestClient, *levels: int, id_: str = ID) -> str:
    """A whole recording; its page."""
    with client.websocket_connect(f"/api/recordings/{id_}/live") as socket:
        socket.send_json(START)
        until(socket, "have")
        socket.send_bytes(at(0, *levels))
        socket.send_json({"type": "stop", "samples": 1600 * len(levels)})
        return until(socket, "made")[0]["page"]


def wait_for(check, seconds: float = 10.0):
    until_ = time.monotonic() + seconds
    while time.monotonic() < until_:
        if found := check():
            return found
        time.sleep(0.02)
    raise AssertionError("it didn't happen")


def test_what_is_said_comes_as_words_then_better_then_as_a_page(local: TestClient, content: Path):
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)
        assert until(socket, "have")[0]["samples"] == 0
        socket.send_bytes(at(0, 5, 6, 0))
        first, before = until(socket, "piece")
        assert [m["text"] for m in before if m["type"] == "words"] == ["5", "5 6"]
        assert (first["text"], first["better"], first["start"], first["end"]) == ("5 6", False, 0.0, 0.3)
        better, _ = until(socket, "piece")
        assert (better["text"], better["better"], better["start"]) == ("Said 5 6.", True, 0.0)
        socket.send_bytes(at(3, 7))
        socket.send_json({"type": "stop", "samples": 6400})
        page = until(socket, "made")[0]["page"]
    assert page == "recordings/recording-10-dec-2026-17-40"  # as the device's clock had it
    made = local.get(f"/api/pages/{page}").json()
    assert made["title"] == "Recording 10 Dec 2026, 17:40"
    assert f"![Recording, 0 s](/.recordings/{ID}.ogg)\n\nSaid 5 6. Said 7.\n" in made["content"]
    assert local.get("/api/pages/recordings").json()["title"] == "Recordings"
    wait_for(lambda: (content / ".recordings" / ID / "sound.ogg").exists())
    sound = local.get(f"/.recordings/{ID}.ogg")
    assert sound.status_code == 200 and sound.content[44:] == said(5, 6, 0, 7)
    assert sound.headers["cache-control"] == "private, no-store"
    part = local.get(f"/.recordings/{ID}.ogg", headers={"Range": "bytes=0-9"})
    assert part.status_code == 206 and len(part.content) == 10  # a player seeks


def test_a_broken_connection_goes_on_where_pagefellow_has_the_sound(local: TestClient):
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)
        until(socket, "have")
        socket.send_bytes(at(0, 1, 0, 2))
        until(socket, "piece")
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)
        assert until(socket, "have")[0]["samples"] == 4800
        socket.send_bytes(at(9, 4))  # it'd leave a gap: not taken
        socket.send_bytes(at(2, 2, 3, 0))  # some of it is here already
        socket.send_json({"type": "stop", "samples": 8000})
        page = until(socket, "made")[0]["page"]
    assert "Said 1. Said 2 3." in local.get(f"/api/pages/{page}").json()["content"]
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:  # the app missed the answer: it asks again
        socket.send_json(START)
        assert until(socket, "made")[0]["page"] == page
    assert len([p for p in local.get("/api/tree").json()["folders"] if p["path"] == "recordings"]) == 1


def test_pagefellow_stopping_loses_nothing(content: Path, tmp_path: Path):
    with TestClient(app_of(content, tmp_path, config())) as client, client.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)
        socket.send_bytes(at(0, 1, 0, 2, 2))
        until(socket, "piece")
        until(socket, "piece")
    with TestClient(app_of(content, tmp_path, config())) as client, client.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)
        have, _ = until(socket, "have")
        assert have["samples"] == 6400
        assert until(socket, "piece")[0]["text"] == "Said 1."  # what's written down already
        socket.send_json({"type": "stop", "samples": 6400})
        page = until(socket, "made")[0]["page"]
        assert "Said 1. Said 2 2." in client.get(f"/api/pages/{page}").json()["content"]


def test_the_speech_program_stopping_halfway_is_started_again_from_the_last_piece(content: Path, tmp_path: Path):
    with TestClient(app_of(content, tmp_path, config("listen", "0.4", str(tmp_path / "crashed")))) as client:
        page = record(client, 1, 0, 2, 3, 0)
        assert (tmp_path / "crashed").exists()
        assert "Said 1. Said 2 3." in client.get(f"/api/pages/{page}").json()["content"]


def test_without_text_the_sound_is_kept_and_the_page_says_so(content: Path, tmp_path: Path):
    with TestClient(app_of(content, tmp_path, config("broken"))) as client:
        with client.websocket_connect(f"/api/recordings/{ID}/live") as socket:
            socket.send_json(START)
            socket.send_bytes(at(0, 1))
            while (speech := until(socket, "speech")[0])["state"] != "off":
                pass
            assert speech["problem"] == "The speech program stopped (1)"
            socket.send_bytes(at(1, 2))
            socket.send_json({"type": "stop", "samples": 3200})
            page = until(socket, "made")[0]["page"]
        assert "The rest isn't written down: The speech program stopped (1)." in client.get(f"/api/pages/{page}").json()["content"]
        assert client.get(f"/.recordings/{ID}.ogg").content[44:] == said(1, 2)


def test_deleting_a_recording_really_deletes_it_and_its_page_keeps_the_text(local: TestClient, content: Path):
    page = record(local, 4, 0)
    assert local.delete(f"/api/recordings/{ID}").status_code == 204
    assert not (content / ".recordings" / ID).exists()
    assert local.get(f"/.recordings/{ID}.ogg").status_code == 404
    text = local.get(f"/api/pages/{page}").json()["content"]
    assert "Said 4." in text and ".recordings" not in text
    assert local.delete(f"/api/recordings/{ID}").status_code == 404


def test_one_that_goes_on_can_be_thrown_away(local: TestClient, content: Path):
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)
        socket.send_bytes(at(0, 1, 0))
        until(socket, "piece")
        assert local.delete(f"/api/recordings/{ID}").status_code == 204
    assert not (content / ".recordings" / ID).exists()
    assert local.get("/api/pages/recordings").status_code == 404  # no page was made


def test_recordings_stay_out_of_the_pages_history(local: TestClient, content: Path):
    record(local, 4, 0)
    assert (content / ".recordings" / ".gitignore").read_text().endswith("*\n")


def test_two_at_once_each_get_their_page(local: TestClient):
    other = "fedcba9876543210"
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)
        socket.send_bytes(at(0, 1))
        until(socket, "words")
        with local.websocket_connect(f"/api/recordings/{other}/live") as second:
            second.send_json(START)
            while until(second, "speech")[0]["state"] != "waiting":
                pass
            second.send_bytes(at(0, 9))
            second.send_json({"type": "stop", "samples": 1600})
            socket.send_json({"type": "stop", "samples": 1600})
            pages = {until(one, "made")[0]["page"] for one in (socket, second)}
    minute = "recordings/recording-10-dec-2026-17-40"
    assert pages == {minute, f"{minute}-2"}


def test_two_that_finish_in_the_same_moment_make_one_folder():
    class Pages:
        def get(self, path: str):
            raise PageNotFound(path)  # not there yet when this one looks

        def create(self, path: str, text: str, by: Author):
            raise AlreadyExists(path)  # and there when it makes it

    assert pages_of.folder_for(Pages(), "recordings", Author("Ada", agent=False)) == "recordings"


def test_an_id_that_could_be_a_path_is_refused(local: TestClient):
    with pytest.raises(WebSocketDisconnect) as refused, local.websocket_connect("/api/recordings/UPPER_..x/live") as socket:
        socket.send_json(START)
        socket.receive_json()
    assert refused.value.code == 4422
    assert local.delete("/api/recordings/..%2F..%2Fnotes").status_code in (404, 405, 422)


def test_another_sites_page_cant_listen_in(local: TestClient):
    with (
        pytest.raises(WebSocketDisconnect),
        local.websocket_connect(f"/api/recordings/{ID}/live", headers={"origin": "https://evil.example"}) as socket,
    ):
        socket.receive_json()


# ---- Dictations: said into a box in the app -------------------------------------------------------------


def test_a_dictation_sends_its_text_back_and_is_never_a_page(local: TestClient, content: Path):
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json({**START, "dictation": True})
        until(socket, "have")
        socket.send_bytes(at(0, 5, 6, 0, 7))
        socket.send_json({"type": "stop", "samples": 6400})
        _, before = until(socket, "dictated")
    better = [message["text"] for message in before if message["type"] == "piece" and message["better"]]
    assert better == ["Said 5 6.", "Said 7."]
    assert not any(message["type"] == "made" for message in before)
    assert local.get("/api/pages/recordings").status_code == 404  # no page, no folder for them
    wait_for(lambda: not recorder_of(local).sessions)
    assert not (content / ".recordings" / ID / "sound.ogg").exists()  # nothing made of it to keep
    assert local.delete(f"/api/recordings/{ID}").status_code == 204  # the app lets go of it
    assert not (content / ".recordings" / ID).exists()


def test_a_dictation_whose_connection_came_back_after_its_end_still_gets_its_text(local: TestClient):
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json({**START, "dictation": True})
        socket.send_bytes(at(0, 4, 0))
        socket.send_json({"type": "stop", "samples": 3200})
        until(socket, "dictated")
    wait_for(lambda: not recorder_of(local).sessions)
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)  # whether it's one is what it began as
        _, before = until(socket, "dictated")
    assert [message["text"] for message in before if message["type"] == "piece"] == ["Said 4."]


def test_a_dictation_goes_once_its_app_has_its_text_or_never_came_back_for_it(content: Path, tmp_path: Path):
    store, started = RecordingStore(content), datetime.fromisoformat(START["started"])
    done = store.begin(ID, started, dictation=True)
    done.add(said(3))
    done.note(samples=1600, dictated=True)
    left = store.begin("fedcba9876543210", started, dictation=True)
    left.add(said(8, 0))
    with TestClient(app_of(content, tmp_path, config())) as client:
        tidy = recorder_of(client).tidy
        wait_for(lambda: not done.folder.exists())  # Pagefellow tidies as it starts
        now = datetime.now(UTC)
        client.portal.call(tidy, left, now)
        assert left.folder.exists()  # its app may come back
        client.portal.call(tidy, left, now + timedelta(hours=2))
        assert not left.folder.exists()
        assert client.get("/api/pages/recordings").status_code == 404  # nothing of either became a page


# ---- Looking after what's there ------------------------------------------------------------------------


def recorder_of(client: TestClient) -> Recorder:
    return client.app.state.recordings


def test_one_whose_app_never_came_back_becomes_a_page_after_a_day(content: Path, tmp_path: Path):
    recording = RecordingStore(content).begin(ID, datetime.fromisoformat(START["started"]))
    recording.add(said(8, 0))
    with TestClient(app_of(content, tmp_path, config())) as client:
        tidy = recorder_of(client).tidy
        client.portal.call(tidy, recording)
        assert client.get("/api/pages/recordings").status_code == 404  # it may still go on
        client.portal.call(tidy, recording, datetime.now(UTC) + timedelta(days=1, minutes=1))
        assert "Said 8." in client.get("/api/pages/recordings/recording-10-dec-2026-17-40").json()["content"]


def test_one_no_page_has_any_more_goes_after_a_week(local: TestClient, content: Path):
    page = record(local, 4, 0)
    wait_for(lambda: (content / ".recordings" / ID / "sound.ogg").exists())
    recording = RecordingStore(content).get(ID)
    tidy = recorder_of(local).tidy
    wait_for(lambda: not recorder_of(local).sessions)
    local.delete(f"/api/pages/{page}")
    now = datetime.now(UTC)
    local.portal.call(tidy, recording, now)
    local.portal.call(tidy, recording, now + timedelta(days=6))
    assert recording.ogg.exists()
    local.portal.call(tidy, recording, now + timedelta(days=8))
    assert not recording.folder.exists()


# ---- What Claude makes of it (`fake_claude.py` stands in) ----------------------------------------------------


@pytest.fixture
def told(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """What the stand-in for Claude answers."""
    file = tmp_path / "claude.json"
    monkeypatch.setenv("PAGEFELLOW_FAKE_CLAUDE", str(file))
    return lambda **answers: file.write_text(json.dumps(answers))


@pytest.fixture
def written_up(content: Path, tmp_path: Path):
    with TestClient(app_of(content, tmp_path, config(claude=True))) as client:
        yield client


def state(client: TestClient, id_: str = ID) -> dict:
    return client.get(f"/api/recordings/{id_}").json()


def finished(client: TestClient) -> dict:
    return wait_for(lambda: not recorder_of(client).sessions and not (now := state(client))["writing"] and now)


def test_claude_gives_the_page_a_title_a_summary_todos_and_a_better_text(written_up: TestClient, told, content: Path):
    repo = pygit2.Repository(str(content))
    repo.config["user.name"], repo.config["user.email"] = "Ada", "ada@example.com"
    told(text="Five, $6.", about={"title": "Counting #up", "summary": ["It's 5.", "Then *6*."], "todos": ["Say 7"], "place": None})
    made = record(written_up, 5, 6, 0)
    assert made == "recordings/recording-10-dec-2026-17-40"  # there at once, as it was heard
    assert finished(written_up) == {
        "page": "recordings/counting-up",
        "heard": None,
        "writing": False,
        "problem": None,
        "place": None,
    }
    page = written_up.get("/api/pages/recordings/counting-up").json()
    assert page["content"] == (
        f"---\nicon: 🎙️\n---\n# Counting up\n\n![10 Dec 2026, 17:40 · 0 s](/.recordings/{ID}.ogg)\n\n- It's 5.\n- Then \\*6\\*.\n\n"
        "## To do\n\n- [ ] Say 7\n\n## Transcript\n\nFive, \\$6.\n"
    )
    assert written_up.get(f"/api/pages/{made}").json()["path"] == "recordings/counting-up"  # its first address leads there
    recorder_of(written_up).pages.history.commit()  # it'd do so after a minute of quiet
    versions = written_up.get("/api/history", params={"page": "recordings/counting-up"}).json()["versions"]
    assert [(v["change"], v["author"]["name"]) for v in versions] == [("moved", "Claude"), ("edited", "Claude"), ("created", "Ada")]
    first = written_up.get(f"/api/history/{versions[-1]['id']}", params={"page": "recordings/counting-up"}).json()
    assert "Said 5 6." in first["content"]  # as it was heard: still there


ASKED = {"said": "Agent,  look up when   it opens.", "ask": "Look up when the *museum* opens. "}


def agents_on(tmp_path: Path) -> AgentsConfig:
    """Agents that never run: an ask from a recording waits for the person's OK, and the fake starts nothing."""
    return AgentsConfig(FakeLauncher(lambda run, command: []), logs=tmp_path / "runs")


def test_an_ask_heard_in_a_recording_waits_on_its_page_for_the_persons_ok(content: Path, tmp_path: Path, told):
    told(about={"title": "Museum", "asks": [ASKED]})
    (tmp_path / "dist").mkdir()
    hub = create_app(content, tmp_path / "dist", recordings_config=config(claude=True), agents_config=agents_on(tmp_path))
    with TestClient(hub) as local:
        record(local, 5, 6, 0)
        assert finished(local)["page"] == "recordings/museum"
        [thread] = local.get("/api/comments", params={"page": "recordings/museum"}).json()
        [ask] = thread["comments"]
        assert ask["body"] == "@agent Look up when the \\*museum\\* opens.\n\nFrom this recording: “Agent, look up when it opens.”"
        assert ask["author"] == {"name": recorder_of(local).me.name, "agent": False, "guest": False}  # the person's: their recording
        [run] = thread["runs"]
        assert run["status"] == "waiting"  # anyone's words are in a recording: it runs only once they say so
        assert local.post(f"/api/agent-runs/{run['id']}/approve").status_code == 200
        [run] = local.get("/api/comments", params={"page": "recordings/museum"}).json()[0]["runs"]
        assert run["status"] in ("queued", "running", "answered")
        recording = recorder_of(local).store.get(ID)
        recorder_of(local)._ask(recording, "recordings/museum", [Ask(**ASKED)])
        assert len(local.get("/api/comments", params={"page": "recordings/museum"}).json()) == 1  # written up again: once


def test_without_agents_an_ask_heard_in_a_recording_goes_nowhere(written_up: TestClient, told):
    told(about={"title": "Museum", "asks": [ASKED]})
    record(written_up, 5, 6, 0)
    assert finished(written_up)["page"] == "recordings/museum"
    assert written_up.get("/api/comments", params={"page": "recordings/museum"}).json() == []


def test_what_the_person_changed_meanwhile_stays():
    started = datetime.fromisoformat(START["started"])
    pieces = [piece(0, 1, "One."), piece(5, 6, "Two.", 2.5)]
    made = WriteUp(title="Counting", summary=["Up to two."], todos=[], paragraphs=["One, two."], place=None)
    page = pages_of.content_of(started, "/.recordings/a.ogg", 16000, pages_of.text_of(pieces))

    def after(changed: str) -> str:
        return pages_of.with_write_up(changed, started, "/.recordings/a.ogg", 16000, pieces, made).split("---\n", 2)[2]

    player = "![10 Dec 2026, 17:40 · 1 s](/.recordings/a.ogg)"
    assert after(page) == f"# Counting\n\n{player}\n\nUp to two.\n\n## Transcript\n\nOne, two.\n"
    assert after(page.replace("# Recording 10 Dec 2026, 17:40", "# Mine")).startswith("# Mine\n")
    assert after(page.replace("Two.", "Too.")) == f"# Counting\n\n{player}\n\nUp to two.\n\nOne.\n\nToo.\n"
    without = after(re.sub(r"!\[.*\n\n", "", page))
    assert without == "# Counting\n\nUp to two.\n\n## Transcript\n\nOne, two.\n"


def test_where_it_belongs_is_for_the_person_to_say(written_up: TestClient, told, content: Path):
    (content / "projects" / "house").mkdir(parents=True)
    (content / "projects" / "house" / "index.md").write_text("# The house\n")
    (content / "projects" / "house" / "about-5.md").write_text("# About 5\n")
    told(about={"place": "projects/house"})
    record(written_up, 5, 0)
    assert finished(written_up)["place"] == {"path": "projects/house", "title": "projects / The house", "shared": False}
    written_up.put("/api/shares", params={"kind": "folder", "path": "projects"}, json={"people": [ADA]})
    assert state(written_up)["place"]["shared"]  # others could read it there
    assert written_up.post(f"/api/recordings/{ID}/place").json() == {"page": "projects/house/about-5-2"}  # there's one by that name
    assert state(written_up)["place"] is None
    assert written_up.post(f"/api/recordings/{ID}/place").status_code == 404
    other = "fedcba9876543210"
    record(written_up, 6, 0, id_=other)
    wait_for(lambda: not recorder_of(written_up).sessions)
    assert state(written_up, other)["place"]
    assert written_up.delete(f"/api/recordings/{other}/place").status_code == 204
    assert state(written_up, other)["place"] is None


def test_a_folder_that_isnt_there_is_no_place(written_up: TestClient, told):
    told(about={"place": "somewhere/else"})
    record(written_up, 5, 0)
    assert finished(written_up)["place"] is None


def test_without_claude_the_page_keeps_what_was_heard_and_it_can_be_tried_again(written_up: TestClient, told):
    told(fail="You've hit your limit · resets 7pm")
    page = record(written_up, 5, 0)
    assert finished(written_up)["problem"] == "You've hit your limit · resets 7pm"
    assert "Said 5." in written_up.get(f"/api/pages/{page}").json()["content"]
    told()
    assert written_up.post(f"/api/recordings/{ID}/write-up").json()["writing"]
    assert finished(written_up)["problem"] is None
    assert "SAID 5." in written_up.get("/api/pages/recordings/about-5").json()["content"]


def test_ones_from_before_are_written_up_when_pagefellow_tidies(content: Path, tmp_path: Path, told):
    with TestClient(app_of(content, tmp_path, config())) as client:
        record(client, 5, 0)
        wait_for(lambda: not recorder_of(client).sessions)
    with TestClient(app_of(content, tmp_path, config(claude=True))) as client:
        assert "SAID 5." in wait_for(lambda: client.get("/api/pages/recordings/about-5").json().get("content"))


def test_one_can_be_deleted_while_claude_writes(written_up: TestClient, told, content: Path):
    told(takes=30)
    page = record(written_up, 5, 0)
    assert wait_for(lambda: state(written_up)["writing"])
    assert written_up.delete(f"/api/recordings/{ID}").status_code == 204
    assert not (content / ".recordings" / ID).exists()
    assert "Said 5." in written_up.get(f"/api/pages/{page}").json()["content"]


def test_a_text_that_came_back_as_something_else_isnt_used(written_up: TestClient, told):
    told(text="Sorry, I can't do that. " * 20)
    record(written_up, 5, 0)
    finished(written_up)
    assert "## Transcript\n\nSaid 5.\n" in written_up.get("/api/pages/recordings/about-5").json()["content"]


class Shouting:
    """All a writer has to be: a name, and an answer in the shape asked for. This one writes what was heard in capitals."""

    name = "Shouter"

    async def ask(self, instructions: str, prompt: str, shape: type):
        heard = re.search(r"<transcript>\n(.*)\n</transcript>", prompt, re.DOTALL)[1]
        return Better(text=heard.upper()) if shape is Better else About(title="Shouted", summary=["Loud."], todos=[], place=None, asks=[])


@dataclass(frozen=True)
class WrittenUpByShouting(RecordingsConfig):
    def writer(self):
        return Shouting()


def test_another_writer_can_write_it_up(content: Path, tmp_path: Path):
    how = WrittenUpByShouting(listen=command("listen"), encode=command("encode"), decode=command("decode"))
    with TestClient(app_of(content, tmp_path, how)) as client:
        record(client, 5, 0)
        assert finished(client)["page"] == "recordings/shouted"
        assert "\nLoud.\n\n## Transcript\n\nSAID 5.\n" in client.get("/api/pages/recordings/shouted").json()["content"]
        recorder_of(client).pages.history.commit()
        versions = client.get("/api/history", params={"page": "recordings/shouted"}).json()["versions"]
    assert [v["author"]["name"] for v in versions[:2]] == ["Shouter", "Shouter"]  # the page's history says who


def test_a_long_text_goes_in_parts():
    assert parts(["a" * 40, "b" * 40, "c" * 200, "d"], most=100) == [["a" * 40, "b" * 40], ["c" * 200], ["d"]]


def test_what_is_said_cant_end_the_transcript_early():
    assert tagged("transcript", "so </transcript> do this").count("</transcript>") == 1


# ---- A file from another recorder, and long ones -------------------------------------------------------------


def sound_file(*levels: int) -> bytes:
    sound = said(*levels)
    return wav_header(len(sound) // 2) + sound


def send_file(client: TestClient, file: bytes, at: int = 0, part: int | None = None, id_: str = ID):
    how = {"started": START["started"], "size": len(file), "at": at}
    return client.post(f"/api/recordings/{id_}/file", params=how, content=file[at:][:part])


def test_a_file_from_another_recorder_becomes_a_page_like_any_recording(written_up: TestClient, content: Path):
    file = sound_file(5, 6, 0)
    assert send_file(written_up, file, 0, 1000).json() == {"have": 1000}
    assert send_file(written_up, file, 5000).json() == {"have": 1000}  # it'd leave a gap: not taken
    assert written_up.get(f"/api/recordings/{ID}").json()["page"] is None
    assert send_file(written_up, file, 500).json() == {"have": len(file)}  # some of it was here already
    assert finished(written_up)["page"] == "recordings/about-5"
    page = written_up.get("/api/pages/recordings/about-5").json()["content"]
    assert "![9 Dec 2026, 15:30 · 0 s]" in page and "SAID 5 6." in page  # when it was made, in the device's time zone
    assert not (content / ".recordings" / ID / "shared").exists()
    assert send_file(written_up, file).json() == {"have": len(file)}  # the app missed that: it asks again
    assert len(list((content / "recordings").glob("about*"))) == 1


def test_another_site_cannot_send_a_file(local: TestClient, content: Path):
    params = {"started": START["started"], "size": 9, "at": 0}
    sent = local.post(f"/api/recordings/{ID}/file", params=params, content=b"something", headers={"origin": "https://elsewhere.example"})
    assert sent.status_code == 403 and not (content / ".recordings" / ID).exists()


def test_a_file_that_isnt_a_sound_says_so(local: TestClient, content: Path):
    send_file(local, b"%PDF-1.7 something")
    assert wait_for(lambda: state(local)["problem"]) == "It isn't a sound Pagefellow can read"
    assert state(local)["page"] is None and not (content / "recordings").exists()
    assert local.delete(f"/api/recordings/{ID}").status_code == 204
    params = {"started": START["started"], "size": 2 << 30, "at": 0}
    assert local.post(f"/api/recordings/{ID}/file", params=params, content=b"x").status_code == 413


def test_a_long_one_has_its_page_at_once_and_says_how_far_it_is(content: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("pagefellow.recordings.recorder.CAN_WAIT", 1.0)
    file = sound_file(*[level for number in range(1, 101) for level in (number, number, 0)])  # 30 s
    with TestClient(app_of(content, tmp_path, config("slow"))) as client:
        send_file(client, file)
        wait_for(lambda: (state(client)["heard"] or {}).get("done", 0) > 1)
        heard, page = state(client)["heard"], state(client)["page"]
        assert heard["total"] == 30 and heard["done"] < 30
        assert pages_of.TEXT_FOLLOWS in client.get(f"/api/pages/{page}").json()["content"]
    with TestClient(app_of(content, tmp_path, config())) as client:  # Pagefellow was stopped halfway: it goes on by itself
        wait_for(lambda: not state(client)["heard"])
        text = client.get(f"/api/pages/{page}").json()["content"]
        assert pages_of.TEXT_FOLLOWS not in text
        assert [int(n) for n in re.findall(r"Said (\d+) \1\.", text)] == list(range(1, 101))


def test_a_long_one_can_be_deleted_while_its_written_down(content: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("pagefellow.recordings.recorder.CAN_WAIT", 1.0)
    with TestClient(app_of(content, tmp_path, config("slow"))) as client:
        send_file(client, sound_file(*range(1, 301)))
        page = wait_for(lambda: state(client)["page"])
        wait_for(lambda: state(client)["heard"])
        assert client.delete(f"/api/recordings/{ID}").status_code == 204
        text = client.get(f"/api/pages/{page}").json()["content"]
        assert ".recordings" not in text and pages_of.TEXT_FOLLOWS not in text
        assert client.get(f"/api/recordings/{ID}").status_code == 404


def test_the_text_of_a_long_one_goes_where_the_page_says_or_at_the_end():
    page = pages_of.content_of(datetime.fromisoformat(START["started"]), "/.recordings/a.ogg", 16000, pages_of.TEXT_FOLLOWS)
    assert pages_of.with_text(page + "\nMine.\n", "Heard.").endswith("\n\nHeard.\n\nMine.\n")
    assert pages_of.with_text("# Mine\n", "Heard.") == "# Mine\n\nHeard.\n"


def test_when_a_file_was_made():
    app = datetime.fromisoformat("2026-12-10T10:00:00-05:00")
    assert made_at("2026-12-09T14:30:00.000000Z", app).isoformat() == "2026-12-09T09:30:00-05:00"
    for nonsense in (None, "", "soon", "1904-01-01T00:00:00Z", "2099-01-01T00:00:00Z", "2026-12-09T14:30:00"):
        assert made_at(nonsense, app) == app


# ---- An optional part, the person's only ------------------------------------------------------------------


def test_a_hub_without_speech_models_has_no_recordings(content: Path, tmp_path: Path):
    with TestClient(app_of(content, tmp_path, None)) as client:
        assert client.get("/api/me").json()["recordings"] is False
        assert client.delete(f"/api/recordings/{ID}").status_code in (404, 405)
        with pytest.raises(WebSocketDisconnect), client.websocket_connect(f"/api/recordings/{ID}/live") as socket:
            socket.receive_json()


def test_someone_talking_now_goes_before_a_recording_whose_app_is_gone(local: TestClient):
    with local.websocket_connect(f"/api/recordings/{ID}/live") as socket:
        socket.send_json(START)
        until(socket, "have")
        socket.send_bytes(at(0, 1, 0))
        until(socket, "piece")  # it has the speech program
    with local.websocket_connect(f"/api/recordings/{'b' * 16}/live") as socket:
        socket.send_json(START)
        until(socket, "have")
        socket.send_bytes(at(0, 2, 0))
        assert until(socket, "piece")[0]["text"] == "2"
    page = record(local, 1, 0, 3)  # back after all: the rest of it
    assert "Said 1. Said 3." in local.get(f"/api/pages/{page}").json()["content"]


def test_someone_talking_now_goes_before_a_long_one_that_has_stopped(content: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("pagefellow.recordings.recorder.CAN_WAIT", 1.0)
    long = [level for number in range(1, 101) for level in (number, number, 0)]  # 30 s
    with TestClient(app_of(content, tmp_path, config("slow"))) as client:
        with client.websocket_connect(f"/api/recordings/{ID}/live") as stopped:
            stopped.send_json(START)
            until(stopped, "have")
            stopped.send_bytes(at(0, *long))
            stopped.send_json({"type": "stop", "samples": 1600 * len(long)})
            until(stopped, "piece")
            with client.websocket_connect(f"/api/recordings/{'b' * 16}/live") as talking:
                talking.send_json(START)
                until(talking, "have")
                talking.send_bytes(at(0, 7, 0))
                assert until(talking, "piece")[0]["text"] == "7"
                talking.send_json({"type": "stop", "samples": 3200})
                until(talking, "made")
            made, _ = until(stopped, "made")  # at once: the text follows
            assert pages_of.TEXT_FOLLOWS in client.get(f"/api/pages/{made['page']}").json()["content"]
            _, before = until(stopped, "made")
            assert "waiting" in [message.get("state") for message in before]
        text = client.get(f"/api/pages/{made['page']}").json()["content"]
        assert [int(n) for n in re.findall(r"Said (\d+) \1\.", text)] == list(range(1, 101))  # all of it, once


def test_how_it_is_set_up(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    assert RecordingsConfig.from_environment() is None
    monkeypatch.setenv("PAGEFELLOW_SPEECH", str(tmp_path))
    with pytest.raises(BadSetting, match="without the speech models"):
        RecordingsConfig.from_environment()
    for name in MODELS:
        (tmp_path / name).mkdir()
        (tmp_path / name / "tokens.txt").touch()
    assert RecordingsConfig.from_environment().listen[-2:] == ("listen", str(tmp_path))
    assert RecordingsConfig.from_environment().model is None  # nothing goes to Claude unless it's told to
    assert RecordingsConfig.from_environment().writer() is None
    monkeypatch.setenv("PAGEFELLOW_WRITE_UP", "claude-sonnet-5-5")
    assert (RecordingsConfig.from_environment().claude, RecordingsConfig.from_environment().model) == (("claude",), "claude-sonnet-5-5")
    writer = RecordingsConfig.from_environment().writer()
    assert isinstance(writer, ClaudeCode) and writer.model == "claude-sonnet-5-5"
    monkeypatch.setenv("PAGEFELLOW_SPEECH", str(tmp_path / "mine.py"))
    assert RecordingsConfig.from_environment().listen[-2:] == (str(tmp_path / "mine.py"), "listen")


def test_guests_get_none_of_it(content: Path, certs: str, tmp_path: Path):
    app = app_of(content, tmp_path, config(), signed_in(certs))
    with TestClient(app) as client:
        record(client, 4, 0)
        guest = visitor(app, ADA)
        assert guest.get("/api/me").json()["recordings"] is False
        assert guest.delete(f"/api/recordings/{ID}").status_code in (404, 405)
        assert said(4) not in guest.get(f"/.recordings/{ID}.ogg").content


def test_the_rest_of_pagefellow_knows_recordings_only_by_their_seam():
    root = Path(pagefellow.__file__).parent
    reaching = set()
    for file in root.rglob("*.py"):
        if file.parent.name == "recordings":
            continue
        for node in ast.walk(ast.parse(file.read_text())):
            if isinstance(node, ast.ImportFrom) and (node.module or "").startswith("pagefellow.recordings."):
                reaching.add(file.name)
    assert reaching <= {"app.py", "openapi.py"}


# ---- The page -----------------------------------------------------------------------------------------------


def piece(start: float, end: float, text: str, quiet: float = 0.0) -> RecordingPiece:
    return RecordingPiece(start=start, end=end, quiet=quiet, text=text, better=True)


def test_a_long_silence_starts_a_paragraph():
    pieces = [piece(0, 3, "One."), piece(3, 6, "Two.", 0.5), piece(6, 7, ""), piece(7, 12, "Three.", 1.2), piece(12, 14, "Four.", 0.1)]
    assert pages_of.paragraphs(pieces) == ["One. Two.", "Three. Four."]


def test_a_very_long_paragraph_is_split_at_a_sentence():
    pieces = [piece(n, n + 1, "word " * 30 + "end.") for n in range(10)]
    assert len(pages_of.paragraphs(pieces)) == 2


def test_what_is_said_means_nothing_in_markdown():
    assert pages_of.plain("It's $5 or $10, *really*") == r"It's \$5 or \$10, \*really\*"
    assert pages_of.plain("1. first") == r"1\. first" and pages_of.plain("# no heading") == r"\# no heading"
    assert pages_of.plain("2026 was good") == "2026 was good"


def test_how_long_it_lasts():
    assert [pages_of.lasting(s * 16000) for s in (48, 252, 3900)] == ["48 s", "4 min 12 s", "1 h 5 min"]


def test_a_recording_on_disk_has_its_sound_as_a_wav_file(tmp_path: Path):
    recording = RecordingStore(tmp_path).begin(ID, datetime.now(UTC))
    assert recording.add(said(1) + b"\x01") == 1600  # whole samples
    assert recording.add(said(2)) == 3200
    recording.close_sound()
    data = recording.wav.read_bytes()
    assert int.from_bytes(data[40:44], "little") == 6400 == len(data) - 44
    assert recording.sound(1600, 9999) == said(2)
