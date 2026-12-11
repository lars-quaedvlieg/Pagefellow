"""Cloudflare Access as Pagefellow's sign-in (`PAGEFELLOW_SIGNIN=cloudflare`): all Pagefellow knows of it.

**Who.** Access logs everyone in (by the policies on its app for Pagefellow: the person, say, by their
email on a device with WARP on; guests by a code emailed to them) and sends a signed token
(`Cf-Access-Jwt-Assertion`) with every request. Pagefellow checks that token itself: signed by the team's
keys, meant for this Access app, not expired.

**Who may sign in as a guest.** Access lets a guest sign in only if their email is in one Access
group (the `pagefellow-guests` policy on the app). Pagefellow keeps that group to exactly the people its shares
name, so sharing is one step: share in Pagefellow, and they can sign in. Only where it's given the group
and a token that may edit it; without them, who gets in is as Access is set up by hand.

Never the person's own email: Pagefellow takes that email for the person, and in the group it could
sign in with a code alone, without WARP. The group is Pagefellow's: emails added to it by hand go the
next time it's told. A group needs a rule, so with nobody to let in it holds `NOBODY`, an address that
can never get a code.

Leaving the group only stops a new sign-in: Cloudflare doesn't look at its policies again until a
session runs out (a month, for guests). So whoever leaves it is signed out at Cloudflare too (all
their Access sessions; guests have only Pagefellow's), tried again each time until Cloudflare takes
it. Never the person: that would sign them out everywhere.

Its settings:

- `PAGEFELLOW_ACCESS_TEAM` — the Zero Trust team's name; `PAGEFELLOW_ACCESS_AUD` — the Access app's AUD tag.
- `PAGEFELLOW_ACCESS_ACCOUNT`, `PAGEFELLOW_ACCESS_GROUP`, `PAGEFELLOW_CLOUDFLARE_TOKEN` — for the guest group: the account's
  id, the group's id, and an API token that may edit Access groups. All three, or it's left alone.
"""

import asyncio
import logging
import os
from collections.abc import Collection
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx2
import jwt
from starlette.requests import HTTPConnection

from pagefellow.brand import SHORT_NAME
from pagefellow.signin import NotSetUp, SignIn, normal

log = logging.getLogger(__name__)

API = "https://api.cloudflare.com/client/v4"
NOBODY = f"nobody@{SHORT_NAME}.invalid"
TIMEOUT = 10  # seconds, for each request to Cloudflare


# ---- Who: Access's token --------------------------------------------------------------------------------


@dataclass(frozen=True)
class AccessConfig:
    team: str  # the Zero Trust team name: tokens come from https://<team>.cloudflareaccess.com
    audience: str  # the Access app's AUD tag: tokens must be meant for it
    certs: str | None = None  # where the signing keys are: the team's by default; a file of them for tests

    @classmethod
    def from_environment(cls) -> "AccessConfig":
        team, audience = (os.environ.get(name, "").strip() for name in ("PAGEFELLOW_ACCESS_TEAM", "PAGEFELLOW_ACCESS_AUD"))
        if not (team and audience):
            raise NotSetUp(
                "PAGEFELLOW_SIGNIN=cloudflare needs PAGEFELLOW_ACCESS_TEAM (the Zero Trust team)"
                " and PAGEFELLOW_ACCESS_AUD (the Access app's AUD tag)"
            )
        return cls(team, audience, os.environ.get("PAGEFELLOW_ACCESS_CERTS") or None)

    @property
    def issuer(self) -> str:
        return f"https://{self.team}.cloudflareaccess.com"


class InvalidToken(Exception):
    pass


class AccessTokens:
    """Checks Access tokens against the team's signing keys (fetched once, then again when they change)."""

    def __init__(self, config: AccessConfig):
        self.config = config
        url = config.certs or f"{config.issuer}/cdn-cgi/access/certs"
        local = not url.startswith(("https://", "http://"))
        self._file = jwt.PyJWKSet.from_json(Path(url).read_text()) if local else None
        self._client = None if local else jwt.PyJWKClient(url, cache_keys=True, lifespan=3600)

    def _key(self, token: str) -> jwt.PyJWK:
        if self._client:
            return self._client.get_signing_key_from_jwt(token)
        kid = jwt.get_unverified_header(token).get("kid")
        assert self._file
        for key in self._file.keys:
            if key.key_id == kid:
                return key
        raise InvalidToken("signed with a key the team doesn't have")

    def email_of(self, token: str) -> str:
        """The verified email in a token; InvalidToken if it isn't one Access made for this app."""
        try:
            key = self._key(token)
            # Access's tokens all expire: PyJWT checks `exp` only where there is one, so one without isn't taken.
            claims = jwt.decode(
                token, key.key, algorithms=["RS256"], audience=self.config.audience, issuer=self.config.issuer, options={"require": ["exp"]}
            )
        except jwt.PyJWTError as error:
            raise InvalidToken(str(error)) from error
        email = claims.get("email")
        if not isinstance(email, str) or not email:
            raise InvalidToken("no email in it")
        return email


