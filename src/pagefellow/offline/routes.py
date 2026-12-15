"""The /api routes a device keeps the app working offline with (`pagefellow.offline`): what there is now, so it
fetches only what changed, and many pages and comments in one answer."""

import contextlib
import hashlib

from fastapi import APIRouter

from pagefellow.comments.routes import ThreadLinks, with_runs
from pagefellow.context import Context
from pagefellow.files import links_in
from pagefellow.offline import schemas
from pagefellow.pages import PageNotFound
from pagefellow.schemas import Page


def offline_index(hub: Context) -> schemas.OfflineIndex:
    """Every page's version, a hash of each page's comments, and the files pages show."""
    pages: dict[str, str] = {}
    comments: dict[str, str] = {}
    files: set[str] = set()
    for info in hub.store.index.pages():
        try:
            page = hub.store.get(info.path)
        except PageNotFound:  # gone since the index listed it
            continue
        pages[page.path] = page.version
        files |= links_in(page.content)
        if info.icon and info.icon.startswith("/.files/"):
            files.add(info.icon.removeprefix("/.files/"))
        threads = hub.comments.file_of(page.path)
        if threads.is_file():
            comments[page.path] = hashlib.sha256(threads.read_bytes()).hexdigest()[:16]
    return schemas.OfflineIndex(pages=pages, comments=comments, files=[f"/.files/{name}" for name in sorted(files)])


def router(hub: Context) -> APIRouter:
    api = APIRouter()

    @api.get("/offline", response_model=schemas.OfflineIndex)
    def offline():
        return offline_index(hub)

    @api.post("/offline", response_model=schemas.OfflinePages)
    def offline_pages(wanted: schemas.OfflineWanted):
        """Many pages and comments in one answer: what a device fetches when it catches up."""
        pages, comments = [], {}
        for path in wanted.pages:
            with contextlib.suppress(PageNotFound):  # gone meanwhile: the next index says so
                pages.append(hub.store.get(path))
        links = ThreadLinks(hub, None if wanted.comments else [])  # every thread read once, for all of them (if any)
        for path in wanted.comments:
            with contextlib.suppress(PageNotFound):
                comments[path] = links.add(path, with_runs(hub.comments.threads(path), hub.agents.asked_on(path)))
        return schemas.OfflinePages(pages=[Page.model_validate(p, from_attributes=True) for p in pages], comments=comments)

    return api
