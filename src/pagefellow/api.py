"""The /api routes. They stay thin: ask the store or a connector, return what it
gives; `schemas` and `views` decide what goes out."""

import asyncio
import contextlib
import hashlib
import logging
import re
from collections.abc import AsyncIterable, Callable, Coroutine
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.sse import EventSourceResponse
from pydantic import TypeAdapter, ValidationError
from starlette.requests import HTTPConnection

from pagefellow import schemas
from pagefellow.agents import CHANGED as AGENT_CHANGED
from pagefellow.agents import Agents, NotAnAnswer
from pagefellow.anchors import Anchor
from pagefellow.comments import (
    AmbiguousQuote,
    CommentStore,
    InvalidId,
    NotASuggestion,
    QuoteNotFound,
    SuggestionOutdated,
    Thread,
    ThreadNotFound,
    UnknownParent,
    new_id,
)
from pagefellow.connectors import ConfigError, Connector, ConnectorError
from pagefellow.events import ContentWatcher
from pagefellow.files import MAX_BYTES, OTHER, TEXT, FileNotFound, FileStore, FileTooBig, NotAnImage, links_in
from pagefellow.guest_list import GuestList
from pagefellow.history import Author
from pagefellow.link_titles import LinkTitles
from pagefellow.live import LiveRuns, Update
from pagefellow.notifications import Notifications
from pagefellow.pages import AlreadyExists, EditConflict, InvalidPath, PageNotFound, PageStore
from pagefellow.recordings import Recordings
from pagefellow.sharing import InvalidEmail, Settings, Share, Shares, blocks_of
from pagefellow.signin import SignIn
from pagefellow.sources import AlreadyThere, InvalidSource, LookupFailed, SourceLookup, SourceNotFound, SourceStore
from pagefellow.state import State
from pagefellow.trash import NotInTrash
from pagefellow.versions import PageVersions, VersionNotFound
from pagefellow.views import Panel


@dataclass(frozen=True)
class Context:
    """What the routes work with."""

    store: PageStore
    comments: CommentStore
    files: FileStore
    state: State
    versions: PageVersions
    me: Author  # who writes from the browser
    connectors: dict[str, Connector]
    live: LiveRuns
    watcher: ContentWatcher
    info: schemas.Info
    link_titles: LinkTitles
    signin: SignIn
    agents: Agents
    recordings: Recordings
    notifications: Notifications
    sources: SourceStore
    lookup: SourceLookup


log = logging.getLogger(__name__)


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


def library_view(hub: Context, visible: Callable[[str], bool] | None = None) -> schemas.Library:
    """The sources and which pages cite them; for a guest (`visible`: the pages they may see), only
    the sources those pages cite, and only those pages."""
    cited = {key: [page for page in pages if visible is None or visible(page)] for key, pages in hub.store.index.cited().items()}
    cited = {key: pages for key, pages in cited.items() if pages}
    sources = [source for source in hub.sources.all() if visible is None or source["id"] in cited]
    return schemas.Library(sources=[schemas.Source.model_validate(source) for source in sources], cited=cited)


def csl(source: schemas.Source) -> dict:
    return source.model_dump(by_alias=True, exclude_none=True)


RESOLVED_IN_INBOX = 30  # the latest resolved threads the inbox shows too


def last_activity(thread: Thread) -> str:
    return thread.comments[-1].created if thread.comments else ""


def with_runs(threads: list[Thread], runs: dict[str, list[schemas.AgentRun]]) -> list[schemas.Thread]:
    """Threads as they go out, each with its asks of @agent (`runs`: by thread, `Agents.asked_on`)."""
    as_sent = (schemas.Thread.model_validate(thread, from_attributes=True) for thread in threads)
    return [thread.model_copy(update={"runs": runs.get(thread.id, [])}) for thread in as_sent]


SAID = 300  # characters of a linked thread's comment sent along: how it starts


