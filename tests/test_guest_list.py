"""Who may sign in as a guest: the sign-in is kept told of the people the shares name, never the
person. With Cloudflare Access, that's a group there; whoever leaves it is signed out there too."""

import asyncio
import json
import logging
from pathlib import Path

import httpx2
import pygit2
import pytest
from fastapi.testclient import TestClient

from pagefellow.app import create_app
from pagefellow.sharing import Settings, Shares
from pagefellow.sharing.guest_list import GuestList
from pagefellow.signin import SignIn
from pagefellow.signin.cloudflare import NOBODY, AccessConfig, CloudflareAccess, GuestGroup, GuestListError
from pagefellow.state import State

OWNER = "owner@example.com"
ADA = "ada@example.com"
BOB = "bob@example.com"
ACCOUNT = "account-id"
GROUP = "group-id"


class FakeCloudflare:
    """Cloudflare's API for one Access group, in memory: what it holds, and how often it was written."""

    def __init__(self, emails: tuple[str, ...] = (NOBODY,)):
        include = [{"email": {"email": email}} for email in emails]
        self.group = {"id": GROUP, "name": "pagefellow-guests", "include": include, "exclude": [], "require": []}
        self.writes = 0
        self.revoked: list[str] = []  # whose sessions were ended, in order
        self.down = False  # refuses everything, as with a revoked token
        self.revoking_down = False  # refuses only to sign people out
        self.authorization = ""

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.authorization = request.headers.get("authorization", "")
        if self.down:
            errors = [{"code": 10000, "message": "Authentication error"}]
            return httpx2.Response(403, json={"success": False, "errors": errors, "result": None})
        if request.url.path == f"/client/v4/accounts/{ACCOUNT}/access/organizations/revoke_user":
            assert request.method == "POST"
            if self.revoking_down:
                errors = [{"code": 12000, "message": "Internal error"}]
                return httpx2.Response(500, json={"success": False, "errors": errors, "result": None})
            self.revoked.append(json.loads(request.content)["email"])
            return httpx2.Response(200, json={"success": True, "errors": [], "messages": [], "result": True})
        assert request.url.path == f"/client/v4/accounts/{ACCOUNT}/access/groups/{GROUP}"
        if request.method == "PUT":
            self.group = {**self.group, **json.loads(request.content)}
            self.writes += 1
        return httpx2.Response(200, json={"success": True, "errors": [], "messages": [], "result": self.group})

    @property
    def emails(self) -> list[str]:
        return [rule["email"]["email"] for rule in self.group["include"] if "email" in rule]


def access(cloudflare: FakeCloudflare | None) -> CloudflareAccess:
    """Cloudflare Access with its guest group Pagefellow's to keep (None: not Pagefellow's)."""
    group = GuestGroup(ACCOUNT, GROUP, "secret", httpx2.MockTransport(cloudflare)) if cloudflare else None
    return CloudflareAccess(OWNER, AccessConfig("team", "aud"), group)  # its keys are fetched with the first token: none here


def guest_list(cloudflare: FakeCloudflare, shares: Shares) -> tuple[GuestList, CloudflareAccess]:
    signin = access(cloudflare)
    return GuestList(signin, shares.people), signin


def test_the_group_holds_the_people_shares_name_never_the_person(tmp_path: Path):
    cloudflare = FakeCloudflare()
    shares = Shares(State(tmp_path))
    guests, _ = guest_list(cloudflare, shares)
    shares.share("folder", "notes", [ADA, OWNER], Settings())
    shares.share("page", "loose", [BOB, ADA], Settings())

    async def run():
        await guests.changed()
        assert cloudflare.emails == [ADA, BOB]  # each once; the person gets in with WARP, never by a code
        assert cloudflare.authorization == "Bearer secret"
        await guests.changed()
        assert cloudflare.writes == 1  # already right: read, not written again
        assert cloudflare.revoked == []
        shares.unshare("folder", "notes")
        shares.unshare("page", "loose")
        await guests.changed()
        assert cloudflare.emails == [NOBODY]  # a group needs a rule: one nobody can sign in with
        assert cloudflare.revoked == [ADA, BOB]  # signed out: their sessions would last a month

    asyncio.run(run())


