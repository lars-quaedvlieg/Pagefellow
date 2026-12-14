"""Records: takes in the sound of a recording, has it written down while it goes on, and makes its page;
then has it written up (by Claude), where Pagefellow is set up for it (`pagefellow.recordings.write_up`). A
dictation (said into a box in the app) goes the same way up to its text, which goes back to the app only.

The sound on disk is what counts. The app sends it, Pagefellow writes it, and says how much it has: whatever
goes wrong (the connection, the speech program, Pagefellow itself) goes on from there. The speech program
gets it from the disk too, from the end of the last piece that's written down.
"""

import asyncio
import contextlib
import hashlib
import json
import logging
from collections.abc import Callable, Generator, Sequence
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from pagefellow.agents import Agents
from pagefellow.comments import CommentStore
from pagefellow.history import Author
from pagefellow.pages import PageStore
from pagefellow.recordings import Recordings
from pagefellow.recordings import page as pages_of
from pagefellow.recordings.config import RecordingsConfig
from pagefellow.recordings.program import SpeechFailed, SpeechProgram, kill_all
from pagefellow.recordings.schemas import (
    FromHub,
    RecordingDictated,
    RecordingHave,
    RecordingMade,
    RecordingPiece,
    RecordingPlace,
    RecordingProgress,
    RecordingSpeech,
    RecordingState,
    RecordingWords,
    SpeechState,
)
from pagefellow.recordings.store import BIGGEST, FOLDER, RATE, InUse, Recording, RecordingNotFound, RecordingStore, TooBig
from pagefellow.recordings.write_up import Ask, Writer, WriteUpFailed, write_up
from pagefellow.sharing import Shares

if TYPE_CHECKING:
    from fastapi import FastAPI

log = logging.getLogger(__name__)

AT_ONCE = RATE // 4  # samples given to the speech program at a time
TRIES = 3  # times the speech program may stop during a recording
GONE = 60.0  # seconds without the app before the speech program is let go (the recording waits)
# Seconds of a stopped recording still to write down, above which its page is made first, and someone
# talking now goes before it.
CAN_WAIT = 60.0
ABANDONED = timedelta(days=1)  # the app never came back: the page is made of what there is
DICTATION_KEPT = timedelta(hours=1)  # … for a dictation's text: it's no use any more, and goes
KEPT_UNLINKED = timedelta(days=7)  # a recording no page has goes after this (an undo within it brings it back)
TIDY_EVERY = 6 * 3600.0  # seconds
WRITE_UPS = 3  # times Pagefellow tries a write-up by itself, one each time it tidies
CHANGED = FOLDER  # what open pages are told when a recording's state does (`pagefellow.events`)


class Unreadable(Exception):
    """A file that isn't a sound, as `speech.py decode` says."""


