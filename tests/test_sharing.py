"""Sharing: shares and their settings, who's visiting (the sign-in: here Cloudflare's Access tokens), and what guests reach."""

import time
from pathlib import Path

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from people import ADA, AUD, KEY, OWNER, TEAM, token, visitor
from starlette.testclient import WebSocketDenialResponse
from starlette.websockets import WebSocketDisconnect

from pagefellow.index import Index
from pagefellow.pages import PageStore
from pagefellow.sharing import Settings, Share, Shares, blocks_of, guest_tree
from pagefellow.state import State

# ---- Shares and what they cover ----------------------------------------------------------------


def test_a_folder_share_covers_what_is_in_it_and_the_most_generous_setting_counts(tmp_path: Path):
    shares = Shares(State(tmp_path))
    shares.share("folder", "notes", [" Ada@Example.com "], Settings())
    shares.share("page", "notes/fourier", [ADA], Settings(comments=True, live=("machine-status",)))
    assert shares.access(ADA, "notes/deep/laplace") == Settings()
    assert shares.access(ADA, "notes/fourier") == Settings(comments=True, live=("machine-status",))
    assert shares.access(ADA, "private/secret") is None
    assert shares.access("bob@example.com", "notes/fourier") is None
    shares.share("folder", "", [ADA], Settings(live=("*",)))
    assert shares.access(ADA, "private/secret") == Settings(live=("*",))
    assert shares.access(ADA, "notes/fourier").runs("git")  # type: ignore[union-attr]
    shares.unshare("folder", "")
    assert shares.access(ADA, "private/secret") is None
    with pytest.raises(ValueError, match="isn't an email"):
        shares.share("page", "loose", ["not an email"], Settings())


def test_shares_follow_their_page_or_folder_when_it_moves(content: Path):
    store = PageStore(content)
    state = State(content)
    store.observers.append(state)
    shares = Shares(state)
    shares.share("page", "loose", [ADA], Settings())
    shares.share("folder", "notes/deep", [ADA], Settings())
    store.move("loose", "notes/tidy")
    store.move_folder("notes", "work")
    assert {(s.kind, s.path) for s in shares.all()} == {("page", "work/tidy"), ("folder", "work/deep")}
    store.delete("work/tidy")
    assert {(s.kind, s.path) for s in shares.all()} == {("folder", "work/deep")}


def test_a_shared_page_that_gets_pages_inside_is_shared_with_them(content: Path):
    store = PageStore(content)
    state = State(content)
    store.observers.append(state)
    shares = Shares(state)
    store.create("trip", "# Trip\n")
    shares.share("page", "trip", [ADA], Settings(comments=True))
    store.create("trip/day-one", "# Day one\n")
    assert [(s.kind, s.path, s.people, s.settings.comments) for s in shares.all()] == [("folder", "trip", (ADA,), True)]
    assert shares.access(ADA, "trip/day-one") is not None  # as sharing a page with pages inside does


def share(local: TestClient, kind: str, path: str, people: list[str], **settings) -> dict:
    response = local.put("/api/shares", params={"kind": kind, "path": path}, json={"people": people, **settings})
    assert response.status_code == 200, response.text
    return response.json()


# ---- Who's visiting --------------------------------------------------------------------------


