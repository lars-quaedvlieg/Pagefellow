"""Builds the web app from its parts: the API, live updates, the MCP server and the frontend."""

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI

from pagefellow import api, content_folder, environment, frontend, mcp_server
from pagefellow.agents import Agents
from pagefellow.agents.config import AgentsConfig
from pagefellow.agents.runs import AgentRuns
from pagefellow.brand import NAME
from pagefellow.comments import CommentStore
from pagefellow.comments import routes as comments_routes
from pagefellow.connectors import Connector, discover
from pagefellow.connectors import routes as connectors_routes
from pagefellow.connectors.live import LiveRuns
from pagefellow.connectors.places import relocating
from pagefellow.connectors.scripts import ScriptConnectors
from pagefellow.context import Context
from pagefellow.etags import ETags
from pagefellow.events import CONNECTORS_CHANGED, ContentWatcher
from pagefellow.files import FileStore
from pagefellow.files import routes as files_routes
from pagefellow.front_door import FrontDoor, OtherSites
from pagefellow.history import Author, History
from pagefellow.history import routes as history_routes
from pagefellow.history.versions import PageVersions
from pagefellow.link_titles import LinkTitles
from pagefellow.notifications import Notifications
from pagefellow.notifications.config import NotificationsConfig
from pagefellow.notifications.push import WebPush
from pagefellow.offline import routes as offline_routes
from pagefellow.pages import PageStore
from pagefellow.recordings import Recordings
from pagefellow.recordings.config import RecordingsConfig
from pagefellow.recordings.recorder import Recorder
from pagefellow.recordings.store import RecordingStore
from pagefellow.sharing import Shares
from pagefellow.sharing import routes as sharing_routes
from pagefellow.sharing.guest_list import GuestList
from pagefellow.sharing.guests import guest_app
from pagefellow.signin import SignIn
from pagefellow.signin.config import from_environment as signin_from_environment
from pagefellow.sources import SourceLookup, SourceStore
from pagefellow.sources import routes as sources_routes
from pagefellow.state import State
from pagefellow.state import locate as locate_state
from pagefellow.trash import keep_tidy
from pagefellow.trash import routes as trash_routes


