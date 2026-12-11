"""Sources: citations in pages, the library, finding a source's details online, and their routes and tools."""

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import httpx2
import pygit2
import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp_types import Implementation

from pagefellow.app import create_app
from pagefellow.citations import citations_in
from pagefellow.comments import CommentStore
from pagefellow.files import FileStore
from pagefellow.history import Author, History
from pagefellow.mcp_server import build
from pagefellow.pages import PageStore
from pagefellow.sources import (
    AlreadyThere,
    InvalidSource,
    LookupFailed,
    SourceLookup,
    SourceNotFound,
    SourceStore,
    clean,
    date_parts,
    doi_in,
    from_meta,
    key_for,
    name_of,
    names_in,
    summary,
)
from pagefellow.web_fetch import WebFetch

CASES = json.loads((Path(__file__).parent.parent / "testdata" / "citations.json").read_text())
AGENT = Author("Claude Code", agent=True)

SOKOTA = {
    "type": "article-journal",
    "title": "Scalable decision-making for games of imperfect information",
    "author": [
        {"family": "Sokota", "given": "Samuel"},
        {"family": "Vinitsky", "given": "Eugene"},
        {"family": "Farina", "given": "Gabriele"},
    ],
    "issued": {"date-parts": [[2026, 9, 30]]},
    "container-title": "Nature",
    "DOI": "10.1038/s41586-026-11036-y",
}


# ---- Citations in a page ------------------------------------------------------------------------


@pytest.mark.parametrize("case", CASES, ids=[case["why"] for case in CASES])
def test_citations_are_read_as_the_editor_reads_them(case):
    assert citations_in(case["text"]) == case["keys"]


# ---- Sources as the library keeps them ----------------------------------------------------------


def test_a_source_keeps_the_csl_fields_it_knows_tidied():
    record = {
        **SOKOTA,
        "DOI": "https://doi.org/10.1038/X",
        "type": "journal-article",  # Crossref's own name
        "abstract": "<jats:title>Abstract</jats:title><jats:p>Real-world   decision-making &amp; search.</jats:p>",
        "reference-count": 55,
        "license": [{"URL": "https://creativecommons.org/licenses/by/4.0"}],
        "author": [{"family": "Sokota", "given": "Samuel", "sequence": "first", "affiliation": []}, {"given": "nameless"}],
        "title": ["Scalable  decision-making"],
    }
    kept = clean(record)
    escaped = clean({"title": "A", "container-title": "Computers &amp; Chemical Engineering"})  # as Crossref writes it
    assert escaped["container-title"] == "Computers & Chemical Engineering"
    assert kept == {
        "type": "article-journal",
        "title": "Scalable decision-making",
        "container-title": "Nature",
        "DOI": "10.1038/X",
        "abstract": "Real-world decision-making & search.",
        "author": [{"family": "Sokota", "given": "Samuel"}],
        "issued": {"date-parts": [[2026, 9, 30]]},
    }
    with pytest.raises(InvalidSource):
        clean({"type": "book"})


def test_keys_are_the_first_authors_name_and_year_then_a_title_word():
    taken: set[str] = set()
    first = key_for(clean(SOKOTA), taken)
    assert first == "sokota2026"
    taken.add(first)
    assert key_for(clean({**SOKOTA, "title": "The update-equivalence framework"}), taken) == "sokota2026update"
    taken.add("sokota2026update")
    assert key_for(clean({**SOKOTA, "title": "The update-equivalence framework"}), taken) == "sokota2026update2"
    dorazio = {"title": "On Café", "author": [{"family": "D\u2019Orazio"}], "issued": {"date-parts": [[2023]]}}
    assert key_for(clean(dorazio), set()) == "dorazio2023"
    assert key_for(clean({"title": "Gymnasium docs", "author": [{"literal": "Farama Foundation"}]}), set()) == "farama"
    assert key_for(clean({"title": "The bitter lesson"}), set()) == "bitter"


def test_an_author_tag_with_several_names_is_a_list():
    assert names_in("Stephan Zheng, Sunil Srinivasa, Tian Lan") == ["Stephan Zheng", "Sunil Srinivasa", "Tian Lan"]
    assert names_in("Ada Lovelace and Charles Babbage") == ["Ada Lovelace", "Charles Babbage"]
    assert names_in("Sokota, Samuel") == ["Sokota, Samuel"]  # a surname, then the given names
    assert names_in("de Vylder, Bart") == ["de Vylder, Bart"]
    page = '<meta name="author" content="Stephan Zheng, Sunil Srinivasa, Tian Lan"><title>WarpDrive</title>'
    assert [n["family"] for n in clean(from_meta(page, "https://example.com"))["author"]] == ["Zheng", "Srinivasa", "Lan"]