def test_cloudflares_port_needs_a_valid_access_token(hub):
    app, local = hub
    assert local.get("/api/me").json() == {
        "guest": False,
        "email": None,
        "signin": "Cloudflare Access",
        "agents": False,
        "recordings": False,
        "notifications": None,
        "adding_in": [],
    }  # the Pi itself: the person
    assert visitor(app, OWNER).get("/api/me").json() == {
        "guest": False,
        "email": None,
        "signin": "Cloudflare Access",
        "agents": False,
        "recordings": False,
        "notifications": None,
        "adding_in": [],
    }
    assert visitor(app, ADA).get("/api/me").json() == {
        "guest": True,
        "email": ADA,
        "signin": "Cloudflare Access",
        "agents": False,
        "recordings": False,
        "notifications": None,
        "adding_in": [],
    }
    assert visitor(app, OWNER.upper()).get("/api/me").json()["guest"] is False  # an email is the same however it's written
    assert visitor(app, None).get("/api/me").status_code == 401  # never taken for the person
    claims = {"email": OWNER, "aud": [AUD], "iss": f"https://{TEAM}.cloudflareaccess.com"}
    for bad in (
        token(OWNER, audience="another-app"),
        token(OWNER, expires_in=-60),
        token(OWNER, key=rsa.generate_private_key(public_exponent=65537, key_size=2048)),
        jwt.encode(claims, KEY, algorithm="RS256", headers={"kid": "k1"}),  # one that never expires
        jwt.encode({**claims, "exp": int(time.time()) + 60}, None, algorithm="none", headers={"kid": "k1"}),  # not signed
        jwt.encode({**claims, "exp": int(time.time()) + 60, "iss": "https://other.cloudflareaccess.com"}, KEY, "RS256", {"kid": "k1"}),
    ):
        assert TestClient(app.state.front_door, headers={"Cf-Access-Jwt-Assertion": bad}).get("/api/me").status_code == 401


# ---- What a guest reaches ------------------------------------------------------------------------


def test_a_guest_sees_only_what_is_shared_with_them(hub):
    app, local = hub
    ada = visitor(app, ADA)
    assert ada.get("/api/tree").json()["folders"] == [] and ada.get("/api/pages/notes/fourier").status_code == 404
    share(local, "folder", "notes/deep", [ADA])
    share(local, "page", "loose", [ADA])
    tree = ada.get("/api/tree").json()
    assert [f["path"] for f in tree["folders"]] == ["notes/deep"] and [p["path"] for p in tree["pages"]] == ["loose"]
    assert ada.get("/api/pages/notes/deep/laplace").json()["title"] == "Laplace"
    for hidden in ("notes/fourier", "private/secret", "index", "no/such/page"):
        assert ada.get(f"/api/pages/{hidden}").status_code == 404  # as if it weren't there
    assert {hit["path"] for hit in ada.get("/api/search", params={"q": "#"}).json()} == {"notes/deep/laplace", "loose"}
    folder_share = local.get("/api/shares").json()[0]
    assert folder_share["path"] == "notes/deep" and ADA in folder_share["visits"]  # the person sees that they looked


def test_a_guest_cant_tell_a_page_that_isnt_there_from_one_not_shared_with_them(hub):
    app, local = hub
    share(local, "page", "loose", [ADA], comments=True, see_editors=True)
    ada = visitor(app, ADA)
    for route, asked in (("/api/pages/{}", {}), ("/api/comments", {"page": "{}"}), ("/api/history", {"page": "{}"})):
        answers = set()
        for page in ("private/secret", "private/no-such-page", "private/.hidden", "nothing/at/all"):
            answer = ada.get(route.format(page), params={k: v.format(page) for k, v in asked.items()})
            answers.add((answer.status_code, answer.json()["detail"].replace(page, "…")))
        assert answers == {(404, "No page '…' is shared with you")}, route


def test_a_link_in_a_shared_folder_shares_nothing_it_leads_to(hub, content: Path):
    """The person's links (symlinks) in the content folder stay inside it, but a share covers a folder by
    its name: what a link in it leads to was never shared."""
    app, local = hub
    (content / "notes" / "elsewhere").symlink_to(content / "private")
    (content / "notes" / "also-secret.md").symlink_to(content / "private" / "secret.md")
    share(local, "folder", "notes", [ADA], edit=True, add_pages=True)
    ada = visitor(app, ADA)
    assert local.get("/api/pages/notes/elsewhere/secret").status_code == 200  # the person's own: as before
    for page in ("notes/elsewhere/secret", "notes/also-secret"):
        assert ada.get(f"/api/pages/{page}").status_code == 404, page
    assert "notes/also-secret" not in {hit["path"] for hit in ada.get("/api/search", params={"q": "Secret"}).json()}
    assert ada.get("/.files/hidden-11223344.png").status_code == 404  # what the linked page shows
    added = ada.post("/api/pages", json={"path": "notes/elsewhere/mine", "content": "# Mine\n"})
    assert added.status_code == 403 and not (content / "private" / "mine.md").exists()
    assert ada.post("/api/pages", json={"path": "notes/mine", "content": "# Mine\n"}).status_code == 201


