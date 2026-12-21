import asyncio
import base64
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pygit2
import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp_types import Implementation

from pagefellow.app import create_app
from pagefellow.comments import CommentStore
from pagefellow.files import FileNotFound, FileStore, NotAnImage, file_kind, kind_of, links_in, stem_of
from pagefellow.files import routes as files_routes
from pagefellow.history import Author, History
from pagefellow.mcp_server import build
from pagefellow.pages import PageStore

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==")
SVG = b'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>'
FIGURE = (Path(__file__).parent.parent / "testdata" / "figures" / "bar.plotly.json").read_bytes()  # as plotly.py writes one
PDF = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n"
EXPLAINER = (
    b'<!doctype html>\n<html lang="en"><head><link rel="stylesheet" href="/assets/kit/pagefellow.css"></head><body>Hi</body></html>\n'
)


@pytest.mark.parametrize(
    ("data", "kind"),
    [
        (PNG, "png"),
        (b"\xff\xd8\xff\xe0rest", "jpg"),
        (b"GIF89a....", "gif"),
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "webp"),
        (b"\x00\x00\x00\x1cftypavif", "avif"),
        (SVG, "svg"),
        (b"  <svg></svg>", "svg"),
        (b"# not an image", None),
        (b"<html><svg></svg></html>", "html"),  # a page with a drawing in it is an explainer, not an image
        (EXPLAINER, "html"),
        (b"\xef\xbb\xbf<!-- made by an agent -->\n<!DOCTYPE HTML><svg></svg>", "html"),
        (b"<!-- a drawing -->\n<svg></svg>", "svg"),
        (b"<!-- never closed <svg></svg>", None),
        (b"<body>Hi</body>", None),  # a page has a doctype or an <html>
        (FIGURE, "plotly.json"),
        (b'\n {"data": [], "layout": {"title": {"text": "Empty"}}}', "plotly.json"),
        (b'{"layout": {}}', None),  # a figure has traces
        (b'{"data": [1, 2]}', None),  # and they're objects
        (b'{"data": [], "layout": "wide"}', None),
        (b'{"data": [], "frames": {}}', None),
        (b"[1, 2]", None),
        (b'{"data": [', None),
        (b'{"data": "\xff"}', None),  # not UTF-8
    ],
)
def test_what_a_file_is_comes_from_its_bytes(data: bytes, kind: str | None):
    assert kind_of(data) == kind


