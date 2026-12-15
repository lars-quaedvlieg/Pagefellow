"""Who's visiting from outside: Pagefellow's person, or a guest something was shared with.

Traffic that came through Pagefellow's sign-in (`pagefellow.signin`) reaches Pagefellow on a port of its own
(`PAGEFELLOW_PUBLIC_PORT`), served by the `FrontDoor`. Every request there is asked who it's from: the
person's email goes to the full hub; any other to the guest routes (`pagefellow.sharing.guests`), which only show
what's shared with that email; one the sign-in doesn't vouch for is refused, never taken for the
person. Agents and tools on the machine itself keep using the local port, as the person.

And what other sites open in the same browser can't do, whoever's signed in (`OtherSites`), and which
names Pagefellow's own port answers to (`OwnNames`).
"""

import ipaddress
import logging
import os
import re
from collections.abc import Iterable
from urllib.parse import urlsplit

from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import HTTPConnection
from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from pagefellow.environment import BadSetting
from pagefellow.signin import SignIn, normal

log = logging.getLogger(__name__)


class FrontDoor:
    """The app on the sign-in's port: the person's requests go to Pagefellow, guests' to the guest routes
    (with their email in `request.state.guest`), anything else nowhere."""

    def __init__(self, hub: ASGIApp, guests: ASGIApp, signin: SignIn):
        self.hub = hub
        self.guests = guests
        self.signin = signin

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            return  # lifespan: Pagefellow's own server runs it
        email = normal(await self.signin.who(HTTPConnection(scope)) or "")  # as shares keep emails
        if not email:
            if scope["type"] == "websocket":
                await refuse_socket(receive, send)
                return
            await PlainTextResponse(f"Sign in through {self.signin.name}", status_code=401)(scope, receive, send)
            return
        if email == self.signin.owner:
            await self.hub(scope, receive, send)
        else:
            await self.guests({**scope, "state": {**scope.get("state", {}), "guest": email}}, receive, send)


async def refuse_socket(receive: Receive, send: Send) -> None:
    await receive()  # its websocket.connect: then refused (an HTTP 403 to the browser)
    await send({"type": "websocket.close", "code": 1008})


# ---- Other sites in the same browser ---------------------------------------------------------------

SAFE = frozenset({"GET", "HEAD", "OPTIONS"})  # what only reads: other sites' pages may ask (explainers fetch the kit)


def from_another_site(asked: Headers) -> bool:
    """Whether a browser sent this for a page of another site, or for a frame of no site at all (a
    sandboxed one). Browsers say where a request comes from in `Sec-Fetch-Site`; one too old for that
    still sends `Origin` with anything that could change something. Programs (agents, MCP clients,
    curl) send neither: they aren't another site."""
    site = asked.get("sec-fetch-site")
    if site is not None:
        return site not in ("same-origin", "none")  # none: the person typed the address or chose a bookmark
    origin = asked.get("origin")
    return origin is not None and urlsplit(origin).netloc != asked.get("host")


