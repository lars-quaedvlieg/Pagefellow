"""What the offline app needs from Pagefellow: what's there now (to fetch only what changed), comments
written offline posted once however often they're sent, and signing in again."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from pagefellow.app import create_app
from pagefellow.pages import version_of


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    content = tmp_path / "content"
    (content / "notes").mkdir(parents=True)
    (content / "index.md").write_text("# Home\n\n![A plot](/.files/plot-0a1b2c3d.png)\n")
    (content / "notes" / "fourier.md").write_text(
        "---\nicon: /.files/q-11223344.png\n---\n# Fourier\n\n[a PDF](/.files/paper-55667788.pdf)\n"
    )
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<div id=root></div>")
    with TestClient(create_app(content, dist)) as client:
        yield client


def test_the_offline_index_has_every_pages_version_its_comments_and_the_files_pages_show(client: TestClient):
    index = client.get("/api/offline").json()
    assert index["pages"] == {
        "index": version_of("# Home\n\n![A plot](/.files/plot-0a1b2c3d.png)\n"),
        "notes/fourier": version_of("---\nicon: /.files/q-11223344.png\n---\n# Fourier\n\n[a PDF](/.files/paper-55667788.pdf)\n"),
    }
    assert index["comments"] == {}
    assert index["files"] == ["/.files/paper-55667788.pdf", "/.files/plot-0a1b2c3d.png", "/.files/q-11223344.png"]
    client.post("/api/comments?page=notes/fourier", json={"body": "A note"})
    first = client.get("/api/offline").json()["comments"]["notes/fourier"]
    client.post("/api/comments?page=notes/fourier", json={"body": "Another"})
    assert client.get("/api/offline").json()["comments"]["notes/fourier"] != first


def test_a_comment_written_offline_is_posted_once_however_often_it_is_sent(client: TestClient):
    new = {"body": "Written on a plane", "id": "t-offline-1", "comment": "c-offline-1"}
    first = client.post("/api/comments?page=index", json=new).json()
    again = client.post("/api/comments?page=index", json=new).json()
    assert first["id"] == again["id"] == "t-offline-1" and first["comments"][0]["id"] == "c-offline-1"
    reply = {"body": "And a reply", "id": "c-offline-2"}
    client.post("/api/comments/t-offline-1/replies?page=index", json=reply)
    client.post("/api/comments/t-offline-1/replies?page=index", json=reply)
    [thread] = client.get("/api/comments?page=index").json()
    assert [c["id"] for c in thread["comments"]] == ["c-offline-1", "c-offline-2"]
    bad = client.post("/api/comments?page=index", json={"body": "x", "id": "../no"})
    assert bad.status_code == 422


@pytest.mark.parametrize(("given", "back"), [("/notes/fourier", "/notes/fourier"), ("//evil.example", "/"), ("https://evil.example", "/")])
def test_signing_in_again_leads_back_into_pagefellow_only(client: TestClient, given: str, back: str):
    answer = client.get(f"/api/signin?next={given}", follow_redirects=False)
    assert answer.status_code == 303 and answer.headers["location"] == back


def test_a_device_fetches_many_pages_and_comments_at_once(client: TestClient):
    client.post("/api/comments?page=notes/fourier", json={"body": "A note"})
    got = client.post("/api/offline", json={"pages": ["index", "notes/fourier", "gone"], "comments": ["notes/fourier", "gone"]}).json()
    assert [p["path"] for p in got["pages"]] == ["index", "notes/fourier"]
    assert [t["comments"][0]["body"] for t in got["comments"]["notes/fourier"]] == ["A note"]
    assert "gone" not in got["comments"]
    assert client.post("/api/offline", json={"pages": ["x"] * 201}).status_code == 422


def test_a_page_that_isnt_utf8_opens_and_doesnt_stop_a_device_catching_up(client: TestClient, tmp_path: Path):
    """A file copied in from elsewhere, in Latin-1: it failed every request that read it, the offline index too."""
    (tmp_path / "content" / "cafe.md").write_bytes("# Caf\xe9\n".encode("latin-1"))
    assert client.get("/api/pages/cafe").json()["title"] == "Caf\ufffd"
    assert "cafe" in client.get("/api/offline").json()["pages"]
