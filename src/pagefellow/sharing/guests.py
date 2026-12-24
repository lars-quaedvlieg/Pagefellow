"""The routes guests reach: what's shared with them, and nothing else.

A guest (someone the person shared a space, folder or page with; `pagefellow.sharing`) comes in through
Pagefellow's sign-in, and `pagefellow.front_door.FrontDoor` sends them here, with their email in `request.state.guest`.
This is an app of its own with a short list of routes, each checking what's shared with that email:
a route the person's hub has and this one doesn't is simply not there for guests. No settings, no
agents, no moved or deleted pages; comments (resolving the threads they started), changes to a
page's text and new pages inside what's shared, only where a share allows them — never live blocks,
which they'd then run.

A page they can't see answers as if it weren't there.
"""

import asyncio
from collections.abc import AsyncIterable
from dataclasses import replace
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException, Request, WebSocket
from fastapi.sse import EventSourceResponse

from pagefellow import frontend, schemas
from pagefellow.agents import CHANGED as AGENT_CHANGED
from pagefellow.agents import AgentAsk, AgentChoice
from pagefellow.api import ERROR_HANDLERS, refuse, same_origin
from pagefellow.comments import Thread, new_id
from pagefellow.comments import schemas as comment_schemas
from pagefellow.comments.anchors import Anchor
from pagefellow.comments.routes import with_runs
from pagefellow.connectors import schemas as connector_schemas
from pagefellow.connectors.routes import LiveSession
from pagefellow.context import Context
from pagefellow.events import CONNECTORS_CHANGED, SOURCES_CHANGED
from pagefellow.files.routes import files_response
from pagefellow.front_door import OtherSites
from pagefellow.history import Author
from pagefellow.history import schemas as history_schemas
from pagefellow.pages import EditConflict, Page, PageNotFound
from pagefellow.sharing import Settings, Shares, blocks_of, guest_tree
from pagefellow.sources import schemas as source_schemas
from pagefellow.sources.routes import library_view


class NotShared(LookupError):
    def __init__(self, path: str):
        super().__init__(f"No page '{path}' is shared with you")


def guest_of(request: Request | WebSocket) -> str:
    return request.state.guest


def access_view(settings: Settings) -> schemas.GuestAccess:
    live = list(settings.live) if settings.live is not None else None
    return schemas.GuestAccess(
        comments=settings.comments,
        live=live,
        see_comments=settings.see_comments,
        see_editors=settings.see_editors,
        edit=settings.edit,
        agent=settings.agent,
        resolve=settings.resolve,
    )


def author(email: str) -> Author:
    return Author(email, agent=False, guest=True)


def unlinked(thread: Thread) -> Thread:
    """A thread as a guest sees it: not where it goes on from (another thread, maybe on a page not shared with them)."""
    return replace(thread, origin=None)


def model_only(agent: AgentChoice | None) -> AgentChoice | None:
    """A guest's choice for an ask: model and effort. Which of the person's MCP servers it gets isn't theirs to
    choose (they aren't shown them): the guests' default."""
    return agent.model_copy(update={"servers": None}) if agent else None


def theirs(thread: Thread, email: str) -> bool:
    """A thread the guest started."""
    first = thread.comments[0].author
    return first.guest and first.name == email


def through_a_link(hub: Context, page: str) -> bool:
    """Whether a page's file is (or would be) reached through a link (a symlink) in the content folder. A
    share covers a folder by its name, so what a link inside it leads to isn't shared: guests never go there."""
    file = hub.store.root.joinpath(*f"{page}.md".split("/"))
    return file.resolve() != file


def guest_access(hub: Context, shares: Shares, email: str, page: str) -> Settings | None:
    """What a guest may do on a page (`Shares.access`); nothing on one reached through a link."""
    return None if through_a_link(hub, page) else shares.access(email, page)


