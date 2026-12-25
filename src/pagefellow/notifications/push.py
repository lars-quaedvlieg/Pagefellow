"""Web Push (RFC 8030): how Pagefellow notifies a device whose app is closed.

A device that turns notifications on (Settings: `web/src/notifications.ts`) asks its browser for a
subscription (an address at the browser's push service: Google's for Chrome, Mozilla's for Firefox, Apple's
for Safari; and a key) and gives it to Pagefellow, which keeps it (`push_devices` in state.sqlite). For
something new, Pagefellow encrypts a short message for each device (RFC 8291, with `http_ece`), signs that
it's from this hub (VAPID, RFC 8292, with `py_vapid`) and posts it to that address. The push service can't
read it: it wakes the app's service worker on the device (`web/src/offline/notifications.js`), which shows
it unless the app is on screen there. A subscription the push service says is gone (404, 410) is forgotten, and the log says so.
"""

import asyncio
import base64
import binascii
import contextlib
import hashlib
import json
import logging
import os
import time
from collections.abc import Coroutine
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

import http_ece
import httpx2
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from py_vapid import Vapid02
from py_vapid.utils import b64urldecode, b64urlencode

from pagefellow.agents import CHANGED, Agents
from pagefellow.brand import NAME
from pagefellow.comments import Comment, CommentStore, Thread, ThreadNotFound
from pagefellow.events import ContentWatcher
from pagefellow.notifications import Notifications
from pagefellow.notifications.config import NotificationsConfig
from pagefellow.notifications.messages import Message, of_comment, of_failed, of_waiting
from pagefellow.pages import PageNotFound, PageStore
from pagefellow.state import State

if TYPE_CHECKING:
    from fastapi import FastAPI

log = logging.getLogger(__name__)

TTL = 24 * 60 * 60  # s: a phone that's off or out of reach gets it within a day, or never
SIGNED_FOR = 12 * 60 * 60  # s a signature holds (push services take up to 24 hours)
TIMEOUT = 15  # s for a push service to take a message
GONE = (404, 410)  # the subscription is no more: the person turned it off in the browser, or it expired


class InvalidDevice(ValueError):
    def __init__(self, why: str):
        super().__init__(f"That isn't a subscription to notifications: {why}")


class DeviceNotFound(Exception):
    def __init__(self):
        super().__init__("This device doesn't get notifications: turn them on again")


class PushRefused(Exception):
    def __init__(self, status: int | None, said: str):
        super().__init__(f"The browser's push service didn't take it ({status or 'no answer'}{f': {said}' if said else ''})")


@dataclass(frozen=True)
class Device:
    """A browser's subscription, as it gives it (`PushSubscription`)."""

    endpoint: str  # its address at the push service: whoever has it can send there, so it's kept like a key
    p256dh: str  # the browser's public key (P-256, base64url)
    auth: str  # its secret (16 bytes, base64url)
    origin: str  # the hub's address it subscribed on: whom the messages say they're from

    def checked(self) -> "Device":
        if not self.endpoint.startswith("https://") or len(self.endpoint) > 2048:
            raise InvalidDevice("its address isn't an https one")
        try:
            key, secret = b64urldecode(self.p256dh.encode()), b64urldecode(self.auth.encode())
        except (ValueError, binascii.Error):
            raise InvalidDevice("its keys aren't base64url") from None
        try:
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), key)  # a point on the curve, or messages can't be sealed
        except ValueError:
            raise InvalidDevice("its key isn't a P-256 public key") from None
        if len(secret) != 16:
            raise InvalidDevice("its secret isn't 16 bytes")
        return self


def load_key(path: Path) -> Vapid02:
    """This hub's key, made the first time: readable only by its owner (py_vapid's own `save_key` leaves that to the umask)."""
    if not path.exists():
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        made = Vapid02()
        made.generate_keys()
        with (
            contextlib.suppress(FileExistsError),  # the other hub on these pages made it meanwhile
            os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file,
        ):
            file.write(made.private_pem())
    return Vapid02.from_pem(path.read_bytes())


