import asyncio

import httpx2
import pytest

from pagefellow.link_titles import LONGEST, LinkTitles, public, title_in

ADDRESSES = {"example.com": ["93.184.215.14"], "inside.example": ["192.168.1.20"], "two.example": ["93.184.215.14", "127.0.0.1"]}


async def fake_resolve(host: str, port: int) -> list[str]:
    return ADDRESSES.get(host, [])


def titles(pages: dict[str, httpx2.Response]) -> tuple[LinkTitles, list[str]]:
    """A LinkTitles on a fake internet of `pages`; also the URLs it asked for."""
    asked: list[str] = []

    def answer(request: httpx2.Request) -> httpx2.Response:
        url = asked_for(request)
        asked.append(url)
        return pages.get(url, httpx2.Response(404))

    return LinkTitles(transport=httpx2.MockTransport(answer), resolve=fake_resolve), asked


def asked_for(request: httpx2.Request) -> str:
    """The URL as asked for, by its name (`Host`); Pagefellow connects to the address it checked for that name."""
    name = request.headers["host"]
    assert request.url.host == ADDRESSES[name][0], f"{name} connected to {request.url.host}"
    return str(request.url.copy_with(host=name))


def html(head: str, content_type: str = "text/html; charset=utf-8") -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": content_type}, content=f"<html><head>{head}</head><body>…</body></html>".encode())


def title(links: LinkTitles, url: str) -> str | None:
    return asyncio.run(links.title(url))


def test_the_title_a_page_gives_for_sharing_or_its_title_tag():
    assert title_in("<title>Plain</title>") == "Plain"
    assert title_in('<title>Site | A page</title><meta property="og:title" content="A page">') == "A page"
    assert title_in('<meta name="twitter:title" content="Tweeted">') == "Tweeted"
    assert title_in("<title>\n  Fish &amp; chips\n  - recipes </title>") == "Fish & chips - recipes"
    assert title_in("<title>Just a moment...</title>") is None  # a robot check, not the page
    assert title_in("<p>No title</p>") is None
    assert title_in(f"<title>{'word ' * 60}</title>").endswith("…")
    assert len(title_in(f"<title>{'word ' * 60}</title>")) <= LONGEST


def test_fetches_a_public_page_and_follows_redirects():
    links, asked = titles(
        {
            "https://example.com/old": httpx2.Response(301, headers={"location": "/new"}),
            "https://example.com/new": html("<title>The new page</title>"),
        }
    )
    assert title(links, "https://example.com/old") == "The new page"
    assert asked == ["https://example.com/old", "https://example.com/new"]


def test_only_html_and_only_what_answers():
    links, _ = titles({"https://example.com/data.json": html("<title>x</title>", "application/json")})
    assert title(links, "https://example.com/data.json") is None
    assert title(links, "https://example.com/missing") is None


def test_never_the_pi_its_network_or_odd_ports_not_even_by_redirect():
    links, asked = titles(
        {
            "https://example.com/sneaky": httpx2.Response(302, headers={"location": "http://inside.example/admin"}),
            "http://inside.example/admin": html("<title>Router admin</title>"),
        }
    )
    assert title(links, "http://inside.example/admin") is None
    assert title(links, "https://two.example/") is None  # one of its addresses is this machine
    assert title(links, "http://127.0.0.1/") is None
    assert title(links, "https://example.com:8790/") is None
    assert title(links, "file:///etc/passwd") is None
    assert title(links, "https://user:secret@example.com/") is None
    assert title(links, "https://example.com/sneaky") is None
    assert asked == ["https://example.com/sneaky"]  # the redirect inside was never followed


@pytest.mark.parametrize(
    ("address", "is_public"),
    [
        ("93.184.215.14", True),
        ("127.0.0.1", False),
        ("10.0.0.5", False),
        ("169.254.1.1", False),
        ("::1", False),
        ("::ffff:192.168.1.1", False),
        ("fe80::1%eth0", False),
        ("2606:4700::1111", True),
    ],
)
def test_public_addresses(address, is_public):
    assert public(address) is is_public


def test_remembers_what_it_found():
    links, asked = titles({"https://example.com/": html("<title>Example</title>")})
    assert title(links, "https://example.com/") == "Example"
    assert title(links, "https://example.com/") == "Example"
    assert asked == ["https://example.com/"]


@pytest.mark.parametrize(
    ("contact", "sent"),
    [
        ("", "pagefellow-link-titles/1.0"),
        ("someone@example.org", "pagefellow-link-titles/1.0 (mailto:someone@example.org)"),
        ("https://example.org/my-hub", "pagefellow-link-titles/1.0 (+https://example.org/my-hub)"),
    ],
)
def test_pagefellow_names_itself_with_the_contact_it_is_given(monkeypatch: pytest.MonkeyPatch, contact: str, sent: str):
    """Sites ask robots for a way to reach whoever runs them: whoever runs this hub says it (`PAGEFELLOW_CONTACT`), nobody else."""
    monkeypatch.setenv("PAGEFELLOW_CONTACT", contact)
    agents: list[str] = []

    def answer(request: httpx2.Request) -> httpx2.Response:
        agents.append(request.headers["user-agent"])
        return html("<title>Hi</title>")

    assert title(LinkTitles(transport=httpx2.MockTransport(answer), resolve=fake_resolve), "https://example.com/") == "Hi"
    assert agents == [sent]