class ThreadLinks:
    """Which answers threads go on from, and which threads go on from them, worked out once for an answer
    that shows many threads (the inbox): every thread and the pages' titles are read once, and where a
    moved page is now is looked up once, not again for each thread shown."""

    def __init__(self, hub: Context, every: list[tuple[str, Thread]] | None = None):
        """`every`: every thread on every page, when it's been read already."""
        self.hub = hub
        self.every = hub.comments.every_thread() if every is None else every
        self.going_on = [(page, t) for page, t in self.every if t.origin]  # the threads that go on from an answer
        self._found = {(page, t.id): t for page, t in self.every} if self.going_on else {}
        self._titles = {p.path: p.title for p in [*hub.store.index.pages(), *hub.store.unwritten()]} if self.going_on else {}
        self._now: dict[str, str] = {}

    def now(self, path: str) -> str:
        """Where a page is now (an old address: where it moved)."""
        if path not in self._now:
            try:
                self._now[path] = self.hub.store.get(path).path
            except PageNotFound:
                self._now[path] = path
        return self._now[path]

    def add(self, page: str, threads: list[schemas.Thread]) -> list[schemas.Thread]:
        """Threads (on `page`) with the answer each goes on from — where it is now, its page's title, how it
        starts, what it ran with — and the threads that go on from their answers."""
        if not self.going_on:
            return threads
        out = []
        for thread in threads:
            origin = thread.origin
            if origin:
                where = self.now(origin.page)
                source = self._found.get((where, origin.thread))
                answer = next((c for c in source.comments if c.id == origin.comment), None) if source else None
                ran = self.hub.agents.ran_with(origin.run)
                said = answer.body[:SAID] if answer else None
                origin = origin.model_copy(
                    update={"page": where, "title": self._titles.get(where), "said": said, **(ran.model_dump() if ran else {})}
                )
            continued = [
                schemas.Continuation(
                    comment=t.origin.comment, page=p, title=self._titles.get(p, p), thread=t.id, said=t.comments[0].body[:SAID]
                )
                for p, t in self.going_on
                if t.origin and t.origin.thread == thread.id and self.now(t.origin.page) == page
            ]
            out.append(thread.model_copy(update={"origin": origin, "continued": continued}))
        return out


def with_links(
    hub: Context, page: str, threads: list[schemas.Thread], every: list[tuple[str, Thread]] | None = None
) -> list[schemas.Thread]:
    """Threads (on `page`) with where they go on from and what goes on from them (`ThreadLinks.add`)."""
    return ThreadLinks(hub, every).add(page, threads)