def test_the_group_is_the_hubs_people_added_by_hand_go_and_its_other_conditions_stay(tmp_path: Path):
    cloudflare = FakeCloudflare(("mallory@example.com",))
    cloudflare.group["include"].append({"email_domain": {"domain": "example.com"}})
    cloudflare.group["require"] = [{"geo": {"country_code": "NL"}}]
    shares = Shares(State(tmp_path))
    shares.share("page", "loose", [ADA], Settings())
    asyncio.run(guest_list(cloudflare, shares)[0].changed())
    assert cloudflare.group["include"] == [{"email": {"email": ADA}}]
    assert cloudflare.group["require"] == [{"geo": {"country_code": "NL"}}]
    assert cloudflare.revoked == ["mallory@example.com"]


def test_whoever_leaves_the_group_is_signed_out_until_cloudflare_takes_it_never_the_person(tmp_path: Path):
    cloudflare = FakeCloudflare((ADA, BOB, OWNER))  # the person's email added by hand
    cloudflare.revoking_down = True
    shares = Shares(State(tmp_path))
    guests, signin = guest_list(cloudflare, shares)
    shares.share("page", "loose", [ADA], Settings())

    async def run():
        with pytest.raises(GuestListError, match=r"500 to POST access/organizations/revoke_user"):
            await signin.let_in({ADA, OWNER})  # the person's email, should Pagefellow ever pass it: not let in, not signed out
        assert (cloudflare.emails, signin.leaving) == ([ADA], {BOB})  # out of the group already
        cloudflare.revoking_down = False
        await guests.changed()  # the group is right now; signing out is still to do
        assert (cloudflare.revoked, signin.leaving, guests.error) == ([BOB], set(), None)

        cloudflare.revoking_down = True
        shares.unshare("page", "loose")
        await guests.changed()
        assert signin.leaving == {ADA}
        shares.share("folder", "notes", [ADA], Settings())  # shared again before Cloudflare took it
        cloudflare.revoking_down = False
        await guests.changed()
        assert (cloudflare.emails, cloudflare.revoked, signin.leaving) == ([ADA], [BOB], set())

    asyncio.run(run())


def test_when_cloudflare_refuses_pagefellow_knows_who_cant_sign_in_yet_and_tries_again(tmp_path: Path):
    cloudflare = FakeCloudflare()
    cloudflare.down = True
    shares = Shares(State(tmp_path))
    guests, signin = guest_list(cloudflare, shares)
    shares.share("page", "loose", [ADA, OWNER], Settings())

    async def run():
        with pytest.raises(GuestListError, match=r"403.*Authentication error"):
            await signin.let_in({ADA})
        assert guests.waiting((ADA, OWNER)) == [ADA]  # the person gets in anyway
        await guests.changed()  # a change, or the next round: kept as an error, not raised
        assert guests.error and "403" in guests.error
        cloudflare.down = False
        await guests.changed()
        assert (guests.error, guests.waiting((ADA,)), cloudflare.emails) == (None, [], [ADA])

    asyncio.run(run())


def test_a_group_that_is_not_the_hubs_is_left_alone_and_nobody_is_said_to_wait(tmp_path: Path):
    shares = Shares(State(tmp_path))
    shares.share("page", "loose", [ADA], Settings())
    signin = access(None)  # no token for the group: who gets in is as Access is set up by hand
    guests = GuestList(signin, shares.people)
    asyncio.run(guests.changed())
    assert (guests.error, guests.waiting((ADA,)), signin.known) == (None, None, None)


# ---- Any sign-in: told of the shares' people, whatever it does with them ----------------------------


