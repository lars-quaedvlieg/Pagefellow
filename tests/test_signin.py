"""The sign-in as a part that can be swapped: what Pagefellow asks of one (`pagefellow.signin.SignIn`), a hub
without any, which one the environment asks for, and that the rest of Pagefellow knows it only by its
seam. Cloudflare Access itself: `test_sharing.py` (its tokens) and `test_guest_list.py` (its group)."""

import ast
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from people import ADA, OWNER
from starlette.websockets import WebSocketDisconnect

import pagefellow
from pagefellow.app import create_app
from pagefellow.signin import NotSetUp, SignIn, normal
from pagefellow.signin.cloudflare import CloudflareAccess
from pagefellow.signin.config import from_environment


class ByHeader(SignIn):
    """All a sign-in has to be: a name, and who a request is from. This one believes a header."""

    name = "the proxy"

    async def who(self, visitor):
        return visitor.headers.get("x-email")


def hub_with(content: Path, tmp_path: Path, signin: SignIn | None):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<div id=root></div>")
    return create_app(content, dist, signin=signin)


def test_another_sign_in_is_a_name_and_who_a_request_is_from(content: Path, tmp_path: Path):
    app = hub_with(content, tmp_path, ByHeader(f" {OWNER.title()} "))
    with TestClient(app) as local:
        door = app.state.front_door
        as_ = lambda email: TestClient(door, headers={"X-Email": email})
        assert local.get("/api/me").json()["signin"] == "the proxy"  # the app's wording
        shared = local.put("/api/shares", params={"kind": "page", "path": "loose"}, json={"people": [ADA]}).json()
        assert shared["waiting"] is None  # it lets people in by rules of its own: nobody is said to wait

        assert as_(OWNER.upper()).get("/api/me").json()["guest"] is False  # the person, however the email is written
        assert as_(OWNER).get("/api/pages/private/secret").status_code == 200
        guest = as_(f" {ADA.upper()} ")
        assert guest.get("/api/me").json() == {
            "guest": True,
            "email": ADA,
            "signin": "the proxy",
            "agents": False,
            "recordings": False,
            "notifications": None,
            "adding_in": [],
        }
        assert guest.get("/api/pages/loose").status_code == 200 and guest.get("/api/pages/private/secret").status_code == 404

        nobody = TestClient(door).get("/api/me")
        assert (nobody.status_code, nobody.text) == (401, "Sign in through the proxy")  # never taken for the person
        assert as_(" ").get("/api/me").status_code == 401
        with pytest.raises(WebSocketDisconnect), TestClient(door).websocket_connect("/api/live"):
            pass


def test_only_the_persons_own_email_is_the_person_never_one_unicode_folds_into_it(content: Path, tmp_path: Path):
    """Case is A to Z only: `casefold` would make `straße` `strasse` (another domain, which anyone may
    register), and the long s or the Kelvin sign plain letters. Such an email is a guest, with nothing shared."""

    class Vouching(SignIn):  # says who a request is from as a token would: any Unicode (a header is Latin-1 only)
        name = "the proxy"

        async def who(self, visitor):
            return emails[int(visitor.headers["x-who"])]

    long_s, kelvin = "\u017f", "\u212a"
    emails = [
        " KURT.STRASSE@EXAMPLE.COM\t",  # the person
        "kurt.straße@example.com",  # another domain
        f"kurt.stra{long_s}{long_s}e@example.com",
        f"{kelvin}urt.strasse@example.com",
    ]
    app = hub_with(content, tmp_path, Vouching("Kurt.Strasse@example.com"))
    with TestClient(app):
        as_ = lambda n: TestClient(app.state.front_door, headers={"X-Who": str(n)})
        assert as_(0).get("/api/me").json()["guest"] is False
        for n, look_alike in enumerate(emails[1:], 1):
            seen = as_(n).get("/api/me").json()
            assert seen["guest"] is True and seen["email"] == look_alike, look_alike
            assert as_(n).get("/api/pages/private/secret").status_code == 404
    assert normal(" Ada@Example.COM ") == "ada@example.com" and normal("kurt.strasse@example.com\u00a0") != "kurt.strasse@example.com"


def test_a_hub_without_a_sign_in_is_the_persons_alone_and_says_so(content: Path, tmp_path: Path):
    app = hub_with(content, tmp_path, None)
    assert app.state.front_door is None  # nothing to serve on a port for a sign-in
    with TestClient(app) as local:
        assert local.get("/api/me").json()["signin"] is None  # the app says sharing can't let anyone in
        shared = local.put("/api/shares", params={"kind": "page", "path": "loose"}, json={"people": [ADA]}).json()
        assert (shared["people"], shared["waiting"]) == ([ADA], None)  # kept all the same: another hub on these pages may have one


