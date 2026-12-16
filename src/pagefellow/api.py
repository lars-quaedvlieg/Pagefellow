"""The core /api routes, and what every feature's routes share: reading a body within a limit, checking a
browser's origin, and what the stores' refusals mean over HTTP. Routes stay thin: ask the store or a
connector, return what it gives; the schemas and `views` decide what goes out. Each feature's routes are in
its own folder (`comments/routes.py`, `sources/routes.py`, …)."""

import asyncio
import logging
from collections.abc import AsyncIterable, Callable, Coroutine
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from fastapi.sse import EventSourceResponse
from starlette.requests import HTTPConnection

from pagefellow import schemas
from pagefellow.agents import CHANGED as AGENT_CHANGED
from pagefellow.agents import NotAnAnswer
from pagefellow.comments import (
    AmbiguousQuote,
    InvalidId,
    NotASuggestion,
    QuoteNotFound,
    SuggestionOutdated,
    ThreadNotFound,
    UnknownParent,
)
from pagefellow.context import Context
from pagefellow.files import FileNotFound, FileTooBig, NotAnImage
from pagefellow.history.versions import VersionNotFound
from pagefellow.pages import AlreadyExists, EditConflict, InvalidPath, PageNotFound
from pagefellow.sharing import InvalidEmail
from pagefellow.sources import AlreadyThere, InvalidSource, LookupFailed, SourceNotFound
from pagefellow.trash import NotInTrash
from pagefellow.trash.schemas import Trashed

log = logging.getLogger(__name__)


def router(hub: Context) -> APIRouter:
    """The core's routes: the person, pages, folders, starred and recent pages, search and what changed. Each
    feature adds its own (`<feature>/routes.py`, included by `app.create_app`); this router goes last, as it ends
    in the catch-all."""
    api = APIRouter()

    @api.get("/me", response_model=schemas.Me)
    def me():
        return schemas.Me(
            guest=False,
            email=None,
            signin=hub.signin.name or None,
            agents=hub.agents.on,
            recordings=hub.recordings.on,
            notifications=hub.notifications.key,
        )

    @api.get("/info", response_model=schemas.Info)
    def info():
        return hub.info

    @api.get("/tree", response_model=schemas.Folder)
    def tree():
        return hub.store.index.tree()

    @api.get("/pages/{path:path}", response_model=schemas.Page)
    def page(path: str):
        return hub.store.get(path)

    @api.post("/pages", response_model=schemas.Page, status_code=201)
    def create_page(new: schemas.NewPage):
        return hub.store.create(new.path, new.content)

    @api.put("/pages/{path:path}", response_model=schemas.Page, responses={409: {"model": schemas.EditConflict}})
    def save_page(path: str, edit: schemas.PageEdit):
        return hub.store.save(path, edit.content, base=edit.base)

    @api.patch("/pages/{path:path}", status_code=204)
    def move_page(path: str, move: schemas.Move):
        hub.store.move(path, move.to)

    @api.delete("/pages/{path:path}", response_model=Trashed)
    def delete_page(path: str):
        """Into the trash, where it waits a week."""
        return Trashed.of(hub.store.delete(path, by=hub.me), hub.state.tasks_in_trash())

    @api.patch("/folders/{path:path}", status_code=204)
    def move_folder(path: str, move: schemas.Move):
        hub.store.move_folder(path, move.to)

    @api.delete("/folders/{path:path}", response_model=Trashed)
    def delete_folder(path: str):
        """Into the trash with everything in it, where it waits a week."""
        return Trashed.of(hub.store.delete_folder(path, by=hub.me), hub.state.tasks_in_trash())

    @api.put("/page-lock", response_model=schemas.Page)
    def lock_page(page: str, lock: schemas.Lock):
        """Locks a page for agents (they may read it, not change it), or unlocks it."""
        return hub.store.lock(page, lock.locked, by=hub.me)

    @api.post("/page-address", response_model=schemas.Page)
    def follow_title(page: str):
        """The page's address follows its title (the editor asks once the title is done being
        typed); its old address still leads to it. Returns the page, where it is now."""
        return hub.store.follow_title(page, by=hub.me)

    @api.patch("/folder-settings", status_code=204)
    def change_folder(folder: str, change: schemas.FolderChange):
        """How a folder ("" for the top) shows: the order of what's in it, whether it's a space."""
        hub.store.arrange(folder, order=change.order, space=change.space)

    # The person's starred and recently opened pages (shared by their devices).

    def existing(paths: list[str], limit: int | None = None) -> list[schemas.PageLink]:
        pages = {page.path: page for page in hub.store.index.pages()}
        return [schemas.PageLink(path=path, title=pages[path].title, icon=pages[path].icon) for path in paths if path in pages][:limit]

    @api.get("/starred", response_model=list[schemas.PageLink])
    def starred():
        return existing(hub.state.starred())

    @api.put("/starred/{path:path}", status_code=204)
    def star(path: str):
        hub.state.star(hub.store.get(path).path)

    @api.delete("/starred/{path:path}", status_code=204)
    def unstar(path: str):
        hub.state.star(path, False)

    @api.get("/recent", response_model=list[schemas.PageLink])
    def recent(limit: int = 10):
        return existing(hub.state.recent(), limit)

    @api.post("/recent/{path:path}", status_code=204)
    def visited(path: str):
        hub.state.visited(hub.store.get(path).path)

    # Signing in again: the app, offline for a while, comes back through the sign-in.

    @api.get("/signin", include_in_schema=False)
    def signin(next: str = "/"):  # noqa: A002  # the address says ?next=
        """The sign-in signs the person in on the way here (the app, run offline, can't): back to where they were."""
        return RedirectResponse(next if next.startswith("/") and not next.startswith("//") else "/", status_code=303)

    @api.get("/link-title", response_model=schemas.LinkTitle)
    async def link_title(url: str):
        """The title of a web page, for a link pasted into a page (null: none, or it can't be reached)."""
        return schemas.LinkTitle(title=await hub.link_titles.title(url))

    @api.get("/search", response_model=list[schemas.SearchHit])
    def search(q: str):
        return hub.store.index.search(q)

    @api.get("/events", response_class=EventSourceResponse)
    async def events() -> AsyncIterable[schemas.ContentChange]:
        async for news in hub.watcher.subscribe():
            asks = await asyncio.to_thread(hub.agents.moved_on, news)
            yield schemas.ContentChange(paths=[name for name in news if not name.startswith(AGENT_CHANGED)], asks=asks)

    # Last, so an unknown API path is a 404 instead of falling through to the frontend.
    @api.get("/{rest:path}", include_in_schema=False)
    def unknown(rest: str):
        raise HTTPException(404, "Unknown API path")

    return api