def guest_app(hub: Context, shares: Shares, web_dist: Path) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, exception_handlers={**ERROR_HANDLERS, NotShared: refuse(404)})
    app.add_middleware(OtherSites)  # a guest's cookie rides along with other sites' requests too
    hub.agents.mount(app, guests=True)
    app.include_router(router(hub, shares), prefix="/api")

    @app.api_route("/.files/{name}", methods=["GET", "HEAD"], include_in_schema=False)
    def file(name: str, request: Request):
        """An image, if a page shared with them shows it."""
        email = guest_of(request)
        if not any(guest_access(hub, shares, email, page) for page in hub.store.index.containing(f"/.files/{name}")):
            raise HTTPException(404, "Not found")
        return files_response(hub, name, request.headers.get("host"))

    frontend.mount(app, web_dist)
    return app


def router(hub: Context, shares: Shares) -> APIRouter:
    api = APIRouter()

    def shared(email: str, path: str):
        """The page, and what the guest may do there; NotShared if they can't see it (or it isn't there)."""
        try:
            page = hub.store.get(path)
        except (PageNotFound, LookupError, ValueError):  # not there, or not a page's path: the same answer, so
            raise NotShared(path) from None  # a guest can't tell which pages Pagefellow has
        access = access_on(email, page.path)
        if access is None:
            raise NotShared(path)
        return page, access

    def access_on(email: str, page: str) -> Settings | None:
        return guest_access(hub, shares, email, page)

    @api.get("/me", response_model=schemas.Me)
    def me(request: Request):
        email = guest_of(request)
        return schemas.Me(guest=True, email=email, signin=hub.signin.name or None, agents=hub.agents.on, adding_in=shares.adding_in(email))

    @api.get("/info", response_model=schemas.Info)
    def info():
        return hub.info

    @api.get("/tree", response_model=schemas.Folder)
    def tree(request: Request):
        return guest_tree(hub.store.index.tree(), shares.of(guest_of(request)))

    def page_view(found: Page, access: Settings) -> schemas.Page:
        return schemas.Page(
            path=found.path,
            title=found.title,
            locked=found.locked,
            icon=found.icon,
            content=found.content,
            version=found.version,
            access=access_view(access),
        )

    @api.get("/pages/{path:path}", response_model=schemas.Page)
    def page(path: str, request: Request):
        email = guest_of(request)
        found, access = shared(email, path)
        shares.visited(email, found.path)
        return page_view(found, access)

    def threads_seen(email: str, page: str) -> list[Thread]:
        """The threads a guest sees on a page: all of them where a share says so, else the ones they started."""
        found, access = shared(email, page)
        return [t for t in hub.comments.threads(found.path) if access.see_comments or theirs(t, email)]

    def live_blocks(markdown: str) -> list[tuple[str, str]]:
        return sorted(block for block in blocks_of(markdown) if block[0] in hub.connectors)

    @api.post("/pages", response_model=schemas.Page, status_code=201)
    def create_page(new: schemas.NewPage, request: Request):
        """A page they add inside a folder or page a share lets them add pages to: recorded as theirs,
        and shared with them as what's around it is. Not with live blocks."""
        email = guest_of(request)
        if not shares.may_add(email, new.path) or through_a_link(hub, new.path):
            raise HTTPException(403, "Adding pages isn't open to you here")
        if live_blocks(new.content):
            raise HTTPException(403, "Not made: live blocks can only be added by the page's owner")
        made = hub.store.create(new.path, new.content, by=author(email))
        return page_view(made, shares.access(email, made.path) or Settings())

    @api.put("/pages/{path:path}", response_model=schemas.Page, responses={409: {"model": schemas.EditConflict}})
    def save_page(path: str, edit: schemas.PageEdit, request: Request):
        """Their changes to a page's text, where a share lets them edit: recorded as theirs. Not a
        page locked for agents, and not its live blocks (a block in the page runs for them)."""
        email = guest_of(request)
        found, access = shared(email, path)
        if not access.edit:
            raise HTTPException(403, "Editing isn't open to you on this page")

        def checked(current: Page) -> str:
            if current.locked:
                raise HTTPException(403, "This page is locked: it can't be changed here")
            if current.version != edit.base:
                raise EditConflict(current)
            if live_blocks(edit.content) != live_blocks(current.content):
                raise HTTPException(403, "Not saved: live blocks can only be added, changed or removed by the page's owner")
            return edit.content

        return page_view(hub.store.update(found.path, checked, by=author(email)), access)

    @api.post("/page-address", response_model=schemas.Page)
    def follow_title(page: str, request: Request):
        """Where a share lets them edit, a title they changed takes the page's address along, as anyone's does."""
        email = guest_of(request)
        found, access = shared(email, page)
        if not access.edit:
            raise HTTPException(403, "Editing isn't open to you on this page")
        moved = hub.store.follow_title(found.path, by=author(email))
        return page_view(moved, shares.access(email, moved.path) or access)

    @api.post("/files", include_in_schema=False)
    def no_files():
        raise HTTPException(403, "Adding images and files isn't open to guests")

    @api.get("/sources", response_model=source_schemas.Library)
    def sources(request: Request):
        """The sources the pages shared with them cite (and only those pages, as citing them)."""
        email = guest_of(request)
        return library_view(hub, lambda page: access_on(email, page) is not None)

    @api.get("/search", response_model=list[schemas.SearchHit])
    def search(q: str, request: Request):
        email = guest_of(request)
        return [hit for hit in hub.store.index.search(q) if access_on(email, hit.path)]

    @api.get("/connectors", response_model=list[connector_schemas.ConnectorInfo])
    def connectors():
        return [
            connector_schemas.ConnectorInfo(
                name=c.name, title=c.title, description=c.description, refresh=c.refresh, live=c.live, config=c.schema
            )
            for c in hub.connectors.values()
        ]

    # Guests have no Starred or Recent of their own (the app asks for them anyway).
    @api.get("/starred", response_model=list[schemas.PageLink])
    def starred():
        return []

    @api.get("/recent", response_model=list[schemas.PageLink])
    def recent():
        return []

    @api.post("/recent/{path:path}", status_code=204)
    def visit(path: str):
        return None  # their visits are recorded when they open a page

    # Comments: their own threads, or all of them where a share says so; writing where it allows it.

    @api.get("/comments", response_model=list[comment_schemas.Thread])
    def comments(page: str, request: Request):
        email = guest_of(request)
        found, _ = shared(email, page)
        return with_runs(list(map(unlinked, threads_seen(email, found.path))), hub.agents.asked_on(found.path, seen_by=email))

    @api.post("/comments", response_model=comment_schemas.Thread, status_code=201)
    def start_thread(page: str, new: comment_schemas.NewThread, request: Request):
        email = guest_of(request)
        found, access = shared(email, page)
        if not access.comments:
            raise HTTPException(403, "Comments aren't open to you on this page")
        if new.origin:
            raise HTTPException(403, "Going on from another thread's answer is the owner's")
        # An id the app chose starts a thread once: the same id again gets that thread back. Never someone
        # else's thread, which the guest may not be allowed to see.
        if new.id and any(t.id == new.id for t in hub.comments.threads(found.path) if not theirs(t, email)):
            raise HTTPException(409, "That thread id is taken")
        anchor = Anchor(**new.anchor.model_dump()) if new.anchor else None
        comment = new.comment or new_id()
        with hub.agents.asking_with(comment, model_only(new.agent)):  # an @agent in it: what it runs with
            return unlinked(hub.comments.start(found.path, new.body, author(email), anchor, new.id, comment))

    @api.post("/comments/{thread}/replies", response_model=comment_schemas.Thread, status_code=201)
    def reply(page: str, thread: str, reply: comment_schemas.Reply, request: Request):
        email = guest_of(request)
        found, access = shared(email, page)
        if not access.comments or not any(t.id == thread for t in threads_seen(email, found.path)):
            raise HTTPException(403, "Comments aren't open to you on this page")
        comment = reply.id or new_id()
        with hub.agents.asking_with(comment, model_only(reply.agent)):
            return unlinked(hub.comments.reply(found.path, thread, reply.body, author(email), comment, reply.parent))

    @api.patch("/comments/{thread}", response_model=comment_schemas.Thread)
    def change_thread(page: str, thread: str, change: comment_schemas.ThreadChange, request: Request):
        """Where a share lets them, they resolve (and reopen) the threads they started; others' stay the person's."""
        email = guest_of(request)
        found, access = shared(email, page)
        started = any(t.id == thread and theirs(t, email) for t in hub.comments.threads(found.path))
        if not (access.comments and access.resolve and started):
            raise HTTPException(403, "Resolving isn't open to you on this thread")
        return unlinked(hub.comments.set_resolved(found.path, thread, change.resolved, by=author(email)))

    # Who edited: only where a share says so.

    def editors_shown(email: str, page: str) -> str:
        found, access = shared(email, page)
        if not access.see_editors:
            raise NotShared(page)
        return found.path

    @api.get("/history", response_model=history_schemas.PageHistory)
    def page_history(page: str, request: Request):
        listed = hub.versions.list(editors_shown(guest_of(request), page))
        return history_schemas.PageHistory(
            versions=[
                history_schemas.Version(
                    id=v.id,
                    at=v.at,
                    author=schemas.Author(name=v.author.name, agent=v.author.agent, guest=v.author.guest),
                    change=v.change,
                    moved_from=v.moved_from and v.moved_from.removesuffix(".md"),
                    restored=False,
                )
                for v in listed.versions
            ],
            pending=listed.pending,
        )

    @api.get("/history/{version}", response_model=history_schemas.VersionText)
    def version_text(page: str, version: str, request: Request, against: str | None = None):
        return hub.versions.text(editors_shown(guest_of(request), page), version, against)

    # Live: what changed among the pages they can see; blocks of those pages, as they are there.

    def told_to(email: str, news: list[str]) -> schemas.ContentChange:
        def shown(path: str) -> bool:
            if path in (CONNECTORS_CHANGED, SOURCES_CHANGED):
                return True
            return bool(access_on(email, path) or access_on(email, f"{path}/index"))

        def sees(ask: AgentAsk) -> bool:
            try:
                return any(thread.id == ask.thread for thread in threads_seen(email, ask.page))
            except NotShared:
                return False

        paths = [name for name in news if not name.startswith(AGENT_CHANGED) and shown(name)]
        return schemas.ContentChange(paths=paths, asks=[ask for ask in hub.agents.moved_on(news, seen_by=email) if sees(ask)])

    @api.get("/events", response_class=EventSourceResponse)
    async def events(request: Request) -> AsyncIterable[schemas.ContentChange]:
        email = guest_of(request)
        async for news in hub.watcher.subscribe():
            told = await asyncio.to_thread(told_to, email, news)
            if told.paths or told.asks or not news:  # no news: the first, that it's connected (`ContentWatcher.subscribe`)
                yield told

    @api.websocket("/live")
    async def live(socket: WebSocket):
        if not same_origin(socket):
            await socket.close(code=1008)
            return
        email = guest_of(socket)

        def allowed(connector: str, source: str, page: str | None) -> str | None:
            """None if the guest may start this block; else why not."""
            if page is None:
                return "Live data isn't shared"
            try:
                found, access = shared(email, page)
            except NotShared:
                return "Live data isn't shared"
            if not access.runs(connector) or (connector, source) not in blocks_of(found.content):
                return "Live data isn't shared"
            return None

        await socket.accept()
        await LiveSession(hub.live, socket, allowed).serve()

    @api.get("/{rest:path}", include_in_schema=False)
    def unknown(rest: str):
        raise HTTPException(404, "Not found")

    return api