def test_names_and_dates_as_pages_write_them():
    assert name_of("Samuel Sokota") == {"family": "Sokota", "given": "Samuel"}
    assert name_of("Sokota, Samuel") == {"family": "Sokota", "given": "Samuel"}
    assert name_of("Bart de Vylder") == {"family": "de Vylder", "given": "Bart"}
    assert name_of("J Zico Kolter") == {"family": "Kolter", "given": "J Zico"}
    assert name_of("Plato") == {"family": "Plato"}
    assert date_parts("2023/07/03") == {"date-parts": [[2023, 7, 3]]}
    assert date_parts("2021") == {"date-parts": [[2021]]}
    assert date_parts("no date") is None


def test_dois_and_arxiv_ids_in_what_people_paste():
    assert doi_in("https://doi.org/10.1038/s41586-026-11036-y") == "10.1038/s41586-026-11036-y"
    assert doi_in("doi:10.1145/3442188.3445922.") == "10.1145/3442188.3445922"
    assert doi_in("https://arxiv.org/abs/2206.15378v2") == "10.48550/arXiv.2206.15378"
    assert doi_in("arXiv:2511.07312") == "10.48550/arXiv.2511.07312"
    assert doi_in("https://arxiv.org/pdf/2511.07312") == "10.48550/arXiv.2511.07312"
    assert doi_in("https://example.com/paper") is None


@pytest.fixture
def store(tmp_path: Path) -> PageStore:
    repo = pygit2.init_repository(str(tmp_path), initial_head="main")
    repo.config["user.name"] = "Ada"
    repo.config["user.email"] = "ada@example.com"
    return PageStore(tmp_path, History(repo, quiet=0))


def test_the_library_adds_changes_and_removes_sources_in_its_history(store: PageStore):
    sources = SourceStore(store)
    assert sources.all() == []
    added = sources.add(SOKOTA, by=AGENT)
    assert added["id"] == "sokota2026" and sources.get("sokota2026") == added
    # CSL-JSON, one source a line: Pandoc reads it as it is, and diffs show which source changed.
    lines = sources.file.read_text().splitlines()
    assert lines[0] == "[" and json.loads(lines[1]) == added and lines[-1] == "]"
    store.history.commit()  # type: ignore[union-attr]
    repo = pygit2.Repository(str(store.root))
    assert repo.head.peel(pygit2.Commit).author.name == "Claude Code"  # an agent's change, under its name
    # The same paper again (its DOI): refused, with the key it has.
    with pytest.raises(AlreadyThere) as there:
        sources.add({**SOKOTA, "DOI": "10.1038/S41586-026-11036-Y", "title": "Again"})
    assert there.value.key == "sokota2026"
    changed = sources.update("sokota2026", {**added, "title": "A better title", "id": "ignored"})
    assert changed["id"] == "sokota2026" and sources.get("sokota2026")["title"] == "A better title"
    blog = {"title": "A blog post", "URL": "https://example.com/post", "author": [{"family": "Sokota"}], "issued": {"date-parts": [[2026]]}}
    second = sources.add(blog)
    assert second["id"] == "sokota2026blog"
    asked = sources.add({"title": "Cited before it was added"}, key="smith:2019")  # a page cites it so already
    assert asked["id"] == "smith:2019"
    for bad in ("smith:2019", "has space", "trailing."):
        with pytest.raises(InvalidSource):
            sources.add({"title": f"Another {bad}"}, key=bad)
    sources.delete("sokota2026")
    sources.delete("smith:2019")
    assert [s["id"] for s in sources.all()] == ["sokota2026blog"]
    with pytest.raises(SourceNotFound):
        sources.get("sokota2026")


def test_a_library_changed_by_hand_is_read_again_and_a_broken_one_is_empty(store: PageStore):
    sources = SourceStore(store)
    sources.file.parent.mkdir(parents=True)
    sources.file.write_text(json.dumps([{"id": "x", "title": "By hand", "type": "book", "custom": 1}, {"id": "y"}, "junk"]))
    assert sources.all() == [{"id": "x", "type": "book", "title": "By hand"}]  # the untitled one is left out
    sources.file.write_text("[{broken")
    assert sources.all() == []