async def body_within(request: Request, limit: int) -> bytes:
    """The request's body, refused (FileTooBig) as soon as it's longer than `limit`."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise FileTooBig
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise FileTooBig
        chunks.append(chunk)
    return b"".join(chunks)


def same_origin(asked: HTTPConnection) -> bool:
    """A browser asking from a page of this hub, not from another site (which would otherwise read the
    blocks, or send a recording, with the person's cookies). Programs that send no Origin are let in."""
    origin = asked.headers.get("origin")
    if origin is None or urlsplit(origin).netloc == asked.headers.get("host"):
        return True
    log.warning("refused a connection from %s (host %s)", origin, asked.headers.get("host"))
    return False


# What FastAPI takes as an exception's handler (and keys a table of them by: an exception or a status code).
Handler = Callable[[Request, Any], Coroutine[Any, Any, Response]]
Handlers = dict[int | type[Exception], Handler]


def refuse(status: int) -> Handler:
    async def handler(_: Request, error: Exception) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, status_code=status)

    return handler


async def _conflict(_: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, EditConflict)
    current = schemas.Page.model_validate(error.current, from_attributes=True)
    return JSONResponse(schemas.EditConflict(detail=current).model_dump(), status_code=409)


# What the stores' refusals mean over HTTP, so routes don't each translate them.
ERROR_HANDLERS: Handlers = {
    PageNotFound: refuse(404),
    NotInTrash: refuse(404),
    ThreadNotFound: refuse(404),
    UnknownParent: refuse(422),
    NotAnAnswer: refuse(422),
    VersionNotFound: refuse(404),
    FileNotFound: refuse(404),
    FileTooBig: refuse(413),
    NotAnImage: refuse(415),
    QuoteNotFound: refuse(422),
    InvalidEmail: refuse(422),
    AmbiguousQuote: refuse(422),
    NotASuggestion: refuse(409),
    SuggestionOutdated: refuse(409),
    InvalidPath: refuse(422),
    AlreadyExists: refuse(409),
    InvalidId: refuse(422),
    SourceNotFound: refuse(404),
    AlreadyThere: refuse(409),
    InvalidSource: refuse(422),
    LookupFailed: refuse(422),
    EditConflict: _conflict,
}