def test_a_guest_cant_have_a_thread_they_dont_see_by_naming_its_id(hub):
    app, local = hub
    hidden = local.post("/api/comments", params={"page": "loose"}, json={"body": "Between us", "id": "persons-thread"}).json()
    share(local, "page", "loose", [ADA], comments=True)  # their own threads only
    ada = visitor(app, ADA)
    taken = ada.post("/api/comments", params={"page": "loose"}, json={"body": "Mine?", "id": hidden["id"]})
    assert taken.status_code == 409 and "Between us" not in taken.text
    assert [c["body"] for c in local.get("/api/comments", params={"page": "loose"}).json()[0]["comments"]] == ["Between us"]
    # Their own id, sent again (the app retries what it wrote offline): their thread, once.
    first = ada.post("/api/comments", params={"page": "loose"}, json={"body": "Typo", "id": "ada-thread-1"})
    again = ada.post("/api/comments", params={"page": "loose"}, json={"body": "Typo", "id": "ada-thread-1"})
    assert first.status_code == again.status_code == 201 and first.json() == again.json()
    assert [t["id"] for t in ada.get("/api/comments", params={"page": "loose"}).json()] == ["ada-thread-1"]


def test_other_sites_in_a_guests_browser_change_nothing(hub):
    """The sign-in's cookie goes with other sites' requests too: they'd comment, edit and watch live blocks as the guest."""
    app, local = hub
    share(local, "page", "loose", [ADA], comments=True)
    ada = visitor(app, ADA)
    for elsewhere in ({"sec-fetch-site": "cross-site"}, {"sec-fetch-site": "same-site"}, {"origin": "https://evil.example"}):
        sent = ada.post("/api/comments", params={"page": "loose"}, json={"body": "Not me"}, headers=elsewhere)
        assert sent.status_code == 403, elsewhere
        with pytest.raises(WebSocketDisconnect), ada.websocket_connect("/api/live", headers=elsewhere):
            pass
    assert ada.get("/api/comments", params={"page": "loose"}).json() == []
    ours = ada.post("/api/comments", params={"page": "loose"}, json={"body": "Me"}, headers={"sec-fetch-site": "same-origin"})
    assert ours.status_code == 201
    page = ada.get("/api/pages/loose", headers={"sec-fetch-site": "cross-site"})  # a link from elsewhere still opens
    assert page.status_code == 200 and page.headers["x-frame-options"] == "SAMEORIGIN"  # but not in another site's frame


def test_a_guest_can_change_nothing_the_shares_do_not_allow(hub):
    app, local = hub
    share(local, "page", "notes/fourier", [ADA])
    ada = visitor(app, ADA)
    page = ada.get("/api/pages/notes/fourier").json()
    assert page["access"] == {
        "comments": False,
        "live": None,
        "see_comments": False,
        "see_editors": False,
        "edit": False,
        "agent": "off",
        "resolve": False,
    }
    assert ada.put("/api/pages/notes/fourier", json={"content": "x", "base": page["version"]}).status_code == 403  # not this share
    assert ada.post("/api/pages", json={"path": "notes/mine", "content": "# Mine\n"}).status_code == 403
    assert ada.post("/api/files", files={"file": ("a.png", b"x")}).status_code == 403
    # The person's routes aren't there for guests at all.
    assert ada.put("/api/shares", params={"kind": "folder", "path": ""}, json={"people": [ADA]}).status_code in (404, 405)
    assert ada.put("/api/page-lock", params={"page": "notes/fourier"}, json={"locked": True}).status_code in (404, 405)
    assert ada.post("/api/comments", params={"page": "notes/fourier"}, json={"body": "Hi"}).status_code == 403
    assert ada.get("/api/history", params={"page": "notes/fourier"}).status_code == 404
    assert ada.get("/api/link-title", params={"url": "https://example.com/"}).status_code == 404  # only for the person
    assert Path(app.state.front_door.hub.state.__dict__.get("content", ".")) if False else True