def test_summary_is_one_line_for_agents():
    assert summary({**clean(SOKOTA), "id": "sokota2026"}) == (
        "[@sokota2026] Sokota et al. (2026). Scalable decision-making for games of imperfect information. Nature. "
        "https://doi.org/10.1038/s41586-026-11036-y"
    )


# ---- Finding a source's details online --------------------------------------------------------

PMLR = """<html><head><title>Abstracting Imperfect Information Away | PMLR</title>
<meta name="citation_publisher" content="PMLR"/>
<meta name="citation_title" content="Abstracting Imperfect Information Away from Two-Player Zero-Sum Games"/>
<meta name="citation_firstpage" content="32169"><meta name="citation_lastpage" content="32193">
<meta name="citation_author" content="Samuel Sokota"><meta name="citation_author" content="Ryan D&#8217;Orazio">
<meta name="citation_publication_date" content="2023/07/03">
<meta name="citation_conference_title" content="International Conference on Machine Learning"/>
</head><body>…</body></html>"""


def test_a_papers_page_says_what_it_is_in_its_citation_tags():
    entry = clean(from_meta(PMLR, "https://proceedings.mlr.press/v202/sokota23a.html"))
    assert entry == {
        "type": "paper-conference",
        "title": "Abstracting Imperfect Information Away from Two-Player Zero-Sum Games",
        "container-title": "International Conference on Machine Learning",
        "publisher": "PMLR",
        "page": "32169\u201332193",
        "URL": "https://proceedings.mlr.press/v202/sokota23a.html",
        "author": [{"family": "Sokota", "given": "Samuel"}, {"family": "D\u2019Orazio", "given": "Ryan"}],
        "issued": {"date-parts": [[2023, 7, 3]]},
    }
    blog = clean(from_meta('<title>Fish - Blog</title><meta property="og:site_name" content="Blog">', "https://example.com/fish"))
    assert blog == {"type": "webpage", "title": "Fish", "container-title": "Blog", "URL": "https://example.com/fish"}


ADDRESSES = {
    "doi.org": ["104.18.0.1"],
    "api.crossref.org": ["104.18.0.2"],
    "example.com": ["93.184.215.14"],
    "arxiv.org": ["151.101.3.42"],
    "inside.example": ["192.168.1.2"],
}


async def fake_resolve(host: str, port: int) -> list[str]:
    return ADDRESSES.get(host, [])


CROSSREF = {**SOKOTA, "URL": "https://doi.org/10.1038/s41586-026-11036-y", "reference-count": 55}
DATACITE = {
    "id": "https://doi.org/10.48550/arxiv.2206.15378",
    "type": "article-journal",
    "title": "Mastering the game of Stratego",
    "author": [{"family": "Perolat", "given": "Julien"}],
    "issued": {"date-parts": [[2022]]},
    "publisher": "arXiv",
    "URL": "https://arxiv.org/abs/2206.15378",
}


def lookup_on(pages: dict[str, httpx2.Response]) -> tuple[SourceLookup, list[httpx2.Request]]:
    asked: list[httpx2.Request] = []

    def answer(request: httpx2.Request) -> httpx2.Response:
        asked.append(request)
        name = request.headers["host"]  # the URL's host is the address Pagefellow checked for that name
        assert request.url.host == ADDRESSES[name][0], f"{name} connected to {request.url.host}"
        return pages.get(str(request.url.copy_with(host=name)), httpx2.Response(404))

    return SourceLookup(WebFetch("test", httpx2.MockTransport(answer), fake_resolve)), asked


def csl(record: dict) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "application/vnd.citationstyles.csl+json"}, json=record)


def find(lookup: SourceLookup, identifier: str) -> dict:
    return asyncio.run(lookup.find(identifier))


def test_a_doi_is_looked_up_at_doi_org_as_csl_json():
    lookup, asked = lookup_on(
        {
            "https://doi.org/10.1038/s41586-026-11036-y": httpx2.Response(
                302, headers={"location": "https://api.crossref.org/works/x/transform"}
            ),
            "https://api.crossref.org/works/x/transform": csl(CROSSREF),
        }
    )
    found = find(lookup, "https://doi.org/10.1038/s41586-026-11036-y")
    assert found["title"] == SOKOTA["title"] and found["DOI"] == "10.1038/s41586-026-11036-y" and "reference-count" not in found
    assert asked[0].headers["accept"] == "application/vnd.citationstyles.csl+json"