class Listed(SignIn):
    """A sign-in that keeps a list of its own, and can be out of order."""

    name = "the list"

    def __init__(self, owner: str):
        super().__init__(owner)
        self.told: list[set[str]] = []
        self.down = False

    async def let_in(self, guests):
        if self.down:
            raise RuntimeError("out of order")
        self.told.append(set(guests))

    def waiting(self, guests):
        return [email for email in guests if not self.told or email not in self.told[-1]]


def test_a_sign_in_is_told_who_the_shares_name_less_the_person_and_again_after_it_failed(tmp_path: Path, caplog):
    shares = Shares(State(tmp_path))
    signin = Listed(OWNER)
    guests = GuestList(signin, shares.people)
    shares.share("page", "loose", [" Ada@Example.com ", OWNER], Settings())

    async def run():
        assert guests.waiting((ADA, OWNER)) == [ADA]  # not told yet; the person is never waited for
        await guests.changed()
        assert (signin.told, guests.waiting((ADA, OWNER)), guests.error) == ([{ADA}], [], None)
        signin.down = True
        shares.share("folder", "notes", [BOB], Settings())
        await guests.changed()  # sharing goes on: what went wrong is kept, and logged once
        await guests.changed()
        assert guests.error == "out of order" and guests.waiting((BOB,)) == [BOB]
        assert [record.getMessage() for record in caplog.records] == ["the list couldn't be told who may sign in as a guest: out of order"]
        signin.down = False
        await guests.changed()
        assert (signin.told[-1], guests.waiting((BOB,)), guests.error) == ({ADA, BOB}, [], None)

    asyncio.run(run())


def test_a_hub_without_a_sign_in_tells_nobody(tmp_path: Path):
    shares = Shares(State(tmp_path))
    shares.share("page", "loose", [ADA], Settings())
    guests = GuestList(SignIn(), lambda: pytest.fail("nobody to tell: the shares aren't even read"))
    asyncio.run(guests.changed())
    assert guests.waiting((ADA,)) is None


# ---- Through Pagefellow: sharing is one step --------------------------------------------------------


@pytest.fixture
def hub(tmp_path: Path):
    content = tmp_path / "content"
    (content / "notes").mkdir(parents=True)
    (content / "index.md").write_text("# Home\n")
    (content / "notes" / "index.md").write_text("# Notes\n")
    (content / "loose.md").write_text("# Loose\n")
    pygit2.init_repository(str(content), initial_head="main")
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<div id=root></div>")
    cloudflare = FakeCloudflare()
    app = create_app(content, dist, signin=access(cloudflare))
    with TestClient(app) as local:  # runs startup: the guest list's first round too
        yield local, cloudflare


def test_sharing_in_pagefellow_lets_them_sign_in_at_once_and_says_when_it_cant(hub):
    local, cloudflare = hub
    shared = local.put("/api/shares", params={"kind": "folder", "path": "notes"}, json={"people": [ADA]}).json()
    assert (cloudflare.emails, shared["waiting"]) == ([ADA], [])

    cloudflare.down = True
    shared = local.put("/api/shares", params={"kind": "page", "path": "loose"}, json={"people": [BOB]}).json()
    assert shared["waiting"] == [BOB]  # shared in Pagefellow, but Cloudflare won't let them in yet
    assert {s["path"]: s["waiting"] for s in local.get("/api/shares").json()} == {"notes": [], "loose": [BOB]}

    cloudflare.down = False
    local.delete("/api/shares", params={"kind": "folder", "path": "notes"})
    local.delete("/api/shares", params={"kind": "page", "path": "loose"})
    assert (cloudflare.emails, cloudflare.revoked) == ([NOBODY], [ADA, BOB])  # signed out at once, too
    assert not logging.getLogger("httpx2").isEnabledFor(logging.INFO)  # no log line for every request to Cloudflare