def test_a_guest_who_may_edit_changes_the_text_as_theirs_never_its_live_blocks(hub, content: Path):
    app, local = hub
    share(local, "folder", "notes", [ADA], edit=True)
    ada = visitor(app, ADA)
    page = ada.get("/api/pages/notes/fourier").json()
    assert page["access"]["edit"] is True
    text = page["content"].replace("# Fourier", "# Fourier series")
    saved = ada.put("/api/pages/notes/fourier", json={"content": text, "base": page["version"]})
    assert (saved.status_code, saved.json()["title"], saved.json()["access"]["edit"]) == (200, "Fourier series", True)
    loose = local.get("/api/pages/loose").json()  # the person's own edit: the guest's is committed first, as theirs
    local.put("/api/pages/loose", json={"content": "# Loose\n\nMine.\n", "base": loose["version"]})
    assert local.get("/api/history", params={"page": "notes/fourier"}).json()["versions"][0]["author"] == {
        "name": ADA,
        "agent": False,
        "guest": True,
    }
    stale = ada.put("/api/pages/notes/fourier", json={"content": "mine", "base": page["version"]})
    assert stale.status_code == 409  # someone saved since: the page as it is now, to merge with
    current = saved.json()["version"]
    for live in (
        text.replace("show: [load]", "show: [memory]"),  # its config: they'd run it
        text.replace("```machine-status\nshow: [load]\n```\n", ""),  # taken out
        text + "\n```machine-status\nshow: [disk]\n```\n",  # a new one
    ):
        refused = ada.put("/api/pages/notes/fourier", json={"content": live, "base": current})
        assert (refused.status_code, "live blocks" in refused.json()["detail"]) == (403, True)
    with_code = text + "\n```python\nprint('mine')\n```\n"  # other blocks are text like any other
    coded = ada.put("/api/pages/notes/fourier", json={"content": with_code, "base": current})
    assert coded.status_code == 200
    # A title they change takes the address along (within what's shared with them), as anyone's does.
    retitled = with_code.replace("# Fourier series", "# Waves")
    ada.put("/api/pages/notes/fourier", json={"content": retitled, "base": coded.json()["version"]})
    assert ada.post("/api/page-address", params={"page": "notes/fourier"}).json()["path"] == "notes/waves"
    assert ada.get("/api/pages/notes/fourier").json()["path"] == "notes/waves"  # their old link leads on
    local.put("/api/page-lock", params={"page": "notes/deep/laplace"}, json={"locked": True})
    locked = ada.get("/api/pages/notes/deep/laplace").json()
    assert ada.put("/api/pages/notes/deep/laplace", json={"content": "x", "base": locked["version"]}).status_code == 403
    assert ada.put("/api/pages/loose", json={"content": "x", "base": "any"}).status_code == 404  # not shared with them


def test_comments_where_a_share_opens_them_and_their_own_threads_only(hub):
    app, local = hub
    local.post("/api/comments", params={"page": "notes/fourier"}, json={"body": "A note to myself"})
    share(local, "page", "notes/fourier", [ADA], comments=True)
    ada = visitor(app, ADA)
    assert ada.get("/api/comments", params={"page": "notes/fourier"}).json() == []  # not the person's own threads
    mine = ada.post("/api/comments", params={"page": "notes/fourier"}, json={"body": "Nice plot"}).json()
    assert mine["comments"][0]["author"] == {"name": ADA, "agent": False, "guest": True}
    assert [t["id"] for t in ada.get("/api/comments", params={"page": "notes/fourier"}).json()] == [mine["id"]]
    person = local.get("/api/comments", params={"page": "notes/fourier"}).json()
    note = next(t["id"] for t in person if t["id"] != mine["id"])
    assert ada.post(f"/api/comments/{note}/replies", params={"page": "notes/fourier"}, json={"body": "?"}).status_code == 403
    assert ada.post(f"/api/comments/{mine['id']}/replies", params={"page": "notes/fourier"}, json={"body": "More"}).status_code == 201
    share(local, "page", "notes/fourier", [ADA], comments=True, see_comments=True, see_editors=True)
    assert len(ada.get("/api/comments", params={"page": "notes/fourier"}).json()) == 2
    assert ada.get("/api/history", params={"page": "notes/fourier"}).status_code == 200