ARXIV_PAGE = """<html><head><title>[2206.05825] A unified approach</title>
<meta name="citation_title" content="A unified approach to reinforcement learning, quantal response equilibria" />
<meta name="citation_author" content="Sokota, Samuel" /><meta name="citation_author" content="D&#39;Orazio, Ryan" />
<meta name="citation_date" content="2022/06/12" /><meta name="citation_arxiv_id" content="2206.05825" />
</head></html>"""


def test_an_arxiv_paper_is_read_from_its_page_when_its_doi_fails():
    page = httpx2.Response(200, headers={"content-type": "text/html"}, text=ARXIV_PAGE)
    lookup, _ = lookup_on({"https://arxiv.org/abs/2206.05825": page})
    found = find(lookup, "arXiv:2206.05825")  # DataCite answers 404 here
    assert found["author"] == [{"family": "Sokota", "given": "Samuel"}, {"family": "D'Orazio", "given": "Ryan"}]
    assert (found["container-title"], found["URL"]) == ("arXiv", "https://arxiv.org/abs/2206.05825")
    assert found["DOI"] == "10.48550/arXiv.2206.05825"
    assert found["issued"] == {"date-parts": [[2022, 6, 12]]}


def test_an_arxiv_link_is_its_datacite_doi_but_keeps_its_arxiv_page():
    lookup, _ = lookup_on({"https://doi.org/10.48550/arXiv.2206.15378": csl(DATACITE)})
    found = find(lookup, "https://arxiv.org/pdf/2206.15378v3")
    assert "id" not in found  # DataCite's record has one: the library makes keys
    assert (found["type"], found["container-title"], found["URL"]) == ("article", "arXiv", "https://arxiv.org/abs/2206.15378")


def test_a_web_page_is_read_from_its_tags_or_the_doi_it_names():
    lookup, _ = lookup_on(
        {
            "https://example.com/paper": httpx2.Response(200, headers={"content-type": "text/html"}, text=PMLR),
            "https://example.com/journal": httpx2.Response(
                200, headers={"content-type": "text/html"}, text='<meta name="citation_doi" content="10.1038/s41586-026-11036-y">'
            ),
            "https://doi.org/10.1038/s41586-026-11036-y": csl(CROSSREF),
        }
    )
    assert find(lookup, "https://example.com/paper")["container-title"] == "International Conference on Machine Learning"
    journal = find(lookup, "https://example.com/journal")
    assert journal["container-title"] == "Nature" and journal["URL"] == "https://example.com/journal"


def test_what_cant_be_found_says_why():
    pdf = httpx2.Response(200, headers={"content-type": "application/pdf"}, content=b"%PDF")
    check = httpx2.Response(200, headers={"content-type": "text/html"}, text="<title>Verifying your browser | OpenReview</title>")
    lookup, asked = lookup_on({"https://example.com/pdf": pdf, "https://example.com/forum": check})
    for identifier, why in (
        ("10.1234/nothing", "No record for the DOI"),
        ("https://example.com/pdf", "can't be read from here"),
        ("https://inside.example/paper", "can't be read from here"),  # never this machine's own network
        ("Sokota 2026", "Give a DOI"),
        ("https://example.com/forum", "doesn't let Pagefellow read its pages"),  # a robot check, not the paper
    ):
        with pytest.raises(LookupFailed, match=why):
            find(lookup, identifier)
    assert not any(request.headers["host"] == "inside.example" for request in asked)


# ---- Routes ------------------------------------------------------------------------------------


@pytest.fixture
def hub(tmp_path: Path):
    content = tmp_path / "content"
    (content / "notes").mkdir(parents=True)
    (content / "notes" / "games.md").write_text("# Games\n\nStratego [@sokota2026; @nowhere] and @perolat2022 show it.\n")
    (content / "notes" / "other.md").write_text("# Other\n\nAlso [@sokota2026].\n")
    (content / "private.md").write_text("# Private\n\n[@hidden2020]\n")
    pygit2.init_repository(str(content), initial_head="main")
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<div id=root></div>")
    lookup, _ = lookup_on({"https://doi.org/10.48550/arXiv.2206.15378": csl(DATACITE)})
    app = create_app(content, dist, source_lookup=lookup)
    with TestClient(app) as local:
        yield app, local