def test_which_sign_in_a_hub_has_is_what_its_environment_says(monkeypatch: pytest.MonkeyPatch):
    for name in (
        "PAGEFELLOW_SIGNIN",
        "PAGEFELLOW_OWNER",
        "PAGEFELLOW_ACCESS_TEAM",
        "PAGEFELLOW_ACCESS_AUD",
        "PAGEFELLOW_ACCESS_ACCOUNT",
        "PAGEFELLOW_ACCESS_GROUP",
        "PAGEFELLOW_CLOUDFLARE_TOKEN",
    ):
        monkeypatch.delenv(name, raising=False)
    assert type(from_environment()) is SignIn and not from_environment().on
    monkeypatch.setenv("PAGEFELLOW_ACCESS_TEAM", "team")  # a sign-in's settings alone don't turn it on
    monkeypatch.setenv("PAGEFELLOW_ACCESS_AUD", "aud")
    monkeypatch.setenv("PAGEFELLOW_OWNER", "Owner@Example.com")
    assert not from_environment().on

    monkeypatch.setenv("PAGEFELLOW_SIGNIN", "cloudflare")
    signin = from_environment()
    assert isinstance(signin, CloudflareAccess) and signin.on
    assert (signin.name, signin.owner, signin.group) == ("Cloudflare Access", "owner@example.com", None)
    monkeypatch.setenv("PAGEFELLOW_ACCESS_ACCOUNT", "account")
    monkeypatch.setenv("PAGEFELLOW_ACCESS_GROUP", "group")
    monkeypatch.setenv("PAGEFELLOW_CLOUDFLARE_TOKEN", "secret")
    assert from_environment().group.group == "group"  # type: ignore[attr-defined]

    monkeypatch.delenv("PAGEFELLOW_ACCESS_AUD")
    with pytest.raises(NotSetUp, match="PAGEFELLOW_ACCESS_AUD"):
        from_environment()
    monkeypatch.delenv("PAGEFELLOW_OWNER")
    with pytest.raises(NotSetUp, match="PAGEFELLOW_OWNER"):
        from_environment()
    monkeypatch.setenv("PAGEFELLOW_OWNER", "owner@example.com")
    monkeypatch.setenv("PAGEFELLOW_SIGNIN", "passkeys")
    with pytest.raises(NotSetUp, match="'passkeys'; the sign-ins installed here are: cloudflare"):
        from_environment()


def test_a_sign_in_needs_a_port_of_its_own_and_that_port_a_sign_in(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.setenv("PAGEFELLOW_CONTENT", str(tmp_path))
    monkeypatch.delenv("PAGEFELLOW_RELOAD", raising=False)
    monkeypatch.delenv("PAGEFELLOW_PUBLIC_PORT", raising=False)
    monkeypatch.setenv("PAGEFELLOW_SIGNIN", "cloudflare")
    with pytest.raises(
        SystemExit, match="PAGEFELLOW_SIGNIN needs PAGEFELLOW_PUBLIC_PORT"
    ):  # or whatever reached Pagefellow would be the person
        pagefellow.main()
    monkeypatch.delenv("PAGEFELLOW_SIGNIN")
    monkeypatch.setenv("PAGEFELLOW_PUBLIC_PORT", "8793")
    with pytest.raises(SystemExit, match="PAGEFELLOW_PUBLIC_PORT needs a sign-in"):  # or that port would let everyone in, or nobody
        pagefellow.main()


def test_the_rest_of_pagefellow_knows_the_sign_in_only_by_its_seam():
    """So it stays a part that can be swapped: past `pagefellow.signin` reaches only what puts Pagefellow together,
    for which one the environment asks for. Nothing imports Cloudflare's: it's found by its name."""
    root = Path(pagefellow.__file__).parent
    parts = {f"pagefellow.signin.{file.stem}" for file in (root / "signin").glob("*.py")}
    reaching = set()
    for file in root.rglob("*.py"):
        if file.parent == root / "signin":
            continue
        for node in ast.walk(ast.parse(file.read_text())):
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                names = [str(node.module), *(f"{node.module}.{alias.name}" for alias in node.names)]
            else:
                continue
            reaching |= {(file.name, part) for part in parts.intersection(names)}
    assert reaching == {("app.py", "pagefellow.signin.config")}