@pytest.mark.parametrize(
    ("data", "name", "kind"),
    [
        (PNG, "dot.png", "png"),  # pictures and figures as before
        (PDF, "Annual report.pdf", "pdf"),
        (b"junk first\n" + PDF, "report", "pdf"),  # the bytes say, wherever the header is (readers allow some junk)
        (b"\x00\x00\x00\x18ftypmp42\x00\x00", "clip.bin", "mp4"),
        (b"\x00\x00\x00\x14ftypqt  \x00\x00", "clip.mov", "mov"),
        (b"\x00\x00\x00\x1cftypM4A \x00\x00", "voice memo.m4a", "m4a"),
        (b"\x00\x00\x00\x18ftypheic\x00\x00", "IMG_0001.HEIC", "heic"),  # a photo browsers mostly can't show: to download
        (b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\x82\x84webm", "talk.webm", "webm"),
        (b"\x1a\x45\xdf\xa3\x9f\x42\x82\x88matroska", "film.mkv", "mkv"),
        (b"ID3\x04\x00", "song.mp3", "mp3"),
        (b"\xff\xfb\x90\x64", "song", "mp3"),
        (b"\xff\xf1\x50\x80", "sound.aac", "aac"),  # ADTS AAC (layer bits 00): not an MP3
        (b"RIFF\x00\x00\x00\x00WAVEfmt ", "a.wav", "wav"),
        (b"OggS\x00\x02", "a.ogg", "ogg"),
        (b"fLaC\x00\x00", "a.flac", "flac"),
        (b"a,b\n1,2\n", "Results.CSV", "csv"),  # text keeps its extension, for its highlighting
        (b"print('hi')\n", "main.py", "py"),
        ("Grüße\n".encode(), "notes", "txt"),
        (b"all:\n\tmake\n", "Makefile", "makefile"),  # no extension: the name says the language
        (b'{"rows": [1, 2]}', "data.json", "json"),  # JSON that isn't a figure: text
        (b"<p>a fragment</p>", "page.html", "txt"),  # a page without a doctype isn't an explainer: text, never run
        (b"alert(1)", "evil.svg", "txt"),
        (b"PK\x03\x04\x14\x00", "Budget 2026.xlsx", "xlsx"),  # what the bytes don't say: the name it came with
        (b"PK\x03\x04\x14\x00", "archive", "bin"),
        (b"PK\x03\x04abc", "no-nul.zip", "zip"),  # control characters: not text, NUL or not
        (b"\x1b[32mok\x1b[0m\tdone\r\n\x0c", "run.log", "log"),  # a log's colours, tabs, line and page breaks are text
        (b"\x00\x01\x02", "fake.pdf", "bin"),  # never an extension Pagefellow shows, if the bytes aren't that
        (b"\x00\x01\x02", "fake.png", "bin"),
        (b"\x00\x01\x02", "fake.json", "bin"),
        (b"\x00\x01\x02", "weird.ex$e", "bin"),
        (b"\x00\x01\x02", "long.abcdefghijk", "bin"),
    ],
)
def test_any_file_is_kept_by_what_its_bytes_say_else_by_its_name(data: bytes, name: str, kind: str):
    assert file_kind(data, name) == kind


def test_names_are_letters_digits_and_dashes():
    assert stem_of("Screenshot 2026-10-03 at 14.02.11.png") == "screenshot-2026-10-03-at-14-02-11"
    assert stem_of("???.png") == "image"
    assert stem_of("Firms by sector.plotly.json") == "firms-by-sector"


def test_links_to_figures_and_files_count_like_links_to_images():
    assert links_in('![a](/.files/a-0a1b2c3d.png) ![b](/.files/b-0a1b2c3d.plotly.json "Source") ![c.pdf](/.files/c-0a1b2c3d.pdf)') == {
        "a-0a1b2c3d.png",
        "b-0a1b2c3d.plotly.json",
        "c-0a1b2c3d.pdf",
    }


@pytest.fixture
def store(tmp_path: Path) -> PageStore:
    repo = pygit2.init_repository(str(tmp_path), initial_head="main")
    repo.config["user.name"] = "Ada"
    repo.config["user.email"] = "ada@example.com"
    return PageStore(tmp_path, History(repo, quiet=3600))


def test_an_image_is_kept_once_named_by_its_bytes(store: PageStore):
    files = FileStore(store)
    first = files.add(PNG, "My Chart.png")
    assert first.name.startswith("my-chart-") and first.name.endswith(".png") and first.url == f"/.files/{first.name}"
    assert files.add(PNG, "My Chart.png") == first  # the same bytes: the same file
    assert (store.root / ".files" / first.name).read_bytes() == PNG
    with pytest.raises(NotAnImage):
        files.add(b"#!/bin/sh\nrm -rf /", "evil.png")  # the name says png; the bytes don't


def test_the_same_file_added_at_once_from_many_threads_is_written_once(store: PageStore):
    files = FileStore(store)
    with ThreadPoolExecutor(8) as pool:  # as the API's uploads run
        added = list(pool.map(lambda _: files.add(FIGURE, "firms.plotly.json"), range(16)))
    assert len(set(added)) == 1 and (store.root / ".files" / added[0].name).read_bytes() == FIGURE


def test_added_images_are_in_the_history_by_whoever_added_them(store: PageStore):
    FileStore(store).add(PNG, "chart.png", by=Author("Claude Code", agent=True))
    assert store.history
    store.history.commit()
    head = store.history.repo.head.peel(pygit2.Commit)
    assert head.author.name == "Claude Code" and head.message.startswith("Add .files/chart-")


@pytest.mark.parametrize("name", ["../secret.png", "x.png", "chart-3f9a2c1b.exe", "Chart-3f9a2c1b.png", ".files"])
def test_only_names_pagefellow_gives_out_are_served(store: PageStore, name: str):
    with pytest.raises(FileNotFound):
        FileStore(store).read(name)


# --- over HTTP


@pytest.fixture
def client(tmp_path: Path):
    with TestClient(create_app(tmp_path, tmp_path / "dist", connectors={})) as client:
        yield client


def upload(client: TestClient, data: bytes, name: str):
    return client.post("/api/files", params={"name": name}, content=data, headers={"content-type": "application/octet-stream"})


def test_uploads_and_serves_an_image(client: TestClient):
    response = upload(client, PNG, "dot.png")
    assert response.status_code == 201
    url = response.json()["url"]
    served = client.get(url)
    assert served.status_code == 200 and served.content == PNG
    assert served.headers["content-type"] == "image/png"
    assert "immutable" in served.headers["cache-control"] and served.headers["x-content-type-options"] == "nosniff"


def test_uploads_and_serves_a_plotly_figure(client: TestClient):
    response = upload(client, FIGURE, "firms.plotly.json")
    assert response.status_code == 201
    url = response.json()["url"]
    assert url.startswith("/.files/firms-") and url.endswith(".plotly.json")
    served = client.get(url)
    assert served.status_code == 200 and served.content == FIGURE
    assert served.headers["content-type"] == "application/vnd.plotly.v1+json"
    assert served.headers["x-content-type-options"] == "nosniff"
    assert upload(client, b'{"rows": [1, 2]}', "data.json").status_code == 415  # JSON, not a figure


def test_an_svg_cant_run_scripts_when_opened_by_itself(client: TestClient):
    served = client.get(upload(client, SVG, "drawing.svg").json()["url"])
    assert served.headers["content-type"] == "image/svg+xml" and "sandbox" in served.headers["content-security-policy"]


def test_an_explainer_runs_sandboxed_with_only_the_hubs_kit_and_files(client: TestClient):
    url = upload(client, EXPLAINER, "Fourier series.html").json()["url"]
    assert url.startswith("/.files/fourier-series-") and url.endswith(".html")
    served = client.get(url)
    assert served.content == EXPLAINER and served.headers["content-type"] == "text/html; charset=utf-8"
    policy = served.headers["content-security-policy"]
    assert policy.startswith("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;")  # an origin of its own
    assert "allow-same-origin" not in policy and "unsafe-eval" not in policy
    assert "default-src 'none'" in policy  # no fetching
    assert "script-src 'unsafe-inline' testserver/assets/kit/;" in policy  # the kit; scripts in the file
    assert "img-src data: blob: testserver/assets/kit/ testserver/.files/;" in policy
    assert "frame-ancestors 'self'" in policy and "form-action 'none'" in policy
    tricked = client.get(url, headers={"host": "evil.example; script-src *"}).headers["content-security-policy"]
    assert "evil" not in tricked and "script-src 'unsafe-inline' ;" in tricked  # a host that isn't one: no kit, not more


def upload_file(client: TestClient, data: bytes, name: str):
    params = {"name": name, "any_file": "true"}
    return client.post("/api/files", params=params, content=data, headers={"content-type": "application/octet-stream"})


def test_any_file_is_uploaded_with_file_and_served_as_what_it_is(client: TestClient):
    url = upload_file(client, PDF, "Annual report 2025.pdf").json()["url"]
    assert url.startswith("/.files/annual-report-2025-") and url.endswith(".pdf")
    served = client.get(url)
    assert served.content == PDF and served.headers["content-type"] == "application/pdf"
    assert "content-disposition" not in served.headers  # opened, the browser shows it
    assert client.get(url, headers={"range": "bytes=0-7"}).content == b"%PDF-1.7"  # a video seeks, a reader fetches parts

    text = client.get(upload_file(client, b"<script>alert(1)</script>", "notes.md").json()["url"])
    assert text.headers["content-type"] == "text/plain; charset=utf-8"  # text is text: a script in it never runs
    assert text.headers["content-security-policy"] == "default-src 'none'; sandbox"

    url = upload_file(client, b"PK\x03\x04\x14\x00", "Budget 2026.xlsx").json()["url"]
    other = client.get(url)
    assert other.headers["content-type"] == "application/octet-stream" and "sandbox" in other.headers["content-security-policy"]
    assert other.headers["content-disposition"] == f'attachment; filename="{url.removeprefix("/.files/")}"'  # only to download

    head = client.head(url)  # a file's size and type, without it
    assert head.status_code == 200 and head.headers["content-length"] == "6" and not head.content
    assert upload_file(client, PNG, "dot.png").json()["url"].endswith(".png")  # a picture is still a picture
    assert upload_file(client, b"", "???").json()["url"].startswith("/.files/file-")


def test_uploads_that_arent_images_or_are_too_big_are_refused(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    assert upload(client, b"hello", "notes.txt").status_code == 415
    monkeypatch.setattr(files_routes, "MAX_BYTES", 10)
    assert upload(client, PNG, "dot.png").status_code == 413
    assert client.get("/.files/nothing-00000000.png").status_code == 404


# --- for agents


def test_agents_add_images_from_files_they_made(store: PageStore, tmp_path: Path):
    made = tmp_path / "loss curve.png"
    made.write_bytes(PNG)
    (tmp_path / "notes.txt").write_text("hi")

    async def call(**arguments):
        server = build(store, CommentStore(store), FileStore(store), {})
        async with Client(server, client_info=Implementation(name="claude-code", version="1")) as client:
            return await client.call_tool("add_image", arguments)

    added = asyncio.run(call(file=str(made))).structured_content
    assert added["markdown"] == f"![loss curve]({added['url']})"
    assert (store.root / added["url"].lstrip("/")).read_bytes() == PNG
    assert asyncio.run(call(file=str(made), alt="Loss [log]")).structured_content["markdown"].startswith("![Loss [log\\]](")
    assert "isn't an image" in asyncio.run(call(file=str(tmp_path / "notes.txt"))).content[0].text
    assert "isn't in the home or temp folder" in asyncio.run(call(file="/etc/hostname")).content[0].text

    figure = tmp_path / "firms.plotly.json"
    figure.write_bytes(FIGURE)
    added = asyncio.run(call(file=str(figure), caption='Source: Eurostat "SBS",\n2023')).structured_content
    assert added["url"].endswith(".plotly.json")
    assert added["markdown"] == f'![firms]({added["url"]} "Source: Eurostat \\"SBS\\", 2023")'

    explainer = tmp_path / "fourier.html"
    explainer.write_bytes(EXPLAINER)
    added = asyncio.run(call(file=str(explainer), alt="Fourier series, interactive")).structured_content
    assert added["url"].endswith(".html") and added["markdown"] == f"![Fourier series, interactive]({added['url']})"


def test_agents_add_any_file(store: PageStore, tmp_path: Path):
    paper = tmp_path / "Sokota et al 2026.pdf"
    paper.write_bytes(PDF)

    async def call(**arguments):
        server = build(store, CommentStore(store), FileStore(store), {})
        async with Client(server, client_info=Implementation(name="claude-code", version="1")) as client:
            return await client.call_tool("add_file", arguments)

    added = asyncio.run(call(file=str(paper))).structured_content
    assert added["url"].endswith(".pdf") and added["markdown"] == f"![Sokota et al 2026.pdf]({added['url']})"
    added = asyncio.run(call(file=str(paper), name="The paper [Nature]", caption="Nature, 2026")).structured_content
    assert added["markdown"] == f'![The paper [Nature\\]]({added["url"]} "Nature, 2026")'
    assert "isn't in the home or temp folder" in asyncio.run(call(file="/etc/hostname")).content[0].text


# --- images follow the pages


@pytest.fixture
def linked(store: PageStore):
    """An image on a page, all of it in the history."""
    files = FileStore(store)
    store.observers.append(files)
    image = files.add(PNG, "chart.png")
    store.create("a", f"# A\n\n![chart]({image.url})\n")
    assert store.history
    store.history.commit()
    return files, image


def without_image(page: str) -> str:
    return page.split("![", maxsplit=1)[0]


def test_taking_away_the_last_link_deletes_the_image_kept_in_the_history(store: PageStore, linked):
    files, image = linked
    store.update("a", lambda page: without_image(page.content))
    assert not (store.root / ".files" / image.name).exists()
    assert store.history and store.history.latest(f".files/{image.name}") == PNG
    assert files.read(image.name)[1] == PNG  # still served, from the history


def test_a_figure_follows_the_pages_like_an_image(store: PageStore):
    files = FileStore(store)
    store.observers.append(files)
    figure = files.add(FIGURE, "firms.plotly.json")
    store.create("f", f'# F\n\n![Firms]({figure.url} "Source: Eurostat")\n')
    assert store.history
    store.history.commit()
    store.update("f", lambda page: without_image(page.content))
    assert not (store.root / ".files" / figure.name).exists()
    assert files.read(figure.name) == (figure, FIGURE)  # from the history: an undo brings it back


def test_a_file_follows_the_pages_like_an_image(store: PageStore):
    files = FileStore(store)
    store.observers.append(files)
    pdf = files.add(PDF, "report.pdf", any_file=True)
    store.create("r", f"# R\n\n![report.pdf]({pdf.url})\n")
    assert store.history
    store.history.commit()
    store.update("r", lambda page: without_image(page.content))
    assert not (store.root / ".files" / pdf.name).exists()
    assert files.read(pdf.name) == (pdf, PDF)  # from the history: an undo brings it back


def test_an_image_another_page_links_to_stays(store: PageStore, linked):
    _, image = linked
    store.create("b", f"# B\n\nThe same: ![]({image.url})\n")
    store.update("a", lambda page: without_image(page.content))
    assert (store.root / ".files" / image.name).exists()


def test_undoing_brings_the_image_back(store: PageStore, linked):
    _, image = linked
    with_image = store.get("a").content
    store.update("a", lambda page: without_image(page.content))
    store.update("a", lambda _: with_image)  # Ctrl+Z, or an older version restored
    assert (store.root / ".files" / image.name).read_bytes() == PNG


def test_an_image_added_just_now_is_committed_before_it_goes(store: PageStore):
    files = FileStore(store)
    store.observers.append(files)
    image = files.add(PNG, "chart.png")  # not committed yet
    store.create("a", f"# A\n\n![chart]({image.url})\n")
    store.update("a", lambda page: without_image(page.content))
    assert not (store.root / ".files" / image.name).exists()
    assert store.history and store.history.latest(f".files/{image.name}") == PNG


def test_without_a_history_nothing_is_deleted(tmp_path: Path):
    store = PageStore(tmp_path)  # no git: a deletion couldn't be undone
    files = FileStore(store)
    store.observers.append(files)
    image = files.add(PNG, "chart.png")
    store.create("a", f"# A\n\n![chart]({image.url})\n")
    store.update("a", lambda page: without_image(page.content))
    assert (tmp_path / ".files" / image.name).exists()


def test_deleting_a_page_takes_its_images_but_not_ones_just_added(store: PageStore, linked):
    files, image = linked
    os.utime(store.root / ".files" / image.name, (0, 0))  # added long ago
    fresh = files.add(b"GIF89a fresh", "fresh.gif")  # uploaded just now, not yet in a page
    store.delete("a")
    assert not (store.root / ".files" / image.name).exists()
    assert (store.root / ".files" / fresh.name).exists()


# --- and comments: what's attached to one, or shown in an agent's answer


@pytest.fixture
def attached(store: PageStore):
    """A picture in a comment on page `a`, on no page, added long ago."""
    comments = CommentStore(store)
    files = FileStore(store, comments)
    store.observers += [comments, files]  # as the app has them
    image = files.add(PNG, "screenshot.png")
    os.utime(store.root / ".files" / image.name, (0, 0))
    store.create("a", "# A\n")
    thread = comments.start("a", f"@agent like this one\n\n![screenshot]({image.url})", Author("Ada", agent=False), None)
    store.create("b", "# B\n")
    assert store.history
    store.history.commit()
    return comments, image, thread


def test_a_file_in_a_comment_stays_when_pages_go_or_stop_linking_to_it(store: PageStore, attached):
    _, image, _ = attached
    store.delete("b")  # a sweep of what nothing links to
    assert (store.root / ".files" / image.name).exists()
    store.create("c", f"# C\n\n![the same]({image.url})\n")
    store.update("c", lambda page: without_image(page.content))
    assert (store.root / ".files" / image.name).exists()


def test_a_file_in_a_deleted_comment_goes_with_the_next_sweep(store: PageStore, attached):
    comments, image, thread = attached
    comments.delete("a", thread.id)
    store.delete("b")
    assert not (store.root / ".files" / image.name).exists()


def test_a_page_takes_its_comments_files_into_the_trash_and_brings_them_back(store: PageStore, attached):
    _, image, _ = attached
    item = store.delete("a")
    assert not (store.root / ".files" / image.name).exists()
    store.restore(item.id)
    assert (store.root / ".files" / image.name).read_bytes() == PNG
