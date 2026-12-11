"""What Pagefellow keeps from other sites open in the person's browser, from caches between it and them, and from
pages that rename themselves to this machine (DNS rebinding) to reach its own port or have it fetch from there.
The sign-in's own checks and what guests reach: `test_signin.py`, `test_sharing.py`."""

import asyncio
from pathlib import Path

import httpx2
import pygit2
import pytest
import uvicorn
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import pagefellow
from pagefellow.app import create_app
from pagefellow.comments import CommentStore
from pagefellow.environment import BadSetting
from pagefellow.front_door import OwnNames, names_from_environment
from pagefellow.history import Author
from pagefellow.pages import PageStore
from pagefellow.web_fetch import WebFetch

PNG = b"\x89PNG\r\n\x1a\n" + bytes(16)
ELSEWHERE = ({"sec-fetch-site": "cross-site"}, {"sec-fetch-site": "same-site"}, {"origin": "https://evil.example"}, {"origin": "null"})


@pytest.fixture
def app(tmp_path: Path) -> FastAPI:
    content = tmp_path / "content"
    content.mkdir()
    (content / "index.md").write_text("# Home\n\nHello\n")
    pygit2.init_repository(str(content), initial_head="main")
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<div id=root></div>")
    return create_app(content, dist, connectors={})


@pytest.fixture
def client(app: FastAPI):
    with TestClient(app) as client:
        yield client


@pytest.mark.parametrize("elsewhere", ELSEWHERE, ids=["cross-site", "same-site", "origin", "sandboxed"])
def test_another_sites_page_changes_nothing_in_the_persons_hub(client: TestClient, tmp_path: Path, elsewhere: dict[str, str]):
    """Routes that take no JSON were open to it: its form or `fetch` sends the sign-in's cookie, and can't read
    the answer, but needn't. A file it adds is named by its bytes, so it would know where it is."""
    suggestion = CommentStore(PageStore(tmp_path / "content")).suggest("index", "Shorter", Author("Agent", agent=True), "Hello", "Hi")
    for method, url, params in (
        ("POST", "/api/files", {"name": "planted.html"}),
        ("POST", f"/api/comments/{suggestion.id}/accept", {"page": "index"}),
        ("POST", "/api/page-address", {"page": "index"}),
        ("POST", "/api/history/a/restore", {"page": "index"}),
        ("POST", "/api/agent-runs/0123456789ab/approve", {}),
        ("DELETE", "/api/pages/index", {}),
    ):
        sent = client.request(method, url, params=params, content=b"<!doctype html><p>planted</p>", headers=elsewhere)
        assert (sent.status_code, sent.text) == (403, "Not from another site"), url
    assert not (tmp_path / "content" / ".files").exists()
    assert client.get("/api/pages/index").json()["content"] == "# Home\n\nHello\n"
    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/api/live", headers=elsewhere):
        pass


def test_the_hubs_own_pages_and_programs_on_the_machine_still_change_things(client: TestClient):
    # The app's own pages (and a browser too old for Sec-Fetch-Site); programs: curl sends neither, Node's fetch a mode.
    for asking in ({"sec-fetch-site": "same-origin"}, {"origin": "http://testserver"}, {}, {"sec-fetch-mode": "cors"}):
        added = client.post("/api/files", params={"name": "plot.png"}, content=PNG, headers=asking)
        assert added.status_code == 201, asking
    with client.websocket_connect("/api/live", headers={"sec-fetch-site": "same-origin", "origin": "http://testserver"}) as socket:
        socket.send_json({"type": "watch", "block": "b1", "connector": "nope", "source": ""})
        assert socket.receive_json()["block"] == "b1"
    # Reading is open to other sites: links to Pagefellow, and explainers' frames (an origin of their own) fetching its files.
    assert client.get(added.json()["url"], headers={"sec-fetch-site": "cross-site"}).content == PNG
    assert client.get("/", headers={"sec-fetch-site": "cross-site"}).status_code == 200


def test_no_other_site_shows_pagefellow_in_a_frame_of_its_own(client: TestClient):
    """Its buttons under another site's page, a click meant for that page lands on them (clickjacking)."""
    for url in ("/", "/notes/fourier", "/api/me", "/api/pages/index"):
        assert client.get(url).headers["x-frame-options"] == "SAMEORIGIN", url
    explainer = client.post("/api/files", params={"name": "e.html"}, content=b"<!doctype html><p>hi</p>").json()["url"]
    served = client.get(explainer)
    assert served.headers["x-frame-options"] == "SAMEORIGIN" and "frame-ancestors 'self'" in served.headers["content-security-policy"]


