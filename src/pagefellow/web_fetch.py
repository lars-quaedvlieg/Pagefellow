"""Fetching from the web for Pagefellow — a pasted link's title (`pagefellow.link_titles`), a source's details
(`pagefellow.sources`) — carefully, since Pagefellow runs on someone's own machine: only the public internet on
the usual ports (never this machine, its network or any other private address), checked before each
request, redirects included, and connected to at the very address that was checked; only so much of the
answer, and not for more than a few seconds.
"""

import asyncio
import ipaddress
import os
import socket
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit

import httpx2

TIMEOUT = 5.0  # seconds, per request
REDIRECTS = 5

Resolve = Callable[[str, int], Awaitable[list[str]]]


def user_agent(name: str) -> str:
    """How Pagefellow names itself to the sites it fetches from: `name` (`pagefellow-sources/1.0`), with the contact
    `PAGEFELLOW_CONTACT` gives, an email or a web address. Crossref, OpenAlex and Wikipedia ask robots for one, to
    reach whoever runs one that misbehaves; without it, the name alone (never a browser's: some sites refuse those)."""
    contact = os.environ.get("PAGEFELLOW_CONTACT", "").strip()
    if not contact:
        return name
    return f"{name} ({f'mailto:{contact}' if '@' in contact and '://' not in contact else f'+{contact}'})"


async def resolve(host: str, port: int) -> list[str]:
    """Every address `host` has."""
    infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


def public(address: str) -> bool:
    """Whether an address is on the public internet (not this machine, a private network, link-local, …)."""
    ip = ipaddress.ip_address(address.split("%", maxsplit=1)[0])  # an IPv6 scope (`%eth0`) isn't part of it
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_global


@dataclass(frozen=True)
class Fetched:
    url: str  # where it ended up, after redirects
    content_type: str
    body: bytes  # as much as was asked for

    @property
    def text(self) -> str:
        charset = next((part.split("=", 1)[1].strip('" ') for part in self.content_type.split(";") if "charset=" in part), "utf-8")
        try:
            return self.body.decode(charset, errors="replace")
        except LookupError:  # a charset Python doesn't know
            return self.body.decode("utf-8", errors="replace")


class WebFetch:
    def __init__(self, user_agent: str, transport: httpx2.AsyncBaseTransport | None = None, resolve: Resolve = resolve):
        self._user_agent = user_agent
        self._transport = transport
        self._resolve = resolve

    async def get(self, url: str, *, accept: str, max_bytes: int, until: bytes | None = None) -> Fetched | None:
        """What's at `url`, if it answers 200: at most `max_bytes` of it, or up to `until` (`</head>`)
        if that comes first. None if it mayn't be reached or doesn't answer 200. Network errors raise."""
        headers = {"user-agent": self._user_agent, "accept": accept, "accept-language": "en"}
        # trust_env off: no proxy from the environment, so the address checked is the one connected to.
        async with httpx2.AsyncClient(transport=self._transport, headers=headers, timeout=TIMEOUT, trust_env=False) as client:
            for _ in range(REDIRECTS + 1):
                address = await self.address(url)
                if address is None:
                    return None
                # To the address checked, not the name: looked up again, it could lead somewhere else (a name
                # whose DNS answers a public address, then this machine's: DNS rebinding). The name still goes
                # in Host, and over TLS in SNI, so the certificate must be the name's.
                asked = httpx2.URL(url)
                name, sni = {"host": asked.netloc.decode("ascii")}, {"sni_hostname": asked.raw_host.decode("ascii")}
                async with client.stream("GET", asked.copy_with(host=address), headers=name, extensions=sni) as response:
                    if response.is_redirect:
                        url = urljoin(url, response.headers.get("location", ""))
                        continue
                    if response.status_code != 200:
                        return None
                    body = await _read(response, max_bytes, until)
                    return Fetched(url, response.headers.get("content-type", ""), body)
        return None

    async def address(self, url: str) -> str | None:
        """Where to connect for `url`: an address of its host, if the URL may be fetched and every address
        the host has is on the public internet; else None."""
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
            return None
        port = parts.port or (443 if parts.scheme == "https" else 80)
        if port not in (80, 443):
            return None
        try:
            host = httpx2.URL(url).raw_host.decode("ascii")  # the name as it's sent (IDNA): the one looked up
        except httpx2.InvalidURL:
            return None
        addresses = await self._resolve(host, port)
        return addresses[0] if addresses and all(public(address) for address in addresses) else None


async def _read(response: httpx2.Response, max_bytes: int, until: bytes | None) -> bytes:
    body = bytearray()
    async for chunk in response.aiter_bytes():
        body += chunk
        if len(body) >= max_bytes:
            break
        if until and until in body[-len(chunk) - len(until) :].lower():  # (`until` may span two chunks)
            break
    return bytes(body[:max_bytes])