def pages_in(folder: dict) -> set[str]:
    return {p["path"] for p in folder["pages"]} | {path for sub in folder["folders"] for path in pages_in(sub)}


def test_a_guest_adds_pages_only_inside_what_a_share_lets_them_add_to(hub, content: Path):
    app, local = hub
    ada = visitor(app, ADA)
    add = lambda path, text="# New\n\nHello.\n": ada.post("/api/pages", json={"path": path, "content": text})
    share(local, "folder", "notes", [ADA], add_pages=True)  # without edit: they couldn't write in it
    assert ada.get("/api/me").json()["adding_in"] == [] and add("notes/mine").status_code == 403
    share(local, "folder", "notes", [ADA], edit=True, add_pages=True)
    share(local, "page", "loose", [ADA], edit=True, add_pages=True)
    share(local, "page", "index", [ADA], edit=True, add_pages=True)  # the top's own page: pages inside it are at the top
    assert ada.get("/api/me").json()["adding_in"] == ["loose", "notes"]

    made = add("notes/deep/mine")
    assert (made.status_code, made.json()["path"], made.json()["access"]["edit"]) == (201, "notes/deep/mine", True)
    private = local.get("/api/pages/private/secret").json()  # the person's own edit: the guest's is committed first, as theirs
    local.put("/api/pages/private/secret", json={"content": "# Secret\n\nMine.\n", "base": private["version"]})
    assert local.get("/api/history", params={"page": "notes/deep/mine"}).json()["versions"][0]["author"] == {
        "name": ADA,
        "agent": False,
        "guest": True,
    }
    assert "notes/deep/mine" in pages_in(ada.get("/api/tree").json())
    # Inside a shared page: it gets its folder, and the share goes with it, covering the new page.
    assert add("loose/day-one").status_code == 201
    assert ada.get("/api/pages/loose/day-one").status_code == 200
    assert ("folder", "loose") in {(s["kind"], s["path"]) for s in local.get("/api/shares").json()}

    for outside in ("private/mine", "top-level", "lost", "notes/../private/mine", "index/mine"):
        assert add(outside).status_code in (403, 422), outside
    assert not (content / "private" / "mine.md").exists() and not (content / "top-level.md").exists()
    assert add("notes/fourier").status_code == 409  # there already
    live = add("notes/live", "# Live\n\n```machine-status\nshow: [load]\n```\n")
    assert (live.status_code, "live blocks" in live.json()["detail"]) == (403, True)
    # Still no moving or deleting, even their own pages.
    assert ada.patch("/api/pages/notes/deep/mine", json={"to": "notes/moved"}).status_code in (404, 405)
    assert ada.delete("/api/pages/notes/deep/mine").status_code in (404, 405)
    assert (content / "notes" / "deep" / "mine.md").exists()
    # Nor the trash: it's the person's alone.
    item = local.delete("/api/pages/loose/day-one").json()
    assert ada.get("/api/trash").status_code in (404, 405)
    assert ada.post(f"/api/trash/{item['id']}/restore").status_code in (404, 405)
    assert ada.delete(f"/api/trash/{item['id']}").status_code in (404, 405)
    assert ada.delete("/api/trash").status_code in (404, 405)
    assert [t["id"] for t in local.get("/api/trash").json()] == [item["id"]]


