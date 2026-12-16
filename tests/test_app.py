from pathlib import Path

import pygit2
import pytest
from fastapi.testclient import TestClient

from pagefellow import environment
from pagefellow.app import create_app
from pagefellow.comments import CommentStore
from pagefellow.history import Author
from pagefellow.pages import PageStore, version_of


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    content = tmp_path / "content"
    (content / "notes").mkdir(parents=True)
    (content / "index.md").write_text("# Home\n\nHello $x$")
    (content / "notes" / "math.md").write_text("No heading here")
    (content / ".hidden").mkdir()
    (content / ".hidden" / "secret.md").write_text("# Secret")
    (tmp_path / "outside.md").write_text("# Outside")
    (content / "link.md").symlink_to(tmp_path / "outside.md")
    (content / "loop").symlink_to(content)
    (content / "notes" / "b.md").write_text("# Alpha")
    (content / "notes" / "index.md").write_text("---\nicon: 📓\n---\n# Notes")
    (content / "notes" / "v1.2.md").write_text("# Version 1.2")
    (content / "notes" / "deeper").mkdir()
    (content / "empty").mkdir()
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<div id=root></div>")
    return TestClient(create_app(content, dist))


def test_tree_mirrors_the_content_folder(client: TestClient):
    def folder(name: str, path: str, title: str, folders: list, pages: list, order: list, icon: str | None = None) -> dict:
        shown = {"name": name, "path": path, "title": title, "space": False, "icon": icon}
        return shown | {"folders": folders, "pages": pages, "order": order}

    assert client.get("/api/tree").json() == folder(
        "",
        "",
        "Home",
        [
            folder("empty", "empty", "empty", [], [], []),
            folder(
                "notes",
                "notes",
                "Notes",  # its index page's title
                [folder("deeper", "notes/deeper", "deeper", [], [], [])],
                # the folder's index page first, then by title
                [
                    {"path": "notes/index", "title": "Notes", "locked": False, "icon": "📓"},
                    {"path": "notes/b", "title": "Alpha", "locked": False, "icon": None},
                    {"path": "notes/math", "title": "math", "locked": False, "icon": None},
                    {"path": "notes/v1.2", "title": "Version 1.2", "locked": False, "icon": None},
                ],
                ["deeper/", "b", "math", "v1.2"],  # folders first, then pages; not the index
                "📓",  # its index page's icon
            ),
        ],
        # no hidden folder, no link leaving the folder, no folder link loop
        [{"path": "index", "title": "Home", "locked": False, "icon": None}],
        ["empty/", "notes/"],
    )


def test_folder_settings_order_and_spaces(client: TestClient):
    change = client.patch("/api/folder-settings", params={"folder": "notes"}, json={"order": ["v1.2", "deeper/"], "space": True})
    assert change.status_code == 204
    notes = client.get("/api/tree").json()["folders"][1]
    assert (notes["space"], notes["order"]) == (True, ["v1.2", "deeper/", "b", "math"])
    assert client.patch("/api/folder-settings", params={"folder": ""}, json={"order": ["notes/"]}).status_code == 204
    assert client.get("/api/tree").json()["order"] == ["notes/", "empty/"]
    assert client.patch("/api/folder-settings", params={"folder": "nowhere"}, json={"space": True}).status_code == 404
    assert client.patch("/api/folder-settings", params={"folder": "notes"}, json={"order": ["../x"]}).status_code == 422


def test_starred_and_recent_pages(client: TestClient):
    assert client.get("/api/starred").json() == []
    assert client.put("/api/starred/notes/b").status_code == 204
    assert client.put("/api/starred/notes").status_code == 204  # a folder's page, by its folder
    assert client.put("/api/starred/nothing").status_code == 404
    assert client.get("/api/starred").json() == [
        {"path": "notes/b", "title": "Alpha", "locked": False, "icon": None},
        {"path": "notes/index", "title": "Notes", "locked": False, "icon": "📓"},
    ]
    assert client.delete("/api/starred/notes/b").status_code == 204
    for page in ["index", "notes/b", "index"]:
        assert client.post(f"/api/recent/{page}").status_code == 204
    assert [p["path"] for p in client.get("/api/recent").json()] == ["index", "notes/b"]
    client.patch("/api/pages/notes/b", json={"to": "notes/c"})  # they follow their page
    assert [p["path"] for p in client.get("/api/recent").json()] == ["index", "notes/c"]
    client.delete("/api/pages/notes/index")
    assert client.get("/api/starred").json() == []