def test_files_are_kept_by_the_browser_never_by_a_cache_in_between(client: TestClient):
    """A cache at the sign-in (Cloudflare's) would hand a `public` file to whoever is signed in and asks for its address:
    a guest it was never shared with, or one it no longer is."""
    url = client.post("/api/files", params={"name": "plot.png"}, content=PNG).json()["url"]
    cache = client.get(url).headers["cache-control"]
    assert cache.startswith("private,") and "public" not in cache and "immutable" in cache


# ---- Pagefellow's own port, by name ---------------------------------------------------------------------------------------

REBOUND = ("evil.example", "evil.example:8790", "localhost.evil.example", "192.168.1.20:8790", "pi.local:8790", "[::2]:8790", "")
WATCH = {"type": "watch", "block": "b1", "connector": "nope", "source": ""}


def test_the_own_port_answers_only_to_this_machines_names(app: FastAPI, monkeypatch: pytest.MonkeyPatch):
    """It has no sign-in: whatever reaches it is the person. A page whose site renames itself to 127.0.0.1 a moment
    after it loaded reaches it too, as that site, so the browser lets it read and send anything; but its requests
    say that site's name in `Host`, which no page can change."""
    monkeypatch.delenv("PAGEFELLOW_HOSTS", raising=False)
    with TestClient(pagefellow.on_own_port(app)) as client:
        for name in REBOUND:
            refused = client.get("/api/tree", headers={"host": name})
            assert refused.status_code == 421 and "set PAGEFELLOW_HOSTS" in refused.text, (
                name
            )  # says what to do: the machine's LAN name meets it
            with pytest.raises(WebSocketDisconnect), client.websocket_connect("/api/live", headers={"host": name}):
                pass
        # To the browser the rebound page and Pagefellow are one site: only the name tells them apart (`OtherSites` can't).
        assert client.delete("/api/pages/index", headers={"host": "evil.example", "sec-fetch-site": "same-origin"}).status_code == 421
        for name in ("localhost", "localhost:8790", "LocalHost:8790", "127.0.0.1:8790", "[::1]:8790"):  # programs, and the person's browser
            assert client.get("/api/tree", headers={"host": name}).status_code == 200, name
            with client.websocket_connect("/api/live", headers={"host": name}) as socket:
                socket.send_json(WATCH)
                assert socket.receive_json()["block"] == "b1"
        assert client.get("/api/pages/index", headers={"host": "localhost"}).json()["content"] == "# Home\n\nHello\n"