def router(hub: Context, shares: Shares, guest_list: GuestList) -> APIRouter:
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

    # Sharing: folders ("" is the top) and pages shared with guests, and what guests may do there.

    def page_titles() -> dict[str, str]:
        return {page.path: page.title for page in hub.store.index.pages()}

    def shared(share: Share, titles: dict[str, str] | None = None) -> schemas.Shared:
        """How a share shows; `titles`: the pages', when they've been read already (all the shares)."""
        titles = page_titles() if titles is None else titles
        title = titles.get(share.path) if share.kind == "page" else titles.get(f"{share.path}/index" if share.path else "index")
        settings = share.settings
        return schemas.Shared(
            kind=share.kind,
            path=share.path,
            title=title or share.path.rpartition("/")[2] or "Everything",
            people=list(share.people),
            visits=share.visits,
            waiting=guest_list.waiting(share.people),
            created=share.created,
            comments=settings.comments,
            live=list(settings.live) if settings.live is not None else None,
            see_comments=settings.see_comments,
            see_editors=settings.see_editors,
            edit=settings.edit,
            agent=settings.agent,
            add_pages=settings.add_pages,
            resolve=settings.resolve,
        )

    def target(kind: Literal["folder", "page"], path: str) -> str:
        """The folder or page to share, as it's called (refused if it isn't there)."""
        if kind == "page":
            return hub.store.get(path).path
        if path and not any(page.path.startswith(f"{path}/") for page in hub.store.index.pages()):
            raise PageNotFound(path)
        return path

    @api.get("/shares", response_model=list[schemas.Shared])
    def all_shares():
        titles = page_titles()  # once, not again for each share
        return [shared(share, titles) for share in shares.all()]

    @api.put("/shares", response_model=schemas.Shared)
    async def share(kind: Literal["folder", "page"], path: str, change: schemas.ShareChange):
        settings = Settings(
            comments=change.comments,
            live=tuple(change.live) if change.live is not None else None,
            see_comments=change.see_comments,
            see_editors=change.see_editors,
            edit=change.edit,
            agent=change.agent,
            add_pages=change.add_pages,
            resolve=change.resolve,
        )
        made = await asyncio.to_thread(lambda: shares.share(kind, target(kind, path), change.people, settings))
        await guest_list.changed()  # the sign-in lets them in (or `waiting` says it doesn't yet)
        return await asyncio.to_thread(shared, made)

    @api.delete("/shares", status_code=204)
    async def unshare(kind: Literal["folder", "page"], path: str):
        await asyncio.to_thread(shares.unshare, kind, path)
        await guest_list.changed()

    @api.get("/shares/blocks", response_model=list[str])
    def live_blocks(kind: Literal["folder", "page"], path: str):
        """The connectors the pages of a folder (or a page) use: what guests would see live."""
        pages = [p.path for p in hub.store.index.pages() if Share(kind, path, Settings(), (), "").covers(p.path)]
        return sorted({lang for page in pages for lang, _ in blocks_of(hub.store.get(page).content) if lang in hub.connectors})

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

    @api.delete("/pages/{path:path}", response_model=schemas.Trashed)
    def delete_page(path: str):
        """Into the trash, where it waits a week."""
        return hub.store.delete(path, by=hub.me)

    @api.patch("/folders/{path:path}", status_code=204)
    def move_folder(path: str, move: schemas.Move):
        hub.store.move_folder(path, move.to)

    @api.delete("/folders/{path:path}", response_model=schemas.Trashed)
    def delete_folder(path: str):
        """Into the trash with everything in it, where it waits a week."""
        return hub.store.delete_folder(path, by=hub.me)

    @api.get("/trash", response_model=list[schemas.Trashed])
    def trash():
        """What's in the trash, newest first."""
        return hub.store.trash.items()

    @api.post("/trash/{id_}/restore", response_model=schemas.Restored)
    def restore(id_: str):
        return schemas.Restored(path=hub.store.restore(id_, by=hub.me))

    @api.delete("/trash/{id_}", status_code=204)
    def delete_for_good(id_: str):
        hub.store.trash.purge(id_, by=hub.me)

    @api.delete("/trash", status_code=204)
    def empty_trash():
        hub.store.trash.empty(by=hub.me)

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

    # Comments: the page is a query parameter (its path has slashes of its own).

    @api.get("/comments", response_model=list[schemas.Thread])
    def comments(page: str):
        threads = hub.comments.threads(page)
        path = hub.store.get(page).path
        return with_links(hub, path, with_runs(threads, hub.agents.asked_on(path)))

    # The inbox: every thread on every page in one place (the open ones, and the latest resolved),
    # with up to when the person read each, so what came since shows as new. The person's only.

    @api.get("/inbox", response_model=list[schemas.InboxThread])
    def inbox():
        every = found = hub.comments.every_thread()
        # By their last comment; a tie (comments' times are to the second) goes to the one made later.
        resolved = sorted(((last_activity(t), page, t.id) for page, t in found if t.resolved), key=lambda r: r[0])
        shown = {(page, id_) for _, page, id_ in resolved[-RESOLVED_IN_INBOX:]}
        found = [(page, t) for page, t in found if not t.resolved or (page, t.id) in shown]
        reads = hub.state.reads()
        pages = {page.path: page for page in hub.store.index.pages()}
        blank = {page.path: page.title for page in hub.store.unwritten()}  # folders' pages nobody wrote yet
        runs = {path: hub.agents.asked_on(path) for path in {page for page, _ in found}}
        links = ThreadLinks(hub, every)  # once for all of them
        threads = [(page, links.add(page, with_runs([thread], runs[page]))[0]) for page, thread in found]
        return [
            schemas.InboxThread(
                page=page,
                title=pages[page].title if page in pages else blank.get(page, page),
                icon=pages[page].icon if page in pages else None,
                read=reads.get((page, thread.id)),
                version=hashlib.sha256(thread.model_dump_json().encode()).hexdigest()[:16],
                thread=thread,
            )
            for page, thread in threads
        ]

    @api.post("/inbox", response_model=list[schemas.InboxThread])
    def inbox_since(held: schemas.InboxHeld):
        """The same, for a device that has some of it: a thread it has as it is now is only named, by its
        version. The app asks after every change, and a long thread weighs more than the rest together."""
        versions = set(held.versions)
        return [item.model_copy(update={"thread": None}) if item.version in versions else item for item in inbox()]

    @api.put("/inbox/read", status_code=204)
    def read_thread(read: schemas.ThreadRead):
        page = hub.store.get(read.page).path  # the page must be there (an old address: where it is now)
        hub.state.read(page, read.thread, read.up_to)

    # A comment asking @agent may say what the agent runs with (`agent`); else the thread's last ask's, or the defaults.

    @api.post("/comments", response_model=schemas.Thread, status_code=201)
    def start_thread(page: str, new: schemas.NewThread):
        anchor = Anchor(**new.anchor.model_dump()) if new.anchor else None
        comment = new.comment or new_id()
        # Going on from an agent's answer in another thread: its asks fork that answer's conversation.
        origin = hub.agents.origin_of(new.origin.page, new.origin.thread, new.origin.comment) if new.origin else None
        with hub.agents.asking_with(comment, new.agent):
            return hub.comments.start(page, new.body, hub.me, anchor, new.id, comment, origin)

    @api.post("/comments/{thread}/replies", response_model=schemas.Thread, status_code=201)
    def reply(page: str, thread: str, reply: schemas.Reply):
        comment = reply.id or new_id()
        with hub.agents.asking_with(comment, reply.agent):
            return hub.comments.reply(page, thread, reply.body, hub.me, comment, reply.parent)

    @api.patch("/comments/{thread}", response_model=schemas.Thread)
    def change_thread(page: str, thread: str, change: schemas.ThreadChange):
        return hub.comments.set_resolved(page, thread, change.resolved)

    @api.post("/comments/{thread}/accept", response_model=schemas.Thread)
    def accept_suggestion(page: str, thread: str):
        """Puts a suggestion's text into the page (as its suggester's change) and resolves it."""
        decided = hub.comments.decide(page, thread, True, hub.me)
        hub.store.follow_title(page, by=hub.me)  # it may have changed the title
        return decided

    @api.post("/comments/{thread}/reject", response_model=schemas.Thread)
    def reject_suggestion(page: str, thread: str):
        return hub.comments.decide(page, thread, False, hub.me)

    @api.delete("/comments/{thread}", status_code=204)
    def delete_thread(page: str, thread: str):
        hub.comments.delete(page, thread)

    @api.delete("/comments/{thread}/{comment}", status_code=204)
    def delete_comment(page: str, thread: str, comment: str):
        hub.comments.delete(page, thread, comment)

    # Offline: what a device keeps, as it is now (it fetches what changed), and signing in again.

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
        return schemas.OfflinePages(pages=[schemas.Page.model_validate(p, from_attributes=True) for p in pages], comments=comments)

    @api.get("/signin", include_in_schema=False)
    def signin(next: str = "/"):  # noqa: A002  # the address says ?next=
        """The sign-in signs the person in on the way here (the app, run offline, can't): back to where they were."""
        return RedirectResponse(next if next.startswith("/") and not next.startswith("//") else "/", status_code=303)

    # A page's versions (the page is a query parameter, as for comments).

    @api.get("/history", response_model=schemas.PageHistory)
    def page_history(page: str):
        listed = hub.versions.list(page)
        restore = f"Restore {page.removesuffix('/index')}"
        return schemas.PageHistory(
            versions=[
                schemas.Version(
                    id=v.id,
                    at=v.at,
                    author=schemas.Author(name=v.author.name, agent=v.author.agent, guest=v.author.guest),
                    change=v.change,
                    moved_from=v.moved_from and v.moved_from.removesuffix(".md"),
                    restored=any(line.startswith(restore) for line in v.message.splitlines()),
                )
                for v in listed.versions
            ],
            pending=listed.pending,
        )

    @api.get("/history/{version}", response_model=schemas.VersionText)
    def version_text(page: str, version: str, against: str | None = None):
        """A version's text and the one before it, or `against` another version (to compare any two)."""
        return hub.versions.text(page, version, against)

    @api.post("/history/{version}/restore", response_model=schemas.Page)
    def restore_version(page: str, version: str):
        return hub.versions.restore(page, version)

    @api.post("/files", response_model=schemas.StoredFile, status_code=201)
    async def add_file(request: Request, name: str, any_file: bool = False):
        """An image for a page — or with `any_file`, any file (`/file`) — (the request's body is the
        file; `name` is what it was called)."""
        data = await body_within(request, MAX_BYTES)
        stored = await asyncio.to_thread(hub.files.add, data, name, any_file=any_file)
        return schemas.StoredFile(name=stored.name, url=stored.url)

    @api.get("/link-title", response_model=schemas.LinkTitle)
    async def link_title(url: str):
        """The title of a web page, for a link pasted into a page (null: none, or it can't be reached)."""
        return schemas.LinkTitle(title=await hub.link_titles.title(url))

    @api.get("/search", response_model=list[schemas.SearchHit])
    def search(q: str):
        return hub.store.index.search(q)

    # ---- Sources (`pagefellow.sources`): the library pages cite from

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

    @api.get("/events", response_class=EventSourceResponse)
    async def events() -> AsyncIterable[schemas.ContentChange]:
        async for news in hub.watcher.subscribe():
            asks = await asyncio.to_thread(hub.agents.moved_on, news)
            yield schemas.ContentChange(paths=[name for name in news if not name.startswith(AGENT_CHANGED)], asks=asks)

    @api.get("/connectors", response_model=list[schemas.ConnectorInfo])
    def list_connectors():
        return [
            schemas.ConnectorInfo(
                name=c.name,
                title=c.title,
                description=c.description,
                refresh=c.refresh,
                live=c.live,
                config=c.schema,
            )
            for c in hub.connectors.values()
        ]

    @api.post(
        "/connectors/{name}",
        response_model=Panel,
        responses={422: {"model": schemas.ConnectorFailure}, 502: {"model": schemas.ConnectorFailure}},
    )
    async def run_connector(name: str, run: schemas.ConnectorRun):
        """Runs a block once (a live one: its first data). Pages watch blocks over /api/live instead."""
        if name not in hub.connectors:
            raise HTTPException(404, f"No connector '{name}'")
        try:
            return await hub.connectors[name].first(run.source)
        except ConfigError as error:
            raise HTTPException(422, schemas.ConnectorProblem(message=error.message, problems=error.problems).model_dump()) from None
        except ConnectorError as error:
            raise HTTPException(502, schemas.ConnectorProblem(message=str(error)).model_dump()) from None

    @api.websocket("/live")
    async def live(socket: WebSocket):
        """Live blocks: the page says which blocks it shows (`Watch`, `Unwatch`, `Rerun`); Pagefellow
        sends each one's updates as they come (`LiveUpdate`). One connection for all of a page's blocks."""
        if not same_origin(socket):
            return await socket.close(code=1008)
        await socket.accept()
        await LiveSession(hub.live, socket).serve()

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