def test_page_names_may_contain_dots(client: TestClient):
    assert client.get("/api/pages/notes/v1.2").json()["title"] == "Version 1.2"


def test_gets_a_page(client: TestClient):
    assert client.get("/api/pages/index").json() == {
        "path": "index",
        "title": "Home",
        "locked": False,
        "icon": None,
        "content": "# Home\n\nHello $x$",
        "version": version_of("# Home\n\nHello $x$"),
        "access": None,
    }


@pytest.mark.parametrize(
    "path",
    ["missing", "../outside", "notes/../../outside", "%2e%2e/outside", ".hidden/secret", "link", "notes/"],
)
def test_never_serves_files_outside_or_hidden(client: TestClient, path: str):
    assert client.get(f"/api/pages/{path}").status_code == 404


def test_unknown_api_paths_are_404_not_the_app(client: TestClient):
    assert client.get("/api/nope").status_code == 404


def test_frontend_built_after_start_is_picked_up(tmp_path: Path):
    dist = tmp_path / "dist"
    client = TestClient(create_app(tmp_path, dist))
    assert client.get("/notes/math").status_code == 503
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<div id=root></div>")
    assert client.get("/notes/math").status_code == 200


def test_the_built_app_can_be_anywhere_and_without_one_pagefellow_says_what_to_run(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("PAGEFELLOW_WEB_DIST", str(tmp_path / "built"))
    client = TestClient(create_app(tmp_path / "content"))
    waiting = client.get("/notes/math")
    assert waiting.status_code == 503 and "npm run build" in waiting.text and "PAGEFELLOW_WEB_DIST" in waiting.text
    (tmp_path / "built").mkdir()
    (tmp_path / "built" / "index.html").write_text("<div id=root></div>")
    assert client.get("/notes/math").text == "<div id=root></div>"


def test_the_commit_served_is_the_checkouts_own_never_one_around_it(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    repo = pygit2.init_repository(str(tmp_path))
    tree = repo.TreeBuilder().write()
    repo.create_commit("HEAD", pygit2.Signature("A", "a@example.com"), pygit2.Signature("A", "a@example.com"), "First", tree, [])
    monkeypatch.setattr(environment, "REPO", tmp_path)
    assert environment.serving_commit() == str(repo.head.target)[:7]
    monkeypatch.setattr(environment, "REPO", tmp_path / "lib" / "python3.13")  # installed, inside someone's repository
    assert environment.serving_commit() is None


def test_page_urls_serve_the_frontend(client: TestClient):
    response = client.get("/notes/math")
    assert response.status_code == 200
    assert "root" in response.text


def test_the_kit_lets_no_other_origin_import_from_it(client: TestClient, tmp_path: Path):
    """An explainer is another origin. With this header it could import a module on Pagefellow's machine, where
    an agent checks it, but not behind the sign-in, where the person sees it: there it stayed blank."""
    kit = tmp_path / "dist" / "assets" / "kit"
    kit.mkdir(parents=True)
    (kit / "pagefellow.js").write_text("")
    answer = client.get("/assets/kit/pagefellow.js", headers={"origin": "null"})
    assert answer.status_code == 200 and "access-control-allow-origin" not in answer.headers
    assert client.get("/assets/kit/nope.js").status_code == 404


def test_a_deploy_reaches_the_person_at_once_built_files_are_kept_for_good(client: TestClient, tmp_path: Path):
    """Without a word on keeping them, Cloudflare kept the kit and the service worker for hours after a deploy."""
    dist = tmp_path / "dist"
    (dist / "assets" / "kit").mkdir(parents=True)
    for name in ["assets/index-BEDFxNAB.js", "assets/kit/pagefellow.js", "sw.js", "workbox-a6a431a6.js"]:
        (dist / name).write_text("")
    asks_again = ["/assets/kit/pagefellow.js", "/sw.js", "/", "/notes/math"]
    assert {path: client.get(path).headers["cache-control"] for path in asks_again} == dict.fromkeys(asks_again, "no-cache")
    for built in ["/assets/index-BEDFxNAB.js", "/workbox-a6a431a6.js"]:
        assert client.get(built).headers["cache-control"] == "max-age=31536000, immutable"
    kit = client.get("/assets/kit/pagefellow.js")
    assert client.get("/assets/kit/pagefellow.js", headers={"if-none-match": kit.headers["etag"]}).status_code == 304


def test_cloudflares_addresses_are_not_pages(client: TestClient):
    assert client.get("/cdn-cgi/access/authorized?token=x").status_code == 404


def test_info_says_which_hub_this_is(client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    assert client.get("/api/info").json()["env"] == "prod"  # unless told otherwise
    monkeypatch.setenv("PAGEFELLOW_ENV", "dev")
    assert TestClient(create_app(tmp_path, tmp_path)).get("/api/info").json()["env"] == "dev"


def test_a_folder_path_gives_its_own_page_blank_until_written(client: TestClient):
    page = client.get("/api/pages/notes").json()
    assert (page["path"], page["title"]) == ("notes/index", "Notes")
    blank = client.get("/api/pages/notes/deeper").json()  # a folder without its index.md
    assert (blank["path"], blank["title"], blank["content"]) == ("notes/deeper/index", "deeper", "# deeper\n\n")
    saved = client.put("/api/pages/notes/deeper/index", json={"content": "# Deeper\n\nNow written.\n", "base": blank["version"]})
    assert saved.json()["title"] == "Deeper"
    assert client.get("/api/pages/nothing-here").status_code == 404


def test_saves_a_page_unless_it_changed_since_the_edit_began(client: TestClient):
    page = client.get("/api/pages/index").json()
    saved = client.put("/api/pages/index", json={"content": "# Home\n\nMine", "base": page["version"]})
    assert saved.status_code == 200
    assert saved.json()["content"] == "# Home\n\nMine"
    # An edit that started from the old version would overwrite "Mine": refused, with the page as it is now.
    stale = client.put("/api/pages/index", json={"content": "# Home\n\nTheirs", "base": page["version"]})
    assert stale.status_code == 409
    assert stale.json()["detail"] == saved.json()


def test_creates_moves_and_deletes_pages(client: TestClient):
    created = client.post("/api/pages", json={"path": "new/folder/index", "content": "# Folder"})
    assert (created.status_code, created.json()["title"]) == (201, "Folder")
    assert client.post("/api/pages", json={"path": "new/folder/index", "content": ""}).status_code == 409
    assert client.post("/api/pages", json={"path": "loose", "content": "# Loose"}).status_code == 201
    assert client.patch("/api/pages/loose", json={"to": "new/loose"}).status_code == 204
    assert client.get("/api/pages/new/loose").json()["title"] == "Loose"
    assert client.delete("/api/pages/new/loose").json()["path"] == "new/loose"  # into the trash
    assert client.get("/api/pages/new/loose").status_code == 404
    # A page with pages inside moves with them, whether named by its own page or its folder.
    assert client.post("/api/pages", json={"path": "new/folder/inside", "content": "# Inside"}).status_code == 201
    assert client.patch("/api/pages/new/folder/index", json={"to": "new/renamed"}).status_code == 204
    assert client.get("/api/pages/new/renamed").json()["path"] == "new/renamed/index"
    assert client.get("/api/pages/new/renamed/inside").json()["title"] == "Inside"
    assert client.patch("/api/pages/new/renamed", json={"to": "moved"}).status_code == 204
    assert client.get("/api/pages/moved/inside").json()["title"] == "Inside"


def test_the_address_follows_the_title_when_asked_and_the_old_one_leads_on(client: TestClient):
    client.post("/api/pages", json={"path": "draft", "content": "# Draft"})
    page = client.get("/api/pages/draft").json()
    client.put("/api/pages/draft", json={"content": "# Fourier series", "base": page["version"]})
    assert client.get("/api/pages/draft").json()["path"] == "draft"  # not while it's being typed
    moved = client.post("/api/page-address", params={"page": "draft"}).json()
    assert moved["path"] == "fourier-series"
    assert client.get("/api/pages/draft").json()["path"] == "fourier-series"  # the old address leads on


def test_moves_and_deletes_folders(client: TestClient):
    assert client.patch("/api/folders/notes", json={"to": "archive/notes"}).status_code == 204
    assert client.get("/api/pages/archive/notes").json()["title"] == "Notes"
    into_itself = client.patch("/api/folders/archive", json={"to": "archive/inside"})
    assert (into_itself.status_code, into_itself.json()["detail"]) == (422, "Can't use 'archive/inside': a page can't move inside itself")
    assert client.delete("/api/folders/archive").json()["pages"] == 5  # into the trash: itself (it shows as a page) and the 4 inside
    assert client.get("/api/pages/archive/notes").status_code == 404


@pytest.mark.parametrize("path", ["../outside", "notes/../../x", ".hidden/x", "a//b", "", "out/x"])
def test_never_writes_outside_the_pages(client: TestClient, tmp_path: Path, path: str):
    (tmp_path / "content" / "out").symlink_to(tmp_path)  # a folder link leading out
    response = client.post("/api/pages", json={"path": path, "content": "x"})
    assert response.status_code == 422
    assert not (tmp_path / "x.md").exists()


def test_never_saves_through_a_link(client: TestClient):
    assert client.put("/api/pages/link", json={"content": "x", "base": ""}).status_code == 404


def test_comments_on_a_page(client: TestClient):
    anchor = {"quote": "Hello", "prefix": "# Home\n\n", "suffix": " $x$", "start": 8}
    thread = client.post("/api/comments", params={"page": "index"}, json={"body": "  Hi!  ", "anchor": anchor})
    assert thread.status_code == 201
    data = thread.json()
    assert (data["anchor"], data["comments"][0]["body"], data["comments"][0]["author"]["agent"]) == (anchor, "Hi!", False)
    reply = client.post(f"/api/comments/{data['id']}/replies", params={"page": "index"}, json={"body": "Hello back"})
    assert [c["body"] for c in reply.json()["comments"]] == ["Hi!", "Hello back"]
    assert client.patch(f"/api/comments/{data['id']}", params={"page": "index"}, json={"resolved": True}).json()["resolved"]
    assert [t["id"] for t in client.get("/api/comments", params={"page": "index"}).json()] == [data["id"]]
    assert client.delete(f"/api/comments/{data['id']}", params={"page": "index"}).status_code == 204
    assert client.get("/api/comments", params={"page": "index"}).json() == []


def test_comments_need_a_page_a_thread_and_words(client: TestClient):
    assert client.get("/api/comments", params={"page": "nope"}).status_code == 404
    assert client.post("/api/comments/nope/replies", params={"page": "index"}, json={"body": "x"}).status_code == 404
    assert client.post("/api/comments", params={"page": "index"}, json={"body": "   "}).status_code == 422


@pytest.mark.parametrize("said", [{}, {"content-type": "text/plain"}], ids=["nothing", "text"])
def test_another_site_cannot_comment_as_the_person(client: TestClient, said: dict[str, str]):
    """Its requests carry the sign-in's cookie, and a comment can start an agent. But without Pagefellow's permission (CORS)
    it can't say that what it sends is JSON, and then Pagefellow doesn't read it as JSON."""
    sent = client.post("/api/comments", params={"page": "index"}, content='{"body": "@agent hello"}', headers=said)
    assert sent.status_code == 422
    assert client.get("/api/comments", params={"page": "index"}).json() == []


def test_locking_a_page_for_agents(client: TestClient):
    locked = client.put("/api/page-lock", params={"page": "index"}, json={"locked": True}).json()
    assert locked["locked"] is True and locked["content"].startswith("---\nlocked: true\n---\n# Home")
    assert locked["title"] == "Home"
    assert client.get("/api/tree").json()["pages"][0]["locked"] is True
    assert client.put("/api/page-lock", params={"page": "index"}, json={"locked": False}).json()["content"] == "# Home\n\nHello $x$"


def test_accepting_and_rejecting_suggestions(client: TestClient, tmp_path: Path):
    agent = Author("Claude Code", agent=True)
    pages = PageStore(tmp_path / "content")
    suggestions = CommentStore(pages)  # as the MCP server makes them, on the same files
    accept = suggestions.suggest("index", "Friendlier", agent, "Hello", "Hi there")
    reject = suggestions.suggest("index", "Shorter", agent, "Home", "Start")

    accepted = client.post(f"/api/comments/{accept.id}/accept", params={"page": "index"}).json()
    assert accepted["resolved"] and accepted["suggestion"] == {"original": "Hello", "replacement": "Hi there", "outcome": "accepted"}
    assert client.get("/api/pages/index").json()["content"] == "# Home\n\nHi there $x$"
    assert client.post(f"/api/comments/{reject.id}/reject", params={"page": "index"}).json()["suggestion"]["outcome"] == "rejected"
    assert client.post(f"/api/comments/{accept.id}/accept", params={"page": "index"}).status_code == 409  # decided already
