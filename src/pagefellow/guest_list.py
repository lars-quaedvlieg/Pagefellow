"""Who may sign in as a guest: Pagefellow's sign-in, kept told of the people its shares name.

Sharing is one step: share in Pagefellow, and they can sign in. So Pagefellow tells its sign-in
(`SignIn.let_in`) who the shares name, less the person: right after a share changes (the person's
API), and every `EVERY` seconds, for shares made through another hub on the same pages (a dev hub:
the same state database), for what the sign-in couldn't take before, and for what was changed at
the sign-in by hand. What the sign-in does with it is its own (`pagefellow.signin.cloudflare` keeps a group
at Cloudflare to exactly these people); one that lets people in by rules of its own does nothing.

A hub without a sign-in has nobody to tell.
"""

import asyncio
import logging
from collections.abc import Callable

from pagefellow.signin import SignIn, normal

log = logging.getLogger(__name__)

EVERY = 60  # seconds
TIMEOUT = 20  # seconds, for the sign-in to take it


class GuestList:
    def __init__(self, signin: SignIn, people: Callable[[], set[str]]):
        self.signin = signin
        self.people = people  # the emails the shares name now
        self.error: str | None = None  # why the sign-in couldn't take it, the last time
        self._lock = asyncio.Lock()
        self._task: asyncio.Task | None = None

    def wanted(self) -> set[str]:
        return {normal(email) for email in self.people()} - {self.signin.owner}

    def waiting(self, people: tuple[str, ...]) -> list[str] | None:
        """Those of `people` the sign-in won't let in yet, as far as it knows (the person always gets
        in); None if it doesn't keep track, or there's none."""
        return self.signin.waiting([email for email in people if email != self.signin.owner])

    async def changed(self) -> None:
        """A share changed, or it's time again: tells the sign-in who may come in now. If it can't
        take it, that's kept in `error` and it's told again later."""
        if not self.signin.on:
            return
        try:
            async with asyncio.timeout(TIMEOUT), self._lock:
                await self.signin.let_in(await asyncio.to_thread(self.wanted))
            self._failed(None)
        except Exception as error:  # noqa: BLE001  # whatever a sign-in does wrong, sharing goes on
            self._failed(str(error) or type(error).__name__)

    def start(self) -> None:
        if self.signin.on:
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)

    async def _run(self) -> None:
        while True:
            await self.changed()
            await asyncio.sleep(EVERY)

    def _failed(self, error: str | None) -> None:
        if error and error != self.error:
            log.warning("%s couldn't be told who may sign in as a guest: %s", self.signin.name, error)
        self.error = error