class OtherSites:
    """What another site open in the same browser can't do here, though the browser sends the sign-in's
    cookie along with its requests (`SameSite=None`, which explainers' frames need: "Explainers" in
    files/README.md): change anything (every method but GET, HEAD and OPTIONS), open a WebSocket,
    or show Pagefellow in a frame of its own, where a click meant for its page lands on a button of
    Pagefellow's. On both ports: on the person's own, a page in a browser on the machine is another site too.

    One rule for every route, so a new one needn't remember it: a route that takes JSON was safe already
    (another site can't say it sends JSON), but adding a file, restoring a version, deciding on a
    suggestion or approving an agent's run take no JSON, and browsers let any site open a WebSocket."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        changes = scope["type"] == "websocket" or scope["method"] not in SAFE
        if changes and from_another_site(asked := Headers(scope=scope)):
            log.warning("refused %s %s from another site (%s)", scope.get("method", "a WebSocket to"), scope["path"], _from(asked))
            if scope["type"] == "websocket":
                await refuse_socket(receive, send)
            else:
                await PlainTextResponse("Not from another site", status_code=403)(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await self.app(scope, receive, send)
            return

        async def framed_here_only(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                if "x-frame-options" not in headers:
                    headers["x-frame-options"] = "SAMEORIGIN"  # Pagefellow's own pages may frame it (explainers)
            await send(message)

        await self.app(scope, receive, framed_here_only)


def _from(asked: Headers) -> str:
    return f"Sec-Fetch-Site {asked.get('sec-fetch-site')}, Origin {asked.get('origin')}, Host {asked.get('host')}"


# ---- The names Pagefellow's own port answers to -----------------------------------------------------

LOCAL = ("localhost", "127.0.0.1", "::1")  # this machine, by any port
_HOST = re.compile(r"(?:\[(?P<ip6>[0-9a-f:.]+)\]|(?P<name>[a-z0-9_.-]+))(?::[0-9]{1,5})?", re.IGNORECASE)
_NAME = re.compile(r"[a-z0-9](?:[a-z0-9_.-]*[a-z0-9])?")


def name_in(host: str | None) -> str | None:
    """The name a `Host` header gives, lowercase, without its port (an IPv6 address without brackets);
    None if it isn't one."""
    found = _HOST.fullmatch(host or "")
    return (found["ip6"] or found["name"]).lower() if found else None


class OwnNames:
    """Pagefellow's own port (`PAGEFELLOW_PORT`) answers only to this machine's names, `localhost`, `127.0.0.1` and
    `[::1]`, and to those `PAGEFELLOW_HOSTS` adds; HTTP and WebSockets alike.

    That port has no sign-in: whatever reaches it is the person. A web page in a browser on the same
    machine can reach it under the page's own name: the site's DNS answers 127.0.0.1 a moment after the
    page loaded (DNS rebinding), and the browser, taking Pagefellow for that site, lets the page read the
    answers and send anything. Its requests still say that site's name in `Host`, which a page can't
    change: refused here. Programs on the machine say `localhost` or `127.0.0.1`.

    Starlette's `TrustedHostMiddleware` decides the same way, but answers "Invalid host header", and
    whoever opens Pagefellow by the machine's name on their network should be told what to do."""

    def __init__(self, app: ASGIApp, names: Iterable[str] = ()):
        self.app = app
        self.names = frozenset({*LOCAL, *names})
        extra = sorted(self.names - set(LOCAL))
        self.refusal = (
            f"This hub answers to localhost{''.join(f', {name}' for name in extra)} only. To reach it by another name, set"
            " PAGEFELLOW_HOSTS (docs/SETTINGS.md): whoever reaches it by that name is its owner, so only behind a sign-in."
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket") and name_in(host := Headers(scope=scope).get("host")) not in self.names:
            log.warning(
                "refused %s %s asked for as %r: not a name this hub answers to (PAGEFELLOW_HOSTS)",
                scope.get("method", "a WebSocket to"),
                scope["path"],
                host,
            )
            if scope["type"] == "websocket":
                await refuse_socket(receive, send)
            else:
                await PlainTextResponse(self.refusal, status_code=421)(scope, receive, send)  # Misdirected Request
            return
        await self.app(scope, receive, send)


def names_from_environment() -> list[str]:
    """The names `PAGEFELLOW_HOSTS` adds (comma-separated), for a hub whose own port sits straight behind a tunnel
    or proxy that keeps the public name in `Host`; BadSetting if one isn't a host name."""
    value = os.environ.get("PAGEFELLOW_HOSTS", "")
    names = [name.strip().lower().removeprefix("[").removesuffix("]") for name in value.split(",") if name.strip()]
    for name in names:
        if not (_NAME.fullmatch(name) or _is_address(name)):
            raise BadSetting(
                f"PAGEFELLOW_HOSTS is '{value}': it should be names Pagefellow is reached by, separated by commas"
                " (hub.example.com), without a port, '*' or '/'"
            )
    return names


def _is_address(name: str) -> bool:
    try:
        ipaddress.ip_address(name)
    except ValueError:
        return False
    return True