# An SVG opened by itself is a document that could run scripts: here it can't.
SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"
FILE_POLICY = "default-src 'none'; sandbox"  # text, or a file to download: nothing in it runs, whatever it is

_HOST = re.compile(r"[A-Za-z0-9.-]+(:[0-9]+)?")


def explainer_policy(host: str | None) -> str:
    """An explainer (an agent's HTML page, `explainers.md`) runs its scripts sandboxed: in an origin of
    its own, so it can't read Pagefellow's cookies, storage or pages, or call the API as the person; and it
    fetches nothing, so all it knows is what's in it. It loads Pagefellow's kit and files, nothing else."""
    own = f"{host}/assets/kit/", f"{host}/.files/"  # host sources take the page's scheme
    kit, files = own if host and _HOST.fullmatch(host) else ("", "")
    return "; ".join(
        (
            "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",  # links open in a tab of their own
            "default-src 'none'",
            f"script-src 'unsafe-inline' {kit}",
            f"style-src 'unsafe-inline' {kit}",
            f"font-src data: {kit}",
            f"img-src data: blob: {kit} {files}",
            f"media-src data: blob: {files}",
            "worker-src blob:",
            "form-action 'none'",
            "base-uri 'none'",
            "frame-ancestors 'self'",  # in Pagefellow's pages only
        )
    )