# ---- Who may sign in as a guest: one Access group ----------------------------------------------------


@dataclass(frozen=True)
class GuestGroup:
    account: str  # the Cloudflare account's id
    group: str  # the Access group's id
    token: str  # an API token that may edit Access groups
    transport: httpx2.AsyncBaseTransport | None = None  # for tests

    @classmethod
    def from_environment(cls) -> "GuestGroup | None":
        names = ("PAGEFELLOW_ACCESS_ACCOUNT", "PAGEFELLOW_ACCESS_GROUP", "PAGEFELLOW_CLOUDFLARE_TOKEN")
        account, group, token = (os.environ.get(name, "").strip() for name in names)
        return cls(account, group, token) if account and group and token else None


class GuestListError(Exception):
    pass


class CloudflareAccess(SignIn):
    name = "Cloudflare Access"

    def __init__(self, owner: str, access: AccessConfig, group: GuestGroup | None = None):
        super().__init__(owner)
        self.tokens = AccessTokens(access)
        self.group = group  # None: the guest group isn't Pagefellow's to keep
        self.known: set[str] | None = None  # the group's emails, as last seen; None before then
        self.leaving: set[str] = set()  # out of the group, not yet signed out at Cloudflare

    @classmethod
    def from_environment(cls, owner: str) -> "CloudflareAccess":
        return cls(owner, AccessConfig.from_environment(), GuestGroup.from_environment())

    async def who(self, visitor: HTTPConnection) -> str | None:
        token = visitor.headers.get("cf-access-jwt-assertion")
        if not token:
            return None
        try:
            return await asyncio.to_thread(self.tokens.email_of, token)
        except InvalidToken as error:
            log.warning("refused a request with an invalid Access token: %s", error)
            return None

    async def let_in(self, guests: AbstractSet[str]) -> None:
        """Makes the group hold exactly `guests`, and signs out whoever left it; GuestListError if
        Cloudflare can't be asked or refuses. Reads the group, and writes it only if it differs."""
        if self.group is None:
            return
        wanted = set(guests) - {self.owner}
        try:
            async with self._client(self.group) as client:
                group = await self._call(client, "GET", self._group)
                emails = {normal(rule["email"]["email"]) for rule in group.get("include", []) if "email" in rule}
                others = [rule for rule in group.get("include", []) if "email" not in rule]
                self.known = emails - {NOBODY}
                self.leaving = (self.leaving | self.known) - wanted - {self.owner}
                if self.known != wanted or others:
                    include = [{"email": {"email": email}} for email in sorted(wanted or {NOBODY})]
                    rest = {"exclude": group.get("exclude", []), "require": group.get("require", [])}
                    await self._call(client, "PUT", self._group, {"name": group["name"], "include": include, **rest})
                    self.known = wanted
                    log.info("guest group at Cloudflare: %d people", len(wanted))
                for email in sorted(self.leaving):  # after the group: so they can't just sign in again
                    await self._call(client, "POST", "access/organizations/revoke_user", {"email": email})
                    self.leaving.discard(email)
                    log.info("signed %s out at Cloudflare: nothing is shared with them now", email)
        except (httpx2.HTTPError, OSError, KeyError, TypeError, ValueError) as error:
            raise GuestListError(f"{type(error).__name__}: {error}") from error

    def waiting(self, guests: Collection[str]) -> list[str] | None:
        """Those not in the group, as last seen (all of them, before it was seen); None where the group isn't Pagefellow's."""
        if self.group is None:
            return None
        return [email for email in guests if self.known is None or email not in self.known]

    def _client(self, group: GuestGroup) -> httpx2.AsyncClient:
        headers = {"Authorization": f"Bearer {group.token}"}
        return httpx2.AsyncClient(transport=group.transport, headers=headers, timeout=TIMEOUT, trust_env=False)

    @property
    def _group(self) -> str:
        assert self.group
        return f"access/groups/{self.group.group}"

    async def _call(self, client: httpx2.AsyncClient, method: str, path: str, body: dict | None = None) -> Any:
        assert self.group
        url = f"{API}/accounts/{self.group.account}/{path}"
        response = await client.request(method, url, json=body)
        answer = response.json() if "json" in response.headers.get("content-type", "") else {}
        if response.status_code != 200 or not answer.get("success"):
            errors = "; ".join(error.get("message", "") for error in answer.get("errors", [])) or response.reason_phrase
            raise GuestListError(f"Cloudflare answered {response.status_code} to {method} {path}: {errors}")
        return answer["result"]
