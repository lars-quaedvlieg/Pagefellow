"""A hub's first run on someone else's machine: `pagefellow` itself, where the pages go, their history, a first page."""

from collections.abc import Iterator
from pathlib import Path

import pygit2
import pytest
from fastapi.testclient import TestClient
from pygit2.enums import ConfigLevel

import pagefellow
from pagefellow import content_folder
from pagefellow.app import create_app
from pagefellow.environment import BadSetting
from pagefellow.history import PERSON, History
from pagefellow.recordings.speech import MODELS


@pytest.fixture
def no_git_identity(tmp_path: Path) -> Iterator[None]:
    """A machine where git was never told who its user is (no user.name, no user.email)."""
    levels = (ConfigLevel.SYSTEM, ConfigLevel.XDG, ConfigLevel.GLOBAL)
    before = {level: pygit2.settings.search_path[level] for level in levels}
    (tmp_path / "no-git-config").mkdir()
    for level in levels:
        pygit2.settings.search_path[level] = str(tmp_path / "no-git-config")
    yield
    for level, path in before.items():
        pygit2.settings.search_path[level] = path


def test_the_pages_are_in_content_where_pagefellow_starts_unless_told(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("PAGEFELLOW_CONTENT", raising=False)
    monkeypatch.chdir(tmp_path)
    assert content_folder.locate() == tmp_path / "content"
    monkeypatch.setenv("PAGEFELLOW_CONTENT", str(tmp_path / "pages"))
    assert content_folder.locate() == tmp_path / "pages"
    (tmp_path / "a-file").write_text("")
    monkeypatch.setenv("PAGEFELLOW_CONTENT", str(tmp_path / "a-file"))
    with pytest.raises(BadSetting, match="is a file: set PAGEFELLOW_CONTENT to a folder"):
        content_folder.locate()


def test_a_first_run_makes_the_folder_starts_its_history_and_writes_a_first_page(tmp_path: Path, no_git_identity):
    content = tmp_path / "content"
    said = content_folder.prepare(content)
    assert said == [
        f"Made the folder for the pages: {content}",
        "Started its history (git): every change made through Pagefellow is kept, to look up or undo",
        f"Wrote a page to start from: {content / 'index.md'}",
    ]
    assert content.stat().st_mode & 0o777 == 0o700  # only its owner can read the pages
    with TestClient(create_app(content, tmp_path / "dist")) as client:
        home = client.get("/api/pages/index").json()
        assert home["title"] == "Home" and "Make a page" in home["content"]
        [version] = client.get("/api/history", params={"page": "index"}).json()["versions"]
        assert (version["author"]["name"], version["change"]) == (PERSON, "created")  # git doesn't know who they are
        # The person's changes are committed too, as theirs, though git has no name for them.
        client.put("/api/pages/index", json={"content": "# Home\n\nMine now.\n", "base": home["version"]})
    history = History.of(content)
    assert history and [v.author.name for v in history.versions("index.md")] == [PERSON, PERSON]


def test_the_first_page_is_written_once_and_never_among_pages(tmp_path: Path):
    content = tmp_path / "content"
    content_folder.prepare(content)
    (content / "index.md").unlink()  # the person deleted it: it doesn't come back
    assert content_folder.prepare(content) == [] and not (content / "index.md").exists()

    notes = tmp_path / "notes"  # pages of their own, without a history: left as they are
    notes.mkdir()
    notes.chmod(0o755)
    (notes / "ideas.md").write_text("# Ideas\n")
    assert content_folder.prepare(notes) == [
        f"{notes} has no history (it isn't a git repository): to keep every version of its pages, git init it"
    ]
    assert sorted(p.name for p in notes.iterdir()) == ["ideas.md"]
    assert notes.stat().st_mode & 0o777 == 0o755  # who may read a folder that was there is the person's say

    empty = tmp_path / "empty"  # a history without a commit, and no pages: a first page
    pygit2.init_repository(str(empty))
    assert content_folder.prepare(empty) == [f"Wrote a page to start from: {empty / 'index.md'}"]


def test_the_command_says_its_version_and_where_its_settings_are(capsys: pytest.CaptureFixture):
    with pytest.raises(SystemExit) as stopped:
        pagefellow.command(["--version"])
    assert stopped.value.code == 0 and capsys.readouterr().out.startswith("pagefellow ")
    with pytest.raises(SystemExit):
        pagefellow.command(["--help"])
    assert pagefellow.SETTINGS in " ".join(capsys.readouterr().out.split())


@pytest.mark.parametrize(
    ("settings", "said"),
    [
        ({"PAGEFELLOW_PORT": "eighty"}, "pagefellow: PAGEFELLOW_PORT is 'eighty': it should be a port, a number from 1 to 65535"),
        (
            {"PAGEFELLOW_PUBLIC_PORT": "99999"},
            "pagefellow: PAGEFELLOW_PUBLIC_PORT is '99999': it should be a port, a number from 1 to 65535",
        ),
        (
            {"PAGEFELLOW_CONTENT": "{tmp}/a-file"},
            "pagefellow: The pages' folder {tmp}/a-file is a file: set PAGEFELLOW_CONTENT to a folder",
        ),
        (
            {"PAGEFELLOW_SIGNIN": "cloudflare", "PAGEFELLOW_PUBLIC_PORT": "8802", "PAGEFELLOW_CONTENT": "{tmp}/content"},
            "pagefellow: PAGEFELLOW_SIGNIN needs PAGEFELLOW_OWNER: the email you sign in with (whoever has it gets the whole hub)",
        ),
        (
            {"PAGEFELLOW_AGENTS": "yes"},
            "pagefellow: PAGEFELLOW_AGENTS is 'yes'; it can be 'run' (this hub runs agents), 'note' (another one does) or not set",
        ),
        (
            {"PAGEFELLOW_SPEECH": "{tmp}"},
            f"pagefellow: PAGEFELLOW_SPEECH is '{{tmp}}', without the speech models ({', '.join(MODELS)}): see pagefellow.recordings",
        ),
    ],
    ids=["port", "public-port", "content", "signin", "agents", "speech"],
)
def test_a_setting_it_cant_use_stops_pagefellow_in_one_line(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, settings: dict, said: str):
    (tmp_path / "a-file").write_text("")
    for name in (
        "PAGEFELLOW_PORT",
        "PAGEFELLOW_PUBLIC_PORT",
        "PAGEFELLOW_SIGNIN",
        "PAGEFELLOW_OWNER",
        "PAGEFELLOW_RELOAD",
        "PAGEFELLOW_AGENTS",
        "PAGEFELLOW_SPEECH",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("PAGEFELLOW_CONTENT", str(tmp_path / "content"))
    for name, value in settings.items():
        monkeypatch.setenv(name, value.format(tmp=tmp_path))
    with pytest.raises(SystemExit) as stopped:
        pagefellow.command([])
    message = str(stopped.value.code)
    assert message.startswith(said.format(tmp=tmp_path)) and "\n" not in message
