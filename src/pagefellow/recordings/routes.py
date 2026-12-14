"""The recordings' part of the API, the person's only: a recording's connection, what Claude made of it,
deleting one, and its sound for the pages that have it."""

import asyncio
import contextlib
import logging
from datetime import datetime
from typing import TYPE_CHECKING, Annotated

from fastapi import APIRouter, HTTPException, Query, Request, WebSocket
from fastapi.responses import FileResponse
from pydantic import TypeAdapter, ValidationError

from pagefellow.api import body_within, refuse, same_origin
from pagefellow.recordings.schemas import (
    FromApp,
    FromHub,
    RecordingFile,
    RecordingHave,
    RecordingMoved,
    RecordingStart,
    RecordingState,
    RecordingStop,
)
from pagefellow.recordings.store import FOLDER, InUse, InvalidRecording, RecordingNotFound, TooBig

if TYPE_CHECKING:
    from pagefellow.recordings.recorder import Recorder

log = logging.getLogger(__name__)

PART = 8 << 20  # bytes of a file at a time, at most: Cloudflare stops a request of more than 100 MB

ERROR_HANDLERS = {RecordingNotFound: refuse(404), InvalidRecording: refuse(422), InUse: refuse(409), TooBig: refuse(413)}
messages: TypeAdapter[RecordingStart | RecordingStop] = TypeAdapter(FromApp)

# Why Pagefellow ends a connection (4000 and up are ours to choose): the app needn't try again.
NO_SUCH_ID = 4422
ELSEWHERE = 4409  # the other hub on these pages has it


def router(recorder: "Recorder") -> APIRouter:
    api = APIRouter()

    @api.websocket("/recordings/{id_}/live")
    async def live(id_: str, socket: WebSocket):
        """A recording, as long as it goes on: the app says when it started, sends the sound from where
        Pagefellow has it on, and says when it stopped; Pagefellow sends the words, and then the page (or, for
        a dictation, that it's all written down). The connection may break and come back: the same id is the
        same recording."""
        if not same_origin(socket):
            return await socket.close(code=1008)
        await socket.accept()
        outbox: asyncio.Queue[FromHub] = asyncio.Queue()
        sending = asyncio.create_task(send_from(outbox, socket))
        session = None
        try:
            while True:
                message = await socket.receive()
                if message["type"] == "websocket.disconnect":
                    break
                if (sound := message.get("bytes")) is not None:
                    if session:
                        outbox.put_nowait(RecordingHave(samples=await session.add(int.from_bytes(sound[:4], "little"), sound[4:])))
                    continue
                match messages.validate_json(message["text"]):
                    case RecordingStart(started=started, dictation=dictation) if session is None:
                        session = recorder.open(id_, started, dictation)
                        session.join(outbox.put_nowait)
                    case RecordingStop(samples=samples) if session:
                        session.stop(samples)
        except ValidationError as error:
            log.warning("ended a recording's connection over a message that doesn't fit: %s", error)
            await socket.close(code=1007)
        except InvalidRecording:
            await socket.close(code=NO_SUCH_ID)
        except InUse:
            await socket.close(code=ELSEWHERE)
        finally:
            sending.cancel()
            if session:
                session.leave(outbox.put_nowait)

    @api.post("/recordings/{id_}/file", response_model=RecordingFile)
    async def file(id_: str, request: Request, started: datetime, size: Annotated[int, Query(gt=0)], at: Annotated[int, Query(ge=0)]):
        """A sound file from another recorder, in parts (the request's body): `at` is where in the file this
        one starts, `size` how big all of it is. The answer says where Pagefellow is, so it can go on after a
        lost connection. Once it's all there it becomes a page, like any recording (`GET` says which)."""
        if not same_origin(request):  # another site's: the sign-in goes along with that too
            raise HTTPException(403, "Only Pagefellow itself sends recordings")
        return RecordingFile(have=await recorder.add_file(id_, started, size, at, await body_within(request, PART)))

    @api.get("/recordings/{id_}", response_model=RecordingState)
    def recording(id_: str):
        """What there is to know of a recording beside its page: open pages are told of `.recordings` when it changes."""
        return recorder.state(id_)

    @api.post("/recordings/{id_}/write-up", response_model=RecordingState)
    async def write_up(id_: str):
        """Has Claude write it up again, after that didn't work; answers once it's under way."""
        await recorder.write_up_again(id_)
        return recorder.state(id_)

    @api.post("/recordings/{id_}/place", response_model=RecordingMoved)
    async def move(id_: str):
        """Moves its page to the folder Claude would put it in."""
        return RecordingMoved(page=await recorder.move(id_))

    @api.delete("/recordings/{id_}/place", status_code=204)
    async def stay(id_: str):
        """Its page is fine where it is."""
        recorder.stay(id_)

    @api.delete("/recordings/{id_}", status_code=204)
    async def delete_recording(id_: str):
        """Really gone, its sound and all: while it goes on, or afterwards (its page keeps the text)."""
        await recorder.delete(id_)

    return api


async def send_from(outbox: asyncio.Queue[FromHub], socket: WebSocket) -> None:
    with contextlib.suppress(RuntimeError):  # the connection went: the app comes back
        while True:
            await socket.send_text((await outbox.get()).model_dump_json())


def sound_router(recorder: "Recorder") -> APIRouter:
    sounds = APIRouter()

    @sounds.api_route(f"/{FOLDER}/{{id_}}.ogg", methods=["GET", "HEAD"], include_in_schema=False)
    def sound(id_: str):
        """A recording's sound. Not kept by the browser: once it's deleted here, it's gone."""
        file = recorder.store.get(id_).to_play
        kind = "audio/ogg" if file.suffix == ".ogg" else "audio/wav"  # just made: still as it came in
        return FileResponse(file, media_type=kind, headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})

    return sounds