def files_router(hub: Context) -> APIRouter:
    """The images pages show, at /.files/<name> (outside /api: pages link to them)."""
    files = APIRouter()

    @files.api_route("/.files/{name}", methods=["GET", "HEAD"], include_in_schema=False)  # HEAD: a file's size and type
    def file(name: str, request: Request):
        return files_response(hub, name, request.headers.get("host"))

    return files


def files_response(hub: Context, name: str, host: str | None) -> Response:
    """A file the pages show (`/.files/<name>`), with the headers that keep it just an image, an
    explainer in its sandbox (`host`: Pagefellow's, as the browser asked for it), text, or a download."""
    stored, found = hub.files.read(name)  # a deleted one from the history (an undo may bring its link back)
    # Kept for good, but only by the browser: a cache in between (Cloudflare's) would give it to anyone signed in.
    headers = {"Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"}
    if stored.media_type == "image/svg+xml":
        headers["Content-Security-Policy"] = SVG_POLICY
    if stored.media_type == "text/html":
        headers["Content-Security-Policy"] = explainer_policy(host)
    if stored.media_type in (TEXT, OTHER):
        headers["Content-Security-Policy"] = FILE_POLICY
    if stored.media_type == OTHER:
        headers["Content-Disposition"] = f'attachment; filename="{stored.name}"'  # a name Pagefellow made: no quotes in it
    if isinstance(found, bytes):
        return Response(found, media_type=stored.media_type, headers=headers)
    return FileResponse(found, media_type=stored.media_type, headers=headers)