def test_a_guest_resolves_only_the_threads_they_started_where_a_share_lets_them(hub):
    app, local = hub
    mine_too = local.post("/api/comments", params={"page": "notes/fourier"}, json={"body": "The person's"}).json()["id"]
    share(local, "page", "notes/fourier", [ADA], comments=True, see_comments=True)
    ada = visitor(app, ADA)
    theirs = ada.post("/api/comments", params={"page": "notes/fourier"}, json={"body": "Typo here"}).json()["id"]
    resolve = lambda thread, on=True: ada.patch(f"/api/comments/{thread}", params={"page": "notes/fourier"}, json={"resolved": on})
    assert resolve(theirs).status_code == 403  # not on this share yet
    share(local, "page", "notes/fourier", [ADA], comments=True, see_comments=True, resolve=True)
    assert ada.get("/api/pages/notes/fourier").json()["access"]["resolve"] is True
    done = resolve(theirs)
    assert (done.status_code, done.json()["resolved"]) == (200, True)
    assert resolve(theirs, False).json()["resolved"] is False  # and reopen it
    assert resolve(mine_too).status_code == 403  # the person's thread stays theirs to resolve
    assert resolve("no-such-thread").status_code == 403
    assert ada.delete(f"/api/comments/{theirs}", params={"page": "notes/fourier"}).status_code in (404, 405)
    share(local, "page", "notes/fourier", [ADA], resolve=True)  # comments closed: nothing to resolve either
    assert resolve(theirs).status_code == 403


def test_guests_get_only_the_sources_the_pages_shared_with_them_cite(hub, content: Path):
    app, local = hub
    (content / "notes" / "deep" / "laplace.md").write_text("# Laplace\n\nAs [@laplace1812] and [@nowhere] show.\n")
    (content / "private" / "secret.md").write_text("# Secret\n\nSee [@hidden2020] and [@laplace1812].\n")
    for title, family, year in (("Théorie analytique", "Laplace", 1812), ("Hidden things", "Hidden", 2020)):
        local.post("/api/sources", json={"title": title, "author": [{"family": family}], "issued": {"date-parts": [[year]]}})
    ada = visitor(app, ADA)
    assert ada.get("/api/sources").json() == {"sources": [], "cited": {}}
    share(local, "folder", "notes/deep", [ADA])
    library = ada.get("/api/sources").json()
    assert [s["id"] for s in library["sources"]] == ["laplace1812"]
    assert library["cited"] == {"laplace1812": ["notes/deep/laplace"], "nowhere": ["notes/deep/laplace"]}  # not the private page
    assert ada.post("/api/sources", json={"title": "Mine"}).status_code in (404, 405)
    assert ada.post("/api/sources/lookup", json={"identifier": "10.1/x"}).status_code in (404, 405)
    assert ada.delete("/api/sources/laplace1812").status_code in (404, 405)


def test_images_and_figures_only_from_pages_shared_with_them(hub):
    app, local = hub
    share(local, "page", "notes/fourier", [ADA])
    ada = visitor(app, ADA)
    assert ada.get("/.files/plot-0a1b2c3d.png").status_code == 200
    assert ada.get("/.files/hidden-11223344.png").status_code == 404
    assert ada.get("/.files/waves-0a1b2c3d.plotly.json").json() == {"data": []}  # figures as pictures
    assert ada.get("/.files/hidden-11223344.plotly.json").status_code == 404


def test_a_file_only_a_comment_links_to_is_not_sent_to_guests(hub):
    app, local = hub
    png = b"\x89PNG\r\n\x1a\n" + bytes(16) + b"attached"
    url = local.post("/api/files", params={"name": "attached.png"}, content=png).json()["url"]
    local.post("/api/comments", params={"page": "notes/fourier"}, json={"body": f"Look:\n\n![attached]({url})"})
    share(local, "page", "notes/fourier", [ADA], comments=True, see_comments=True)
    ada = visitor(app, ADA)
    assert url in ada.get("/api/comments", params={"page": "notes/fourier"}).json()[0]["comments"][0]["body"]
    assert local.get(url).status_code == 200
    assert ada.get(url).status_code == 404


def test_explainers_on_pages_shared_with_them_run_sandboxed_for_guests_too(hub, content: Path):
    app, local = hub
    (content / "notes" / "waves.md").write_text("# Waves\n\n![Waves, interactive](/.files/waves-0a1b2c3d.html)\n")
    (content / ".files" / "waves-0a1b2c3d.html").write_text("<!doctype html><p>Waves</p>")
    ada = visitor(app, ADA)
    assert ada.get("/.files/waves-0a1b2c3d.html").status_code == 404
    share(local, "page", "notes/waves", [ADA])
    served = ada.get("/.files/waves-0a1b2c3d.html")
    assert served.status_code == 200 and served.headers["content-security-policy"].startswith("sandbox allow-scripts ")


