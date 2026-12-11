"""The speech program (`speech.py`) as Pagefellow runs it: started when someone records, stopped a while
after the last one (its models take 2.4 GB). It's a process of its own, so Pagefellow goes on if it fails."""

import asyncio
import contextlib
import json
import logging
import os
import signal
from collections import deque
from collections.abc import AsyncIterator, Sequence

log = logging.getLogger(__name__)

LINGER = 300.0  # seconds it stays after the last recording: the next one needn't wait for the models
START_TIMEOUT = 600.0  # the very first time, uv installs its packages


def kill_all(process: asyncio.subprocess.Process) -> None:
    """A process started in a session of its own (`start_new_session`), and those it started."""
    if process.returncode is None:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)


class SpeechFailed(Exception):
    """The speech program didn't start, or stopped."""


class SpeechProgram:
    def __init__(self, command: Sequence[str], linger: float = LINGER):
        self.command = command
        self.linger = linger
        self.using = asyncio.Lock()  # one recording at a time
        self._process: asyncio.subprocess.Process | None = None
        self._errors: deque[str] = deque(maxlen=30)
        self._reading: asyncio.Task | None = None  # what it says on stderr
        self._leaving: asyncio.TimerHandle | None = None

    @property
    def ready(self) -> bool:
        return self._process is not None and self._process.returncode is None

    async def start(self) -> None:
        """Has it running, its models loaded."""
        if self._leaving:
            self._leaving.cancel()
            self._leaving = None
        if self.ready:
            return
        self._errors.clear()
        try:
            self._process = await asyncio.create_subprocess_exec(
                *self.command,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                start_new_session=True,  # uv, the program and its second process: stopped together
                limit=1 << 20,
            )
        except OSError as error:
            raise SpeechFailed(f"The speech program can't be started: {error}") from None
        self._reading = asyncio.create_task(self._read_errors(self._process))
        try:
            async with asyncio.timeout(START_TIMEOUT):
                first = await anext(self.answers())
        except (TimeoutError, StopAsyncIteration):
            await self.stop()
            raise SpeechFailed("The speech program didn't start") from None
        except BaseException:
            await self.stop()
            raise
        assert "ready" in first

    async def _read_errors(self, process: asyncio.subprocess.Process) -> None:
        assert process.stderr
        async for line in process.stderr:
            self._errors.append(line.decode(errors="replace").rstrip())

    async def skim(self) -> None:
        """All of what comes was said already: no words while it goes on, and done in about half the time."""
        await self._send(b"A", b"")

    async def hear(self, sound: bytes) -> None:
        await self._send(b"S", sound)

    async def end(self) -> None:
        """The recording ends here: what's left comes, then `done`."""
        await self._send(b"E", b"")

    async def _send(self, kind: bytes, data: bytes) -> None:
        process = self._process
        if not process or not process.stdin:
            raise SpeechFailed("The speech program stopped")
        try:
            process.stdin.write(kind + len(data).to_bytes(4, "little") + data)
            await process.stdin.drain()
        except (ConnectionError, RuntimeError):
            raise SpeechFailed("The speech program stopped") from None

    async def answers(self) -> AsyncIterator[dict]:
        """What it says, for as long as it runs; SpeechFailed when it stops."""
        process = self._process
        assert process and process.stdout
        while line := await process.stdout.readline():
            yield json.loads(line)
        code = await process.wait()
        if self._errors:
            log.warning("the speech program stopped (%s):\n%s", code, "\n".join(self._errors))
        raise SpeechFailed(f"The speech program stopped ({code})")

    def release(self) -> None:
        """Nobody needs it now: it goes in a while, unless someone records again."""
        if self.ready:
            self._leaving = asyncio.get_running_loop().call_later(self.linger, self._kill)

    def _kill(self) -> None:
        if self._process:
            kill_all(self._process)  # it keeps nothing: there's nothing to finish

    async def stop(self) -> None:
        if self._leaving:
            self._leaving.cancel()
            self._leaving = None
        self._kill()
        if self._process:
            await self._process.wait()
        if self._reading:
            await self._reading
        self._process = self._reading = None