class Session:
    """A recording Pagefellow is working on: coming in, being written down, becoming a page."""

    def __init__(self, recorder: "Recorder", recording: Recording):
        self.recorder = recorder
        self.recording = recording
        self.pieces = recording.text()
        self.total = recording.about.samples  # how long it is, once it has stopped
        self.page = recording.about.page
        self.unfinished = recording.about.unfinished  # it has its page, and not all of its text
        self.dictation = recording.about.dictation  # its text is for a box in the app: no page
        self.dictated = recording.about.dictated  # … and it's all written down
        self.speech = RecordingSpeech(state="starting")
        self.problem: str | None = None  # why there's no text (any more)
        self.apps: list[Callable[[FromHub], None]] = []  # who's looking on (a tab; a second one after a reload)
        self.grown = asyncio.Event()  # more sound, or something else to look at
        self.waiting = False  # for the speech program, which has another recording
        self._adding = asyncio.Lock()  # a connection that came back, and what the old one still had underway
        self.task: asyncio.Task | None = None

    # ---- The app ------------------------------------------------------------------------------------

    def join(self, send: Callable[[FromHub], None]) -> None:
        self.apps.append(send)
        send(RecordingHave(samples=self.recording.samples))
        for piece in self.pieces:
            send(piece)
        if self.dictated:
            send(RecordingDictated())
        elif self.page:
            send(RecordingMade(page=self.page))
        else:
            send(self.speech)
            self.grown.set()
        if not self.done:
            self.go_on()

    def go_on(self) -> asyncio.Task:
        """Has it worked on, if it isn't."""
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self._work())
        return self.task

    @property
    def done(self) -> bool:
        return self.dictated if self.dictation else self.page is not None and not self.unfinished

    def leave(self, send: Callable[[FromHub], None]) -> None:
        with contextlib.suppress(ValueError):
            self.apps.remove(send)
        if not self.apps and (self.task is None or self.task.done()):
            self.recorder.forget(self)  # nothing left to do for it

    def _tell(self, message: FromHub) -> None:
        for send in list(self.apps):
            send(message)

    def _speech_is(self, state: SpeechState, problem: str | None = None) -> None:
        self.speech = RecordingSpeech(state=state, problem=problem)
        self._tell(self.speech)

    async def add(self, start: int, sound: bytes) -> int:
        """Sound that starts at sample `start`; how much there is then. What's here already is skipped, and
        what would leave a gap isn't taken: the app sends from where Pagefellow is."""
        async with self._adding:
            have = self.recording.samples
            if start <= have:
                sound = sound[(have - start) * 2 :]
                if self.total is not None:
                    sound = sound[: max(0, self.total - have) * 2]  # it stopped there
                if sound:
                    have = await asyncio.to_thread(self.recording.add, sound)
        self.grown.set()
        return have

    def stop(self, samples: int) -> None:
        """It's this long: the page is made once all of it is here and written down."""
        if self.total is None:
            self.total = samples
            self.recording.note(samples=samples)
        self.grown.set()

    @property
    def all_here(self) -> bool:
        return self.total is not None and self.recording.samples >= self.total

    async def close(self) -> None:
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        self.recording.let_go()

    # ---- The work --------------------------------------------------------------------------------------

    async def _work(self) -> None:
        try:
            if self.recording.all_shared:
                self.total = await self.recorder.read_shared(self.recording)
            while not self.done:
                if not self.page and not self.dictation and self._much_left:
                    await self._make_page(pages_of.TEXT_FOLLOWS, unfinished=True)
                if await self._write_down():
                    await self._finish()
                elif not self.apps and not self.all_here:
                    break  # it waits on the disk until the app is back
        except asyncio.CancelledError:
            raise
        except Unreadable as error:
            log.warning("recording %s: %s", self.recording.id, error)
            self.recording.note(problem=str(error))  # the app asks, and throws it away
        except Exception:
            log.exception("recording %s failed", self.recording.id)
            self._speech_is("off", "Something went wrong in Pagefellow: the recording is kept, its log says more")
        finally:
            if self.done or not self.apps:
                self.recorder.forget(self)

    @property
    def _much_left(self) -> bool:
        """It has stopped, and it'll be a while before all of it is written down."""
        return self.all_here and (self.total or 0) - self._from > CAN_WAIT * RATE

    @property
    def _steps_aside(self) -> bool:
        """Someone is talking now, and waits for the speech program; and this one can wait: its app is
        gone, or it has stopped and there's a lot of it left to write down."""
        if not any(other.waiting and other.apps and other.total is None for other in self.recorder.sessions.values()):
            return False
        return not self.apps or self._much_left

    async def _more(self, than: int) -> bool:
        """Waits for sound after sample `than`, or the end. False: not now, another recording goes first,
        or the app has been gone for a while."""
        while True:
            if self._steps_aside:
                return False
            if self.recording.samples > than or self.all_here:
                return True
            self.grown.clear()
            try:
                await asyncio.wait_for(self.grown.wait(), GONE)
            except TimeoutError:
                if not self.apps:
                    return False

    async def _write_down(self) -> bool:
        """Has what there is written down. True once that's all of it (or no more of it will be)."""
        program = self.recorder.program
        if program.using.locked() or any(other.waiting for other in self.recorder.sessions.values()):
            self._speech_is("waiting")
            self.waiting = True
            for other in self.recorder.sessions.values():
                other.grown.set()  # the one that has it may step aside
        tries = 0
        async with program.using:
            self.waiting = False
            while not self._written:
                if not await self._more(self._from):
                    break
                self._speech_is("starting")
                try:
                    await program.start()
                    self._speech_is("on")
                    if not await self._listen(program):
                        break
                except SpeechFailed as error:
                    tries += 1
                    log.warning("recording %s: %s", self.recording.id, error)
                    await program.stop()
                    if tries == TRIES:
                        self.problem = str(error)
                        self._speech_is("off", self.problem)
                        while await self._more(self.recording.samples) and not self.all_here:
                            pass  # the sound goes on being kept
                        break
                except BaseException:
                    await program.stop()  # it's halfway through this recording: the next one starts afresh
                    raise
            program.release()
        return self._written or (self.all_here and self.problem is not None)

    @property
    def _from(self) -> int:
        """Where the text goes on: the end of the last piece."""
        return int(self.pieces[-1].end * RATE) if self.pieces else 0

    @property
    def _written(self) -> bool:
        return self.all_here and self._from >= (self.total or 0) - RATE // 50  # its end is rounded

    async def _listen(self, program: SpeechProgram) -> bool:
        """The sound, from where the text is, to the speech program; its text, here. True at the end of
        the recording, False if it's not the time for it (`_more`)."""
        start = at = self._from
        after = start / RATE

        async def take() -> None:
            async for answer in program.answers():
                if answer.get("done"):
                    return
                if "live" in answer:
                    self._tell(RecordingWords(text=answer["live"]))
                elif "piece" in answer:
                    times = {key: round(answer[key] + after, 2) for key in ("start", "end")}
                    piece = RecordingPiece(**times, quiet=answer["quiet"], text=answer["text"], better=answer["better"])
                    if piece.better:
                        self.pieces.append(piece)
                        await asyncio.to_thread(self.recording.write_down, piece)
                        if self.unfinished:
                            self.recorder.announce([CHANGED])  # its page says how far it is
                    self._tell(piece)

        taking = asyncio.create_task(take())
        try:
            if self._much_left:
                await program.skim()
            while not (self.all_here and at >= (self.total or 0)):
                more = asyncio.create_task(self._more(at))
                await asyncio.wait({more, taking}, return_when=asyncio.FIRST_COMPLETED)
                if taking.done():
                    more.cancel()
                    taking.result()  # it stopped: SpeechFailed
                    raise SpeechFailed("The speech program ended the recording by itself")
                if not more.result():
                    await program.stop()
                    return False
                sound = await asyncio.to_thread(self.recording.sound, at, AT_ONCE)
                at += len(sound) // 2
                if sound:
                    await program.hear(sound)
            await program.end()
            await taking
            end = round((self.total or 0) / RATE, 2)
            if self._from < (self.total or 0):  # it ended in silence: that's written down too
                silence = RecordingPiece(start=self._from / RATE, end=end, text="", better=True)
                self.pieces.append(silence)
                await asyncio.to_thread(self.recording.write_down, silence)
            return True
        finally:
            taking.cancel()
            await asyncio.gather(taking, return_exceptions=True)

    async def _make_page(self, text: str, unfinished: bool = False) -> str:
        """Makes its page: its path."""
        recording, samples = self.recording, self.recording.samples
        started = datetime.fromisoformat(recording.about.started)
        if samples:
            await asyncio.to_thread(recording.close_sound)
        content = pages_of.content_of(started, recording.address, samples, text)
        pages, folder, me = self.recorder.pages, self.recorder.config.folder, self.recorder.me
        self.page = await asyncio.to_thread(pages_of.make, pages, folder, content, started, me)
        self.unfinished = unfinished
        recording.note(page=self.page, samples=samples, unfinished=unfinished)
        if unfinished:
            self._tell(RecordingMade(page=self.page))
        return self.page

    async def _finish(self) -> None:
        """It's all written down: its page is made, or gets the text; and what's done with one after that. A
        dictation's app has its text then, and lets go of it (or it goes when Pagefellow next tidies)."""
        if self.dictation:
            self.dictated = True
            self.recording.note(dictated=True)
            self._tell(RecordingDictated())
            return
        recording, text = self.recording, pages_of.text_of(self.pieces, self.problem)
        made = self.page
        if not made:
            made = await self._make_page(text)
        else:
            if page := await asyncio.to_thread(self.recorder.page_of, recording):  # else the person deleted it
                change = lambda now: pages_of.with_text(now.content, text)
                await asyncio.to_thread(self.recorder.pages.update, page, change, by=self.recorder.me)
            self.unfinished = False
            recording.note(unfinished=False)
        async with asyncio.TaskGroup() as group:
            group.create_task(self.recorder.write_up(recording))
            self._tell(RecordingMade(page=made))
            if recording.samples:
                group.create_task(self.recorder.make_small(recording))