def test_hub_hosts_adds_the_names_a_proxy_in_front_of_that_port_keeps(app: FastAPI, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("PAGEFELLOW_HOSTS", " Hub.Example.com, [fd00::1] ,10.0.0.2,")
    with TestClient(pagefellow.on_own_port(app)) as client:
        for name in ("hub.example.com", "HUB.example.com:443", "[fd00::1]:8790", "10.0.0.2", "localhost:8790"):
            assert client.get("/api/tree", headers={"host": name}).status_code == 200, name
        with client.websocket_connect("/api/live", headers={"host": "hub.example.com"}) as socket:
            socket.send_json(WATCH)
            assert socket.receive_json()["block"] == "b1"
        for name in ("hub.example.com.evil.example", "evil.hub.example.com", "example.com", "evil.example"):
            refused = client.get("/api/tree", headers={"host": name})
            assert refused.status_code == 421 and "localhost, 10.0.0.2, fd00::1, hub.example.com only" in refused.text, name


@pytest.mark.parametrize(
    "value", ["*", "hub.example.com:443", "https://hub.example.com", "hub.example.com/", "*.example.com", "a b", "[::1]:8790"]
)
def test_a_hub_hosts_it_cant_use_stops_pagefellow_in_one_line(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, value: str):
    """`*` would let every name in, rebinding pages too; a port or a path is a mistake that would let nobody in."""
    for name in ("PAGEFELLOW_PORT", "PAGEFELLOW_PUBLIC_PORT", "PAGEFELLOW_SIGNIN", "PAGEFELLOW_RELOAD"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("PAGEFELLOW_CONTENT", str(tmp_path / "content"))
    monkeypatch.setenv("PAGEFELLOW_HOSTS", value)
    with pytest.raises(BadSetting):
        names_from_environment()
    with pytest.raises(SystemExit) as stopped:
        pagefellow.command([])
    assert str(stopped.value.code).startswith(f"pagefellow: PAGEFELLOW_HOSTS is '{value}': it should be names")
    assert not (tmp_path / "content").exists()  # stopped before anything was made


def test_every_way_pagefellow_starts_holds_its_own_port_to_its_names(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Its plain start, the one beside a sign-in's port, and the dev start that reloads, where uvicorn makes the app
    by name. The sign-in's port keeps the proxy's names: there a token is the guard (`hub.serve_both`)."""
    made = FastAPI()
    made.state.front_door = None
    started: list[tuple[object, dict]] = []

    class Server:  # uvicorn's, without the serving
        def __init__(self, config: tuple[object, dict]):
            started.append(config)

        async def serve(self) -> None:
            pass

    monkeypatch.setattr("pagefellow.app.create_app", lambda: made)
    monkeypatch.setattr(uvicorn, "run", lambda app, **options: started.append((app, options)))
    monkeypatch.setattr(uvicorn, "Config", lambda app, **options: (app, options))
    monkeypatch.setattr(uvicorn, "Server", Server)
    for name in ("PAGEFELLOW_PUBLIC_PORT", "PAGEFELLOW_SIGNIN", "PAGEFELLOW_RELOAD"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("PAGEFELLOW_CONTENT", str(tmp_path / "content"))
    monkeypatch.setenv("PAGEFELLOW_PORT", "8807")
    monkeypatch.setenv("PAGEFELLOW_HOSTS", "hub.example.com")

    pagefellow.serve()
    (served, options), *_ = started
    assert isinstance(served, OwnNames) and served.app is made and "hub.example.com" in served.names and options["port"] == 8807

    started.clear()
    made.state.front_door = door = FastAPI()
    monkeypatch.setenv("PAGEFELLOW_PUBLIC_PORT", "8808")
    pagefellow.serve()
    (own, _), (public, options) = started
    assert isinstance(own, OwnNames) and own.app is made
    assert public is door and options["port"] == 8808

    started.clear()
    monkeypatch.setenv("PAGEFELLOW_RELOAD", "1")
    monkeypatch.delenv("PAGEFELLOW_PUBLIC_PORT")
    pagefellow.serve()
    ((factory, options),) = started
    assert options["factory"] and uvicorn.importer.import_from_string(factory) is pagefellow.own_port_app
    reloaded = pagefellow.own_port_app()
    assert isinstance(reloaded, OwnNames) and reloaded.app is made and "hub.example.com" in reloaded.names


# ---- Fetching for Pagefellow, by address ---------------------------------------------------------------------------------


def rebinding(answers: dict[str, list[list[str]]]) -> tuple[WebFetch, list[str], list[httpx2.Request]]:
    """A WebFetch whose DNS gives each name's answers in turn, the last from then on; what it looked up and sent.
    /hop leads to another name, which leads back to itself (/a to /b)."""
    looked_up: list[str] = []
    sent: list[httpx2.Request] = []

    async def resolve(host: str, port: int) -> list[str]:
        looked_up.append(host)
        return answers[host][min(looked_up.count(host), len(answers[host])) - 1]

    def answer(request: httpx2.Request) -> httpx2.Response:
        sent.append(request)
        if request.url.path in ("/hop", "/a"):
            return httpx2.Response(302, headers={"location": "https://turns.example/a" if request.url.path == "/hop" else "/b"})
        return httpx2.Response(200, headers={"content-type": "text/html"}, content=b"<title>Public</title>")

    return WebFetch("pagefellow-test", transport=httpx2.MockTransport(answer), resolve=resolve), looked_up, sent


def test_a_fetch_connects_to_the_address_it_checked_not_to_a_second_answer():
    """A name whose DNS answers a public address when checked and this machine's a moment later (DNS rebinding)
    would have Pagefellow fetch from itself or its network, for a pasted link or a source. Each hop, redirects too,
    is looked up once and connected to at that very address, the name in `Host` and in TLS (SNI)."""
    fetch, looked_up, sent = rebinding({"rebinds.example": [["93.184.215.14"], ["127.0.0.1"]]})
    got = asyncio.run(fetch.get("https://rebinds.example/page", accept="text/html", max_bytes=1000))
    assert got is not None and got.body == b"<title>Public</title>"
    assert [(asked.url.host, asked.headers["host"], asked.extensions["sni_hostname"]) for asked in sent] == [
        ("93.184.215.14", "rebinds.example", "rebinds.example")
    ]
    assert looked_up == ["rebinds.example"]

    fetch, looked_up, sent = rebinding({"rebinds.example": [["93.184.215.14"]], "turns.example": [["93.184.215.15"], ["127.0.0.1"]]})
    assert asyncio.run(fetch.get("https://rebinds.example/hop", accept="text/html", max_bytes=1000)) is None
    assert [str(asked.url) for asked in sent] == ["https://93.184.215.14/hop", "https://93.184.215.15/a"]  # /b, now this machine's: never
    assert looked_up == ["rebinds.example", "turns.example", "turns.example"]
