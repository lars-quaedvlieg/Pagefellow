"""The MCP tools for sources pages cite (`pagefellow.sources`), added to the server by `pagefellow.mcp_server.build`."""

import asyncio

from mcp.server.mcpserver import Context

from pagefellow.citations import citations_in
from pagefellow.pages import PageStore
from pagefellow.sources import AlreadyThere, SourceLookup, SourceStore, name_of, summary
from pagefellow.sources.schemas import SourceType
from pagefellow.tooling import READS, WRITES, Tool, agent_of, page_path


def add_tools(tool: Tool, store: PageStore, sources: SourceStore, lookup: SourceLookup) -> None:
    @tool(WRITES)
    async def add_source(
        ctx: Context,
        identifier: str = "",
        title: str = "",
        authors: list[str] | None = None,
        year: int | None = None,
        venue: str = "",
        url: str = "",
        kind: SourceType | None = None,
        key: str = "",
        note: str = "",
    ) -> str:
        """Adds a source pages can cite (a paper, a book, a web page) and says its key: cite it in a
        page as [@key]. Give `identifier` — a DOI, an arXiv link or id, or a web address — and Pagefellow
        finds its title, authors, year and venue; or give them yourself (`title` at least, `authors`
        as names are written: "Samuel Sokota"); what you give is kept over what's found. Its key is
        made from its author and year, or is `key` (when a page cites it so already). `note` shows
        after its reference wherever it's listed (an evidence grade, what it's known for). If it's in
        the sources already, it says its key instead of adding it again."""
        found = await lookup.find(identifier) if identifier.strip() else {}
        given = {
            "title": title,
            "author": [name_of(author) for author in authors or [] if author.strip()],
            "issued": {"date-parts": [[year]]} if year else None,
            "container-title": venue,
            "URL": url,
            "type": kind,
            "note": note,
        }
        entry = {**found, **{field: value for field, value in given.items() if value}}
        try:
            added = await asyncio.to_thread(lambda: sources.add(entry, key=key.strip() or None, by=agent_of(ctx)))
        except AlreadyThere as there:
            return f"It's in the sources already: cite it as [@{there.key}]\n{summary(sources.get(there.key))}"
        return f"Added: cite it as [@{added['id']}]\n{summary(added)}"

    @tool(READS)
    def list_sources(query: str = "", page: str = "") -> str:
        """The sources in Pagefellow, one a line (`[@key] Authors (year). Title. Venue. Link`) with how
        many pages cite each: all of them, those whose key, title, authors, year or venue contain
        `query`, or those `page` cites (with keys it cites that no source has)."""
        library = {source["id"]: source for source in sources.all()}
        cited = store.index.cited()
        if page:
            content = store.get(page_path(page)).content
            chosen = [library[key] for key in citations_in(content) if key in library]
            # A key in a sentence (`@word`) that's no source's is just text, as the page shows it.
            missing = [key for key in citations_in(content, bracketed_only=True) if key not in library]
        else:
            chosen, missing = list(library.values()), []
        if query.strip():
            needle = query.casefold()
            chosen = [source for source in chosen if needle in summary(source).casefold()]
        lines = [f"{summary(source)} (cited on {len(cited.get(source['id'], []))} pages)" for source in chosen]
        lines += [f"[@{key}] isn't in the sources: add it with add_source" for key in missing]
        return "\n".join(lines) or "No sources match"
