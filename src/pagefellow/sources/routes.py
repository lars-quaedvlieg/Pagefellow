"""The /api routes for sources (`pagefellow.sources`): the library pages cite from."""

import asyncio
from collections.abc import Callable

from fastapi import APIRouter

from pagefellow.context import Context
from pagefellow.sources import schemas


def library_view(hub: Context, visible: Callable[[str], bool] | None = None) -> schemas.Library:
    """The sources and which pages cite them; for a guest (`visible`: the pages they may see), only
    the sources those pages cite, and only those pages."""
    cited = {key: [page for page in pages if visible is None or visible(page)] for key, pages in hub.store.index.cited().items()}
    cited = {key: pages for key, pages in cited.items() if pages}
    sources = [source for source in hub.sources.all() if visible is None or source["id"] in cited]
    return schemas.Library(sources=[schemas.Source.model_validate(source) for source in sources], cited=cited)


def csl(source: schemas.Source) -> dict:
    return source.model_dump(by_alias=True, exclude_none=True)


def router(hub: Context) -> APIRouter:
    api = APIRouter()

    @api.get("/sources", response_model=schemas.Library)
    def sources():
        return library_view(hub)

    @api.post("/sources/lookup", response_model=schemas.FoundSource)
    async def look_up_source(asked: schemas.SourceLookup):
        """A source's details from a DOI, an arXiv link or a web address, to check before adding it
        (422, saying why, if they can't be found)."""
        found = await hub.lookup.find(asked.identifier)
        existing = await asyncio.to_thread(hub.sources.same_as, found)
        return schemas.FoundSource(source=schemas.Source.model_validate(found), existing=existing)

    @api.post("/sources", response_model=schemas.Source, status_code=201)
    def add_source(source: schemas.Source):
        """Adds a source, which gets its key: its `id` if one's given (a page cites it so already), else
        one made from its author and year (409 if it's in the library already: by its DOI or address)."""
        return hub.sources.add(csl(source), key=source.id or None)

    @api.put("/sources/{key:path}", response_model=schemas.Source)
    def change_source(key: str, source: schemas.Source):
        return hub.sources.update(key, csl(source))

    @api.delete("/sources/{key:path}", status_code=204)
    def remove_source(key: str):
        hub.sources.delete(key)

    return api