def create_app(
    content: Path | None = None,
    web_dist: Path | None = None,
    connectors: dict[str, Connector] | None = None,
    signin: SignIn | None = None,
    agents_config: AgentsConfig | None = None,
    source_lookup: SourceLookup | None = None,
    recordings_config: RecordingsConfig | None = None,
    notifications_config: NotificationsConfig | None = None,
) -> FastAPI:
    """Pagefellow, for the person (and agents on this machine). With a sign-in (`signin`, else from the
    environment: `PAGEFELLOW_SIGNIN`; `pagefellow.signin`), `app.state.front_door` is the app for the port its traffic
    comes in on: the person gets this one, guests the routes of what's shared with them
    (`pagefellow.front_door`, `pagefellow.sharing.guests`), and the sign-in is kept told of the people the shares name
    (`pagefellow.sharing.guest_list`). Comments can ask @agent where Pagefellow
    is set up for it (`agents_config`, else from the environment: `PAGEFELLOW_AGENTS`; `pagefellow.agents`), and the
    person can record where it has speech models (`recordings_config`, else `PAGEFELLOW_SPEECH`; `pagefellow.recordings`),
    and their devices get notifications where it has a key for them (`notifications_config`, else `PAGEFELLOW_PUSH_KEY`;
    `pagefellow.notifications`).
    The pages are in `content`, else `PAGEFELLOW_CONTENT` (`pagefellow.content_folder`); what isn't content in
    `PAGEFELLOW_STATE`, else beside them (`pagefellow.state`); the built app in `web_dist`, else
    `PAGEFELLOW_WEB_DIST` (`pagefellow.environment`)."""
    # The MCP SDK logs everything from INFO up: not httpx2's line for each request (a sign-in may ask
    # its service every minute; link titles would put the links people paste in the log).
    logging.getLogger("httpx2").setLevel(logging.WARNING)
    logging.getLogger("watchfiles").setLevel(logging.WARNING)  # nor "3 changes detected" each time a file changes
    content = content or content_folder.locate()
    state_folder = locate_state(content)
    watcher = ContentWatcher(content, state_folder)
    history = History.of(content)
    store = PageStore(content, history)
    comments = CommentStore(store)
    store.observers.append(comments)  # comments follow their page's text, and move and go with it
    live = LiveRuns(discover() if connectors is None else connectors)
    live.where = store.where_now  # a block's page (`PagePath`) as it is now: from the top, after any move
    store.relocate = relocating(live.connectors)  # and a block naming a page follows it when it moves

    async def connector_changed(name: str) -> None:
        await live.reload(name)  # its blocks start over with the new code
        watcher.announce([CONNECTORS_CHANGED])  # open pages fetch the list again

    scripts = ScriptConnectors(content, live.connectors, history, changed=connector_changed)  # `.connectors/`, written by agents
    files = FileStore(store, comments)
    store.observers.append(files)  # images go when nothing links to them, and come back when something does
    state = State(content, state_folder)
    store.observers.append(state)  # starred and recent pages follow their page
    store.forward = state.forward  # a page's old address leads to where it went
    store.forward_folder = state.forward_folder  # and a folder's
    store.trash.kept = state.trash_kept  # a page's scheduled tasks wait in the trash with it, and go when it goes
    shares = Shares(state)
    signin = signin or signin_from_environment()
    guest_list = GuestList(signin, shares.people)
    sources = SourceStore(store)
    lookup = source_lookup or SourceLookup()
    agents_config = agents_config or AgentsConfig.from_environment()
    me = Author(history.person if history else "You", agent=False)
    agents = AgentRuns(agents_config, state, comments, store, shares, watcher.announce, me) if agents_config else Agents()
    recordings_config = recordings_config or RecordingsConfig.from_environment()
    recordings = (
        Recorder(recordings_config, RecordingStore(content), store, shares, me, watcher.announce, comments, agents)
        if recordings_config
        else Recordings()
    )
    notifications_config = notifications_config or NotificationsConfig.from_environment()
    notifications = WebPush(notifications_config, state, comments, store, agents, watcher) if notifications_config else Notifications()
    mcp = mcp_server.build(store, comments, files, live.connectors, scripts, sources, lookup, agents)
    mcp_app = mcp.streamable_http_app(streamable_http_path="/api/mcp")  # refuses non-localhost Hosts

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        await asyncio.to_thread(store.index.refresh)  # built now, not by the first page someone opens
        watcher.start()
        agents.start()
        recordings.start()
        notifications.start()
        await scripts.start()
        guest_list.start()
        tidying = asyncio.create_task(keep_tidy(store.trash))  # what's been in the trash a week goes for good
        async with mcp.session_manager.run():
            yield
        tidying.cancel()
        await guest_list.stop()
        await recordings.stop_working()
        await notifications.stop_working()
        await agents.stop_working()  # the agents go on in units of their own, picked up again at start
        await scripts.stop()
        await live.stop()
        await watcher.stop()
        if store.history:
            store.history.commit()  # don't keep the last edits out of the history

    app = FastAPI(
        title=NAME,
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
        lifespan=lifespan,
        exception_handlers=api.ERROR_HANDLERS,
    )
    hub = Context(
        store=store,
        comments=comments,
        files=files,
        state=state,
        versions=PageVersions(store),
        me=me,
        connectors=live.connectors,
        live=live,
        watcher=watcher,
        info=environment.current(),
        link_titles=LinkTitles(),
        signin=signin,
        agents=agents,
        recordings=recordings,
        notifications=notifications,
        sources=sources,
        lookup=lookup,
    )
    app.add_middleware(ETags)
    app.add_middleware(OtherSites)  # other sites' pages, in the person's browser, change nothing (`pagefellow.front_door`)
    app.router.routes.extend(mcp_app.routes)  # /api/mcp, for agents on this machine: before the API's catch-all
    agents.mount(app)  # before it too
    recordings.mount(app)
    notifications.mount(app)  # the person's alone: the guests' app never gets it
    # Each feature's routes (its folder's `routes.py`), then the core's, which end in the catch-all for unknown paths.
    app.include_router(sharing_routes.router(hub, shares, guest_list), prefix="/api")
    for feature in (trash_routes, comments_routes, offline_routes, history_routes, files_routes, sources_routes, connectors_routes):
        app.include_router(feature.router(hub), prefix="/api")
    app.include_router(api.router(hub), prefix="/api")
    app.include_router(files_routes.files_router(hub))  # /.files/…: before the frontend, which takes every other path
    dist = web_dist or environment.web_dist()
    frontend.mount(app, dist)  # after the API: it catches every other path
    app.state.recordings = recordings
    app.state.agents = agents
    app.state.front_door = FrontDoor(app, guest_app(hub, shares, dist), signin) if signin.on else None
    return app