def test_the_person_looks_up_adds_changes_and_removes_sources(hub):
    _, local = hub
    assert local.get("/api/sources").json()["sources"] == []
    found = local.post("/api/sources/lookup", json={"identifier": "arXiv:2206.15378"}).json()
    assert found["existing"] is None and found["source"]["container-title"] == "arXiv"
    made = local.post("/api/sources", json=found["source"])
    assert (made.status_code, made.json()["id"]) == (201, "perolat2022")
    again = local.post("/api/sources/lookup", json={"identifier": "https://arxiv.org/abs/2206.15378"}).json()
    assert again["existing"] == "perolat2022"
    assert local.post("/api/sources", json=found["source"]).status_code == 409
    sokota = {"title": "Scalable decision-making", "author": [{"family": "Sokota"}], "issued": {"date-parts": [[2026]]}}
    local.post("/api/sources", json=sokota)
    library = local.get("/api/sources").json()
    assert [s["id"] for s in library["sources"]] == ["perolat2022", "sokota2026"]
    assert library["cited"]["sokota2026"] == ["notes/games", "notes/other"] and library["cited"]["perolat2022"] == ["notes/games"]
    changed = local.put("/api/sources/sokota2026", json={"title": "Scalable decision-making", "container-title": "Nature"})
    assert changed.json()["container-title"] == "Nature"
    assert local.post("/api/sources/lookup", json={"identifier": "nonsense"}).status_code == 422
    assert local.post("/api/sources", json={"title": ""}).status_code == 422
    assert local.delete("/api/sources/perolat2022").status_code == 204
    assert local.delete("/api/sources/perolat2022").status_code == 404


# ---- Tools for agents ---------------------------------------------------------------------------


@pytest.fixture
def agents(tmp_path: Path):
    repo = pygit2.init_repository(str(tmp_path), initial_head="main")
    repo.config["user.name"] = "Ada"
    repo.config["user.email"] = "ada@example.com"
    store = PageStore(tmp_path, History(repo, quiet=3600))
    (tmp_path / "games.md").write_text("# Games\n\nAs [@perolat2022; @missing] and @agent say.\n")
    lookup, _ = lookup_on({"https://doi.org/10.48550/arXiv.2206.15378": csl(DATACITE)})
    return SimpleNamespace(store=store, sources=SourceStore(store), lookup=lookup)


def call(agents, tool: str, **arguments) -> str:
    async def go():
        comments = CommentStore(agents.store)
        server = build(agents.store, comments, FileStore(agents.store), {}, None, agents.sources, agents.lookup)
        async with Client(server, client_info=Implementation(name="claude-code", version="1")) as client:
            result = await client.call_tool(tool, arguments)
            return ("error: " if result.is_error else "") + result.content[0].text

    return asyncio.run(go())


def test_agents_add_sources_and_cite_them_by_key(agents):
    added = call(agents, "add_source", identifier="https://arxiv.org/abs/2206.15378")
    assert added.startswith("Added: cite it as [@perolat2022]")
    assert call(agents, "add_source", identifier="2206.15378").startswith("It's in the sources already: cite it as [@perolat2022]")
    essay = "http://www.incompleteideas.net/IncIdeas/BitterLesson.html"
    by_hand = call(agents, "add_source", title="The bitter lesson", authors=["Rich Sutton"], year=2019, url=essay)
    assert by_hand.startswith("Added: cite it as [@sutton2019]")
    assert agents.sources.get("sutton2019")["author"] == [{"family": "Sutton", "given": "Rich"}]
    graded = call(agents, "add_source", title="A report", year=2024, key="report2024", note="Evidence grade C.")
    assert graded.endswith("A report. (Evidence grade C)")
    assert call(agents, "add_source", identifier="no idea").endswith("Give a DOI, an arXiv link or a web address")
    assert call(agents, "add_source").endswith("A source needs a title")

    listed = call(agents, "list_sources")
    assert listed.splitlines()[0].startswith("[@perolat2022] Perolat (2022). Mastering the game of Stratego. arXiv.")
    assert "(cited on 1 pages)" in listed.splitlines()[0]
    assert call(agents, "list_sources", query="bitter").startswith("[@sutton2019]")
    on_page = call(agents, "list_sources", page="games").splitlines()
    assert on_page[0].startswith("[@perolat2022]") and on_page[1] == "[@missing] isn't in the sources: add it with add_source"
    assert len(on_page) == 2  # `@agent` in a sentence is just text
    assert "cites: [@perolat2022] (list_sources" in call(agents, "read_page", path="games")
