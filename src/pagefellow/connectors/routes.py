"""The /api routes for connectors (`pagefellow.connectors`): the list, running a block once, and /api/live, the
WebSocket open pages watch their live blocks over (`pagefellow.connectors.live` runs each block once for all)."""

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import TypeAdapter, ValidationError

from pagefellow.api import same_origin
from pagefellow.connectors import ConfigError, ConnectorError, schemas
from pagefellow.connectors.live import LiveRuns, Update
from pagefellow.context import Context
from pagefellow.views import Panel

log = logging.getLogger(__name__)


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
                # In a thread, as looking a page up may wait for a move under way (`PageStore.get`).
                if self.allow and (refused := await asyncio.to_thread(self.allow, name, source, page)):
                    return self._post(block, schemas.ConnectorProblem(message=refused))
                try:
                    source = await asyncio.to_thread(self.live.placed, name, source, page)  # the pages it names, as they are now
                except ConfigError as error:
                    return self._post(block, schemas.ConnectorProblem(message=error.message, problems=error.problems))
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


def router(hub: Context) -> APIRouter:
    api = APIRouter()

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
            source = await asyncio.to_thread(hub.live.placed, name, run.source, run.page)  # may wait for a move under way
            return await hub.connectors[name].first(source)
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

    return api