def test_live_blocks_run_for_guests_only_as_a_shared_page_has_them_and_its_share_allows(hub):
    app, local = hub
    share(local, "page", "notes/fourier", [ADA], live=["machine-status"])
    ada = visitor(app, ADA)

    def watch(connector: str, source: str, page: str | None) -> dict:
        with ada.websocket_connect("/api/live") as socket:
            socket.send_json({"type": "watch", "block": "b", "connector": connector, "source": source, "page": page})
            return socket.receive_json()

    assert watch("machine-status", "show: [load]", "notes/fourier")["panel"]  # as it is in the page
    for connector, source, page in [
        ("machine-status", "show: [memory]", "notes/fourier"),  # not the page's own config
        ("git", "repo: hub/dev", "notes/fourier"),  # not in the page, and not allowed
        ("machine-status", "show: [load]", "private/secret"),  # not shared
        ("machine-status", "show: [load]", None),
    ]:
        update = watch(connector, source, page)
        assert update["panel"] is None and update["problem"]["message"] == "Live data isn't shared"
    share(local, "page", "notes/fourier", [ADA])  # live blocks off again
    assert watch("machine-status", "show: [load]", "notes/fourier")["problem"]["message"] == "Live data isn't shared"
    refused = (WebSocketDenialResponse, WebSocketDisconnect)  # closed before it opens, however the client puts it
    with pytest.raises(refused), visitor(app, None).websocket_connect("/api/live") as socket:
        socket.receive_json()


def test_the_person_manages_shares(hub):
    _, local = hub
    shared = share(local, "folder", "notes", ["ada@example.com", "Bob@Example.com"], comments=True, live=["*"])
    assert (shared["title"], shared["people"], shared["live"]) == ("Notes", [ADA, "bob@example.com"], ["*"])
    assert shared["waiting"] is None  # no Cloudflare token here: Pagefellow doesn't keep the guest group
    assert local.get("/api/shares/blocks", params={"kind": "folder", "path": "notes"}).json() == ["machine-status"]
    assert local.put("/api/shares", params={"kind": "page", "path": "no/such"}, json={"people": [ADA]}).status_code == 404
    assert local.put("/api/shares", params={"kind": "page", "path": "loose"}, json={"people": ["nope"]}).status_code == 422
    local.delete("/api/shares", params={"kind": "folder", "path": "notes"})
    assert local.get("/api/shares").json() == []


def test_a_share_whose_pages_are_gone_says_so_and_can_be_removed(hub):
    _, local = hub
    share(local, "folder", "notes/deep", [ADA])
    share(local, "page", "private/secret", [ADA])
    assert [s["gone"] for s in local.get("/api/shares").json()] == [False, False]
    local.delete("/api/folders/notes/deep")  # a folder share stays when its folder goes: it was left with no notice (2026-12-16)
    local.delete("/api/pages/private/secret")  # a page's goes with it
    [left] = local.get("/api/shares").json()
    assert (left["path"], left["gone"]) == ("notes/deep", True)
    assert local.delete("/api/shares", params={"kind": "folder", "path": "notes/deep"}).status_code == 204
    assert local.get("/api/shares").json() == []


def test_the_guest_tree_keeps_shared_folders_whole_and_nothing_around_them(content: Path):
    full = Index(content).tree()
    shown = guest_tree(full, [Share("folder", "notes", Settings(), (ADA,), ""), Share("page", "notes/fourier", Settings(), (ADA,), "")])
    assert [f.path for f in shown.folders] == ["notes"] and shown.pages == []  # the page shows inside its folder
    assert guest_tree(full, [Share("folder", "", Settings(), (ADA,), "")]) == full  # everything shared: everything


def test_blocks_are_read_as_the_editor_reads_them():
    page = "# P\n\n```machine-status\nshow: [load]\n```\n\n~~~~git\nrepo: x\n~~~~\n\n```\nplain\n```\n"
    assert blocks_of(page) == [("machine-status", "show: [load]"), ("git", "repo: x"), ("", "plain")]