def made_at(file_says: str | None, app_says: datetime) -> datetime:
    """When a file from another recorder was made: as it says itself, in the device's time zone; else as the app does."""
    try:
        made = datetime.fromisoformat(file_says or "")
    except ValueError:
        return app_says
    if made.tzinfo is None or made.year < 2015 or made > datetime.now(UTC) + timedelta(days=1):
        return app_says  # a recorder without a clock
    return made.astimezone(app_says.tzinfo)


class Recorder(Recordings):
    on = True

    def __init__(
        self,
        config: RecordingsConfig,
        store: RecordingStore,
        pages: PageStore,
        shares: Shares,
        me: Author,
        announce: Callable[[list[str]], None],
        comments: CommentStore,
        agents: Agents,  # without any, what someone in a recording asks their agent goes nowhere
    ):
        self.config = config
        self.store = store
        self.pages = pages
        self.comments = comments
        self.agents = agents
        self.shares = shares
        self.me = me
        self.announce = announce
        self.program = SpeechProgram(config.listen)
        self.writer = config.writer()
        self.sessions: dict[str, Session] = {}
        self._writing: dict[str, asyncio.Task] = {}  # the write-ups under way
        self._again: asyncio.Task | None = None  # … the one the person asked for last
        self._tidying: asyncio.Task | None = None

    def mount(self, app: "FastAPI") -> None:
        from pagefellow.recordings.routes import ERROR_HANDLERS, router, sound_router

        for error, handler in ERROR_HANDLERS.items():
            app.add_exception_handler(error, handler)
        app.include_router(router(self), prefix="/api")
        app.include_router(sound_router(self))

    def start(self) -> None:
        self._tidying = asyncio.create_task(self._tidy_now_and_then())

    async def stop_working(self) -> None:
        if self._tidying:
            self._tidying.cancel()
            await asyncio.gather(self._tidying, return_exceptions=True)
        for session in list(self.sessions.values()):
            await session.close()  # it goes on from the disk when the app is back
        for writing in list(self._writing.values()):
            writing.cancel()  # done again at the next start
            await asyncio.gather(writing, return_exceptions=True)
        await self.program.stop()

    def open(self, id_: str, started: datetime, dictation: bool = False) -> Session:
        """The recording with this id: the one being worked on, the one on disk, or a new one (a dictation, or not)."""
        if session := self.sessions.get(id_):
            return session
        recording = self.store.begin(id_, started, dictation)
        recording.hold()
        session = self.sessions[id_] = Session(self, recording)
        return session

    def forget(self, session: Session) -> None:
        if self.sessions.get(session.recording.id) is session:
            del self.sessions[session.recording.id]
        session.recording.let_go()

    async def delete(self, id_: str) -> None:
        """A recording, really gone: its sound and what was written down here. A page made of it keeps its
        text, without the player."""
        recording = self.store.get(id_)
        dictation = recording.about.dictation  # no page has one
        if writing := self._writing.get(id_):
            writing.cancel()
            await asyncio.gather(writing, return_exceptions=True)
        if session := self.sessions.pop(id_, None):
            await session.close()
        recording.hold()
        await asyncio.to_thread(recording.delete)
        if not dictation:
            await asyncio.to_thread(pages_of.unlink, self.pages, recording.address, self.me)

    # ---- Files from other recorders ----------------------------------------------------------------------

    async def add_file(self, id_: str, started: datetime, size: int, at: int, part: bytes) -> int:
        """The next of a file from another recorder (shared to Pagefellow from a phone, or chosen in it); how
        much of it is here then. Once that's all, it's read, and goes on as a recording that has stopped."""
        if size > BIGGEST:
            raise TooBig
        if id_ in self.sessions:
            return size  # it's here, and being worked on
        recording = self.store.begin(id_, started)
        if recording.about.samples is not None or recording.about.problem:
            return size  # it was, before
        recording.hold()
        try:
            recording.note(size=size)
            have = await asyncio.to_thread(recording.add_shared, at, part)
        finally:
            recording.let_go()
        if have >= size and id_ not in self.sessions:
            self.open(id_, started).go_on()
        return have

    async def read_shared(self, recording: Recording) -> int:
        """Makes the sound of that file; how long it is."""
        making = recording.folder / "making.wav"
        code, said, errors = await self._run(*self.config.decode, str(recording.shared), str(making))
        if code or not making.is_file():
            log.warning("recording %s can't be read: %s", recording.id, errors)
            recording.shared.unlink()
            raise Unreadable(errors.splitlines()[-1] if errors else "Pagefellow couldn't read it")
        making.replace(recording.wav)
        started = made_at(json.loads(said)["made"], datetime.fromisoformat(recording.about.started))
        recording.note(samples=recording.samples, started=started.isoformat(timespec="seconds"))
        recording.shared.unlink()
        return recording.samples

    async def make_small(self, recording: Recording) -> None:
        """The sound as a small file, instead of the big one. If that fails, the big one stays."""
        making = recording.folder / "making.ogg"
        code, _, errors = await self._run(*self.config.encode, str(recording.wav), str(making))
        if code or not making.is_file():
            log.warning("recording %s stays as it came: %s", recording.id, errors[-500:])
            return
        making.replace(recording.ogg)
        recording.wav.unlink()

    async def _run(self, *command: str) -> tuple[int, str, str]:
        """A program, at the agents' priority: how it ended, and what it said."""
        process = await asyncio.create_subprocess_exec(
            *("nice", "-n", "10", *command),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
        try:
            said, errors = await process.communicate()
        except asyncio.CancelledError:
            kill_all(process)
            raise
        return process.returncode or 0, said.decode(), errors.decode(errors="replace").strip()

    # ---- What Claude makes of it --------------------------------------------------------------------------

    def state(self, id_: str) -> RecordingState:
        about = self.store.get(id_).about
        heard = None
        if about.unfinished:
            pieces = self.store.get(id_).text()
            heard = RecordingProgress(done=pieces[-1].end if pieces else 0, total=(about.samples or 0) / RATE)
        place = None
        if about.place:  # there still, unless the person moved or removed it meanwhile
            for there in pages_of.places(self.pages, self.config.folder):
                if there.path == about.place:
                    shared = any(share.covers(f"{there.path}/this") for share in self.shares.all())
                    place = RecordingPlace(path=there.path, title=there.title, shared=shared)
        problem = None if about.written_up else about.problem
        return RecordingState(page=about.page, heard=heard, writing=id_ in self._writing, problem=problem, place=place)

    async def write_up(self, recording: Recording) -> None:
        """Has a recording that has a page written up, and changes that. What goes wrong is noted
        (`About`), and never stops what's done with the recording besides."""
        if self.writer is None or recording.id in self._writing:
            return
        self._writing[recording.id] = asyncio.create_task(self._write_up(self.writer, recording))
        try:
            await self._writing[recording.id]
        except asyncio.CancelledError:
            if (here := asyncio.current_task()) and here.cancelling():
                raise  # Pagefellow is stopping; else only the write-up is: the recording is being deleted
        finally:
            del self._writing[recording.id]
            self.announce([CHANGED])

    async def _write_up(self, writer: Writer, recording: Recording) -> None:
        about, pieces = recording.about, await asyncio.to_thread(recording.text)
        heard = pages_of.paragraphs(pieces)
        if not heard:
            recording.note(written_up=True)  # there's nothing to write up
            return
        self.announce([CHANGED])
        try:
            places = await asyncio.to_thread(pages_of.places, self.pages, self.config.folder)
            made = await write_up(writer, heard, places)
            if not (page := await asyncio.to_thread(self.page_of, recording)):
                return  # the person took it off its page meanwhile, or deleted that
            started, samples = datetime.fromisoformat(about.started), about.samples or 0
            by = Author(writer.name, agent=True)  # in the pages' history

            def change() -> str:
                self.pages.update(
                    page, lambda now: pages_of.with_write_up(now.content, started, recording.address, samples, pieces, made), by=by
                )
                if self.pages.history:
                    self.pages.history.commit()  # apart from the move: as one change, git wouldn't see it's the same page
                return self.pages.follow_title(page, by=by).path

            page = await asyncio.to_thread(change)
            if made.asks and self.agents.on:
                await asyncio.to_thread(self._ask, recording, page, made.asks)
            recording.note(written_up=True, problem=None, page=page, place=made.place)
        except WriteUpFailed as error:
            log.warning("recording %s isn't written up: %s", recording.id, error)
            recording.note(tries=about.tries + 1, problem=str(error))
        except Exception:
            log.exception("writing up recording %s failed", recording.id)
            recording.note(tries=about.tries + 1, problem="Something went wrong in Pagefellow: its log says more")

    def _ask(self, recording: Recording, page: str, asks: Sequence[Ask]) -> None:
        """What the writer would ask the person's agent, each in a thread of its own on its page, as the person's
        ask (it's their recording). It waits for their OK: they never typed it, the writer decided it from what
        was said, and anyone's words are in a recording. Once each: written up again, it finds its threads there."""
        for number, ask in enumerate(asks):
            thread, comment = (hashlib.sha256(f"{recording.id}/{number}/{of}".encode()).hexdigest()[:16] for of in ("thread", "ask"))
            try:
                with self.agents.to_approve(comment):
                    self.comments.start(page, pages_of.ask_of(ask), self.me, None, thread, comment)
            except Exception:
                log.exception("an ask heard in recording %s isn't on its page", recording.id)

    def page_of(self, recording: Recording) -> str | None:
        """The page that has its player, wherever it went."""
        return next(iter(self.pages.index.containing(recording.address)), None)

    async def write_up_again(self, id_: str) -> None:
        """The person asks for it, after it didn't work. It goes on after this: a long one takes minutes."""
        session = self.sessions.get(id_)
        recording = session.recording if session else self.store.get(id_)
        if not session:
            recording.hold()
        self._again = asyncio.create_task(self.write_up(recording))  # kept: else it may be cleared away underway
        if not session:
            self._again.add_done_callback(lambda _: recording.let_go())
        await asyncio.sleep(0)  # it's under way

    async def move(self, id_: str) -> str:
        """Its page to the folder Claude would put it in; where it is then."""
        with self._held(id_) as recording:
            place, page = recording.about.place, await asyncio.to_thread(self.page_of, recording)
            if not place or not page:
                raise RecordingNotFound(id_)
            page = await asyncio.to_thread(pages_of.move, self.pages, page, place, self.me)
            recording.note(page=page, place=None)
        self.announce([CHANGED])
        return page

    def stay(self, id_: str) -> None:
        """It's fine where it is."""
        with self._held(id_) as recording:
            recording.note(place=None)
        self.announce([CHANGED])

    @contextlib.contextmanager
    def _held(self, id_: str) -> Generator[Recording]:
        """A recording, to change: its session's, or held for as long as it takes."""
        if session := self.sessions.get(id_):
            yield session.recording
            return
        recording = self.store.get(id_)
        recording.hold()
        try:
            yield recording
        finally:
            recording.let_go()

    # ---- Looking after what's there ----------------------------------------------------------------------

    async def _tidy_now_and_then(self) -> None:
        while True:
            for recording in await asyncio.to_thread(lambda: list(self.store.every())):
                if recording.id not in self.sessions:
                    try:
                        await self.tidy(recording)
                    except (InUse, RecordingNotFound):
                        pass  # the other hub's, or just deleted
                    except Exception:
                        log.exception("looking after recording %s failed", recording.id)
            await asyncio.sleep(TIDY_EVERY)

    async def tidy(self, recording: Recording, now: datetime | None = None) -> None:
        """Finishes a recording whose app never came back, or that Pagefellow was stopped in the middle of; and
        removes one that no page has any more, and a dictation whose app has its text, or never came back for it."""
        now = now or datetime.now(UTC)
        about = recording.about
        touched = datetime.fromtimestamp(recording.touched, UTC)
        if about.dictation:
            if about.dictated or now - touched > DICTATION_KEPT:
                recording.hold()
                await asyncio.to_thread(recording.delete)
            return
        if about.page is None or about.unfinished:
            shared = recording.all_shared
            stopped = shared or (about.samples is not None and recording.samples >= about.samples)
            if not stopped and now - touched < ABANDONED:
                return
            session = self.open(recording.id, datetime.fromisoformat(about.started))
            if recording.samples == 0 and not shared:
                await self.delete(recording.id)
                return
            if not shared:
                session.stop(recording.samples)
                session.total = recording.samples  # what there is, though the app had more
            await session.go_on()
            return
        recording.hold()
        try:
            linked = bool(await asyncio.to_thread(self.pages.index.mentioned, [recording.address]))
            if linked and about.unlinked:
                recording.note(unlinked=None)
            elif not linked and not about.unlinked:
                recording.note(unlinked=now.isoformat(timespec="seconds"))
            elif not linked and about.unlinked and now - datetime.fromisoformat(about.unlinked) > KEPT_UNLINKED:
                await asyncio.to_thread(recording.delete)
                return
            if linked and recording.wav.exists() and not recording.ogg.exists():
                await self.make_small(recording)  # Pagefellow was stopped before it could
            if linked and not about.written_up and about.tries < WRITE_UPS:
                await self.write_up(recording)  # that too, or it didn't work, or it's from before Pagefellow did this
        finally:
            recording.let_go()