def same_origin(asked: HTTPConnection) -> bool:
    """A browser asking from a page of this hub, not from another site (which would otherwise read the
    blocks, or send a recording, with the person's cookies). Programs that send no Origin are let in."""
    origin = asked.headers.get("origin")
    if origin is None or urlsplit(origin).netloc == asked.headers.get("host"):
        return True
    log.warning("refused a connection from %s (host %s)", origin, asked.headers.get("host"))
    return False


class LiveSession:
    """One browser tab's live connection: the blocks it watches, and their newest updates to send."""

    requests = TypeAdapter(schemas.LiveRequest)

    def __init__(self, live: LiveRuns, socket: WebSocket, allow: Callable[[str, str, str | None], str | None] | None = None):
        self.live = live
        self.socket = socket
        self.allow = allow  # (connector, config, page) → None, or why this tab may not start the block (guests)
        self.watching: dict[str, tuple[asyncio.Task, str, str]] = {}  # block → (forwarder, connector, source)
        self.outbox: dict[str, schemas.LiveUpdate] = {}  # only the newest per block: a slow tab skips, never piles up
        self.ready = asyncio.Event()

    async def serve(self) -> None:
        sender = asyncio.create_task(self._send())
        try:
            while True:
                try:
                    request = self.requests.validate_json(await self.socket.receive_text())
                except ValidationError as error:
                    log.warning("ignored a live request that doesn't fit: %s", error)
                    continue
                await self._handle(request)
        except WebSocketDisconnect:
            pass
        finally:
            sender.cancel()
            for task, _, _ in self.watching.values():
                task.cancel()

    async def _handle(self, request: schemas.Watch | schemas.Unwatch | schemas.Rerun) -> None:
        match request:
            case schemas.Watch(block=block, connector=name, source=source, page=page):
                self._unwatch(block)
                if name not in self.live.connectors:
                    return self._post(block, schemas.ConnectorProblem(message=f"No connector '{name}'"))
                if self.allow and (refused := self.allow(name, source, page)):
                    return self._post(block, schemas.ConnectorProblem(message=refused))
                self.watching[block] = (asyncio.create_task(self._forward(block, name, source)), name, source)
            case schemas.Unwatch(block=block):
                self._unwatch(block)
            case schemas.Rerun(block=block) if block in self.watching:
                _, name, source = self.watching[block]
                await self.live.refresh(name, source)

    def _unwatch(self, block: str) -> None:
        if watched := self.watching.pop(block, None):
            watched[0].cancel()
        self.outbox.pop(block, None)

    async def _forward(self, block: str, name: str, source: str) -> None:
        async for update in self.live.follow(name, source):
            self._post(block, update)

    def _post(self, block: str, update: Update | schemas.ConnectorProblem) -> None:
        if isinstance(update, schemas.ConnectorProblem):
            message = schemas.LiveUpdate(block=block, panel=None, problem=update, at=datetime.now(UTC))
        else:
            found = update.problem
            problem = schemas.ConnectorProblem(message=found.message, problems=found.problems) if found is not None else None
            message = schemas.LiveUpdate(block=block, panel=update.panel, problem=problem, at=update.at)
        self.outbox[block] = message
        self.ready.set()

    async def _send(self) -> None:
        while True:
            await self.ready.wait()
            self.ready.clear()
            outbox, self.outbox = self.outbox, {}
            for message in outbox.values():
                await self.socket.send_text(message.model_dump_json())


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