def seal(message: Message, device: Device) -> bytes:
    """`message` encrypted for the device alone (RFC 8291: aes128gcm, with a key made for this message)."""
    return http_ece.encrypt(
        json.dumps(asdict(message)).encode(),
        private_key=ec.generate_private_key(ec.SECP256R1()),
        dh=b64urldecode(device.p256dh.encode()),
        auth_secret=b64urldecode(device.auth.encode()),
        version="aes128gcm",
    )


def contact(origin: str) -> str:
    """Whom the push service may contact about this hub's messages (VAPID's `sub`): the hub's own address,
    without its port (py_vapid takes none); for a hub without https (on this machine only), localhost."""
    at = urlsplit(origin)
    return f"https://{at.hostname}" if at.scheme == "https" and at.hostname and "." in at.hostname else "https://localhost"


def topic(tag: str) -> str:
    """The push service keeps only the latest message with the same topic for a device that's away: one per thread."""
    return base64.urlsafe_b64encode(hashlib.sha256(tag.encode()).digest()[:24]).decode()  # 32 characters, as it allows


class WebPush(Notifications):
    def __init__(
        self,
        config: NotificationsConfig,
        state: State,
        comments: CommentStore,
        pages: PageStore,
        agents: Agents,
        watcher: ContentWatcher,
    ):
        self.config = config
        self.state = state
        self.comments = comments
        self.pages = pages
        self.agents = agents
        self.watcher = watcher
        self.vapid = load_key(config.key)
        point = self.vapid.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        self.key = b64urlencode(point)
        self._loop: asyncio.AbstractEventLoop | None = None
        self._client: httpx2.AsyncClient | None = None
        self._tasks: set[asyncio.Task] = set()
        self._watching: asyncio.Task | None = None
        self._failed: set[str] = set()  # failed asks already told of (a run that's tried again and fails again is told again)
        self._waiting: set[str] = set()  # asks made for the person (from a recording) told of, as they wait for their OK
        comments.listeners.append(self.noticed)

    def mount(self, app: "FastAPI") -> None:
        from pagefellow.notifications.routes import ERROR_HANDLERS, router

        app.include_router(router(self), prefix="/api")
        for refusal, answer in ERROR_HANDLERS.items():
            app.add_exception_handler(refusal, answer)

    def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._client = httpx2.AsyncClient(transport=self.config.transport, timeout=TIMEOUT)
        self._watching = asyncio.create_task(self._watch_asks())

    async def stop_working(self) -> None:
        if self._watching:
            self._watching.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._watching
        if self._tasks:  # what's being sent: a moment to finish
            await asyncio.wait(list(self._tasks), timeout=5)
        if self._client:
            await self._client.aclose()

    # ---- The devices ------------------------------------------------------------------------------------------

    def devices(self) -> list[Device]:
        return [Device(*row) for row in self.state.rows("SELECT endpoint, p256dh, auth, origin FROM push_devices ORDER BY added")]

    def add(self, device: Device) -> None:
        """A device gets notifications from now on (again: its keys and address as they are now)."""
        d = device.checked()
        self.state.run(
            (
                "INSERT INTO push_devices (endpoint, p256dh, auth, origin, added) VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, origin = excluded.origin",
                (d.endpoint, d.p256dh, d.auth, d.origin, datetime.now(UTC).isoformat(timespec="seconds")),
            )
        )

    def forget(self, endpoint: str) -> None:
        self.state.run(("DELETE FROM push_devices WHERE endpoint = ?", (endpoint,)))

    def _gone(self, device: Device, status: int) -> None:
        """Its push service says it's gone: forgotten, and said in the log, as the device itself just goes quiet."""
        self.forget(device.endpoint)
        log.warning(
            "Forgot a device turned on at %s: %s says it's gone (%s). It gets no notifications until they're turned on there again",
            device.origin or "an unknown address",
            urlsplit(device.endpoint).hostname,
            status,
        )

    # ---- What's told --------------------------------------------------------------------------------------------

    def noticed(self, page: str, thread: Thread, comment: Comment) -> None:
        """A new comment (`CommentStore.listeners`): an agent's or a guest's goes to the devices; the person's own doesn't."""
        if comment.author.agent or comment.author.guest:
            self._post(of_comment(self._title(page), page, thread.id, comment))

    async def _watch_asks(self) -> None:
        """Asks that failed, and asks made for the person that wait for their OK (a guest's was told as their
        comment), as the agents announce them (`pagefellow.agents.CHANGED`)."""
        async for news in self.watcher.subscribe():
            if not (asks := [item for item in news if item.startswith(CHANGED)]):
                continue
            for ask in await asyncio.to_thread(self.agents.moved_on, asks):
                if ask.run.status != "failed":
                    self._failed.discard(ask.run.id)
                elif ask.run.id not in self._failed:
                    self._failed.add(ask.run.id)
                    title = await asyncio.to_thread(self._title, ask.page)
                    self._spawn(self.send(of_failed(title, ask.page, ask.thread, ask.run)))
                if ask.run.status == "waiting" and not ask.run.guest and ask.run.id not in self._waiting:
                    self._waiting.add(ask.run.id)
                    if found := await asyncio.to_thread(self._asking, ask.page, ask.thread, ask.run.comment):
                        title = await asyncio.to_thread(self._title, ask.page)
                        self._spawn(self.send(of_waiting(title, ask.page, ask.thread, found)))

    def _asking(self, page: str, thread: str, comment: str) -> Comment | None:
        """The comment that asks, if it's still there."""
        try:
            return next((c for c in self.comments.thread(page, thread).comments if c.id == comment), None)
        except (PageNotFound, ThreadNotFound):
            return None

    def _title(self, page: str) -> str:
        try:
            return self.pages.get(page).title
        except PageNotFound:
            return page

    def _post(self, message: Message) -> None:
        """Sends from any thread: routes and agents' tools write comments in threads of their own."""
        if self._loop is None:
            return  # not started
        with contextlib.suppress(RuntimeError):  # the loop has closed: Pagefellow is stopping
            self._loop.call_soon_threadsafe(lambda: self._spawn(self.send(message)))

    def _spawn(self, work: Coroutine) -> None:
        task = asyncio.get_running_loop().create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # ---- Sending -----------------------------------------------------------------------------------------------

    async def send(self, message: Message) -> None:
        """To every device; one that's gone is forgotten, one that fails is in the log."""
        devices = await asyncio.to_thread(self.devices)
        await asyncio.gather(*(self._send(device, message) for device in devices))

    async def _send(self, device: Device, message: Message) -> None:
        service = urlsplit(device.endpoint).hostname
        try:
            answer = await self._deliver(device, message)
        except httpx2.HTTPError as error:
            log.warning("A notification didn't reach %s: %s", service, error)
            return
        if answer.status_code in GONE:
            await asyncio.to_thread(self._gone, device, answer.status_code)
        elif answer.is_error:
            log.warning("%s didn't take a notification: %s %s", service, answer.status_code, answer.text[:200])

    async def _deliver(self, device: Device, message: Message) -> httpx2.Response:
        assert self._client, "not started"
        at = urlsplit(device.endpoint)
        claims = {"aud": f"{at.scheme}://{at.netloc}", "sub": contact(device.origin), "exp": int(time.time()) + SIGNED_FOR}
        headers = {
            **self.vapid.sign(claims),
            "TTL": str(TTL),
            "Urgency": "high",  # a phone asleep is woken for it, as for a chat app's message
            "Topic": topic(message.tag),
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
        }
        return await self._client.post(device.endpoint, content=seal(message, device), headers=headers)

    async def test(self, endpoint: str) -> None:
        """A notification to one device, shown even while the app is open there: whether it all works."""
        device = next((d for d in await asyncio.to_thread(self.devices) if d.endpoint == endpoint), None)
        if device is None:
            raise DeviceNotFound
        said = f"{NAME} will tell this device when an agent answers, a guest writes or an ask fails."
        try:
            answer = await self._deliver(device, Message("Notifications are on", said, "/", "test", always=True))
        except httpx2.HTTPError as error:
            raise PushRefused(None, str(error)) from error
        if answer.status_code in GONE:
            await asyncio.to_thread(self._gone, device, answer.status_code)
            raise DeviceNotFound
        if answer.is_error:
            raise PushRefused(answer.status_code, answer.text[:200])
