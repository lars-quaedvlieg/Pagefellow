"""Notifications: what comes into the person's inbox (an agent's answer, a guest's comment, an ask that failed)
reaches the devices they turned them on for, through each browser's push service, encrypted for that device."""

import json
import os
import stat
import time
from pathlib import Path

import http_ece
import httpx2
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from people import ADA, signed_in, visitor
from py_vapid import Vapid02
from py_vapid.utils import b64urlencode
from test_agent_runs import FakeLauncher, Run, answering, wait_for
from test_sharing import share

from pagefellow.agents.config import AgentsConfig
from pagefellow.app import create_app
from pagefellow.history import Author
from pagefellow.notifications.config import NotificationsConfig
from pagefellow.notifications.messages import inbox_url, plain

HUB = "https://pages.example.com"
SAM = Author("Sam", agent=False)  # the person  # where the person's browser has Pagefellow open


class PushService:
    """Stands in for browsers' push services: keeps what's posted, and answers `status`."""

    def __init__(self):
        self.got: list[httpx2.Request] = []
        self.status = 201
        self.gone: set[str] = set()  # subscriptions it no longer has

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        self.got.append(request)
        status = 410 if str(request.url) in self.gone else self.status
        return httpx2.Response(status, text="" if status < 400 else "Not for you")

    def to(self, browser: "Browser") -> list[httpx2.Request]:
        return [request for request in self.got if str(request.url) == browser.endpoint]


class Browser:
    """A device's browser: its subscription, and what it reads of a message (it alone can)."""

    def __init__(self, name: str = "phone"):
        self.endpoint = f"https://push.example.net/send/{name}"
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.auth = os.urandom(16)

    def subscription(self) -> dict:
        point = self.key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        return {"endpoint": self.endpoint, "expirationTime": None, "keys": {"p256dh": b64urlencode(point), "auth": b64urlencode(self.auth)}}

    def read(self, request: httpx2.Request) -> dict:
        return json.loads(http_ece.decrypt(request.content, private_key=self.key, auth_secret=self.auth, version="aes128gcm"))


def notifying(content: Path, certs: str, tmp_path: Path, service: PushService, launcher: FakeLauncher | None = None):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text("<div id=root></div>")
    agents = AgentsConfig(launcher, logs=tmp_path / "runs") if launcher else None
    config = NotificationsConfig(tmp_path / "keys" / "push.pem", httpx2.MockTransport(service.handle))
    return create_app(content, dist, signin=signed_in(certs), agents_config=agents, notifications_config=config)


def turn_on(local: TestClient, browser: Browser) -> None:
    same_site = {"Origin": HUB, "Sec-Fetch-Site": "same-origin"}  # as the person's browser sends it, from the app
    answer = local.put("/api/notifications/devices", json=browser.subscription(), headers=same_site)
    assert answer.status_code == 204, answer.text


def comments_url(page: str = "notes/fourier") -> str:
    return f"/api/comments?page={page}"


@pytest.fixture
def service() -> PushService:
    return PushService()


def test_a_hub_without_a_key_offers_no_notifications(hub):
    _, local = hub
    assert local.get("/api/me").json()["notifications"] is None
    assert local.put("/api/notifications/devices", json=Browser().subscription()).status_code in (404, 405)


def test_the_key_is_made_once_and_only_its_owner_can_read_it(content: Path, certs: str, tmp_path: Path, service: PushService):
    with TestClient(notifying(content, certs, tmp_path, service)) as local:
        key = local.get("/api/me").json()["notifications"]
    file = tmp_path / "keys" / "push.pem"
    assert stat.S_IMODE(file.stat().st_mode) == 0o600 and stat.S_IMODE(file.parent.stat().st_mode) == 0o700
    point = Vapid02.from_pem(file.read_bytes()).public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    assert key == b64urlencode(point)
    with TestClient(notifying(content, certs, tmp_path, service)) as local:  # started again: the same key, so devices stay subscribed
        assert local.get("/api/me").json()["notifications"] == key


def test_an_agents_answer_reaches_each_device_encrypted_for_it_alone(content: Path, certs: str, tmp_path: Path, service: PushService):
    phone, laptop = Browser("phone"), Browser("laptop")
    launcher = FakeLauncher(answering("**Done**: the `sign` was wrong, see [the proof](notes/proof)."))
    with TestClient(notifying(content, certs, tmp_path, service, launcher)) as local:
        key = local.get("/api/me").json()["notifications"]
        turn_on(local, phone)
        turn_on(local, laptop)
        thread = local.post(comments_url(), json={"body": "@agent check the sign"}).json()  # the person's own: not told
        wait_for(lambda: len(service.got) == 2)
    [to_phone], [to_laptop] = service.to(phone), service.to(laptop)
    message = phone.read(to_phone)
    assert message == {
        "title": "Fourier",
        "body": "Agent: Done: the sign was wrong, see the proof.",
        "url": f"/.inbox/{thread['id']}/notes/fourier",
        "tag": f"notes/fourier#{thread['id']}",
        "always": False,
    }
    assert laptop.read(to_laptop) == message
    with pytest.raises(http_ece.ECEException):  # the laptop can't read the phone's
        laptop.read(to_phone)

    headers = to_phone.headers
    assert headers["Content-Encoding"] == "aes128gcm" and headers["TTL"] == "86400" and headers["Urgency"] == "high"
    assert len(headers["Topic"]) == 32  # the same for every message about this thread
    scheme, token = headers["Authorization"].split(" ", 1)
    parts = dict(part.split("=", 1) for part in token.split(","))
    assert scheme == "vapid" and parts["k"] == key and Vapid02.verify(headers["Authorization"])
    claims = jwt.decode(parts["t"], options={"verify_signature": False})
    assert claims["aud"] == "https://push.example.net" and claims["sub"] == HUB


def test_a_guests_comment_is_told_and_guests_get_no_notifications_themselves(
    content: Path, certs: str, tmp_path: Path, service: PushService
):
    phone = Browser()
    app = notifying(content, certs, tmp_path, service)
    with TestClient(app) as local:
        turn_on(local, phone)
        share(local, "page", "notes/fourier", [ADA], comments=True)
        ada = visitor(app, ADA)
        assert ada.get("/api/me").json()["notifications"] is None
        assert ada.put("/api/notifications/devices", json=Browser("adas").subscription()).status_code in (403, 404, 405)
        assert ada.post(comments_url(), json={"body": "Lovely page"}).status_code == 201
        wait_for(lambda: service.got)
    [request] = service.got
    assert phone.read(request)["body"] == f"{ADA}: Lovely page"


def test_an_ask_that_failed_is_told(content: Path, certs: str, tmp_path: Path, service: PushService):
    def failing(run: Run, command: list[str]) -> list[dict]:
        (tmp_path / "runs" / f"{run.id}.err").write_text("Error: something broke\n")
        return [{"type": "system", "subtype": "init", "session_id": "s"}]

    phone = Browser()
    with TestClient(notifying(content, certs, tmp_path, service, FakeLauncher(failing))) as local:
        turn_on(local, phone)
        local.post(comments_url(), json={"body": "@agent go"})
        wait_for(lambda: service.got)
    [request] = service.got
    assert phone.read(request)["body"] == "The agent couldn't answer: It stopped before answering: Error: something broke"


def test_a_device_turned_off_or_gone_gets_nothing_more(
    content: Path, certs: str, tmp_path: Path, service: PushService, caplog: pytest.LogCaptureFixture
):
    kept, off, gone = Browser("kept"), Browser("off"), Browser("gone")
    app = notifying(content, certs, tmp_path, service)
    with TestClient(app) as local:
        for browser in (kept, off, gone):
            turn_on(local, browser)
        assert local.request("DELETE", "/api/notifications/devices", json={"endpoint": off.endpoint}).status_code == 204
        share(local, "page", "notes/fourier", [ADA], comments=True)
        ada = visitor(app, ADA)

        service.gone.add(gone.endpoint)  # e.g. the person cleared the browser's data
        ada.post(comments_url(), json={"body": "One"})
        wait_for(lambda: len(service.got) == 2)
        ada.post(comments_url(), json={"body": "Two"})
        wait_for(lambda: len(service.got) == 3)
    assert len(service.to(kept)) == 2 and not service.to(off) and len(service.to(gone)) == 1
    # Only the one its push service dropped is in the log (2026-12-12: devices went, and nothing said when)
    [said] = [record.getMessage() for record in caplog.records if record.name == "pagefellow.notifications.push"]
    assert said.startswith("Forgot a device turned on at ") and "says it's gone (410)" in said


def test_a_test_shows_on_the_device_even_while_the_app_is_open(content: Path, certs: str, tmp_path: Path, service: PushService):
    phone = Browser()
    with TestClient(notifying(content, certs, tmp_path, service)) as local:
        assert local.post("/api/notifications/test", json={"endpoint": phone.endpoint}).status_code == 404
        turn_on(local, phone)
        assert local.post("/api/notifications/test", json={"endpoint": phone.endpoint}).status_code == 204
        message = phone.read(service.got[0])
        assert message["always"] and message["title"] == "Notifications are on" and message["url"] == "/"

        service.status = 403  # e.g. a subscription made with another key
        refused = local.post("/api/notifications/test", json={"endpoint": phone.endpoint})
        assert refused.status_code == 502 and "403: Not for you" in refused.json()["detail"]


@pytest.mark.parametrize(
    "change",
    [
        {"endpoint": "http://push.example.net/plain"},
        {"keys": {"p256dh": b64urlencode(b"\x04" + bytes(10)), "auth": b64urlencode(bytes(16))}},
        {
            "keys": {"p256dh": b64urlencode(b"\x04" + bytes(64)), "auth": b64urlencode(bytes(16))}
        },  # the right length, but no point on the curve
        {"keys": {"p256dh": Browser().subscription()["keys"]["p256dh"], "auth": "not base64!"}},
    ],
)
def test_what_isnt_a_subscription_is_refused(content: Path, certs: str, tmp_path: Path, service: PushService, change: dict):
    with TestClient(notifying(content, certs, tmp_path, service)) as local:
        answer = local.put("/api/notifications/devices", json={**Browser().subscription(), **change})
    assert answer.status_code == 422 and "isn't a subscription" in answer.json()["detail"]


def test_an_ask_made_for_the_person_that_waits_for_their_ok_is_told_once(content: Path, certs: str, tmp_path: Path, service: PushService):
    phone = Browser()
    with TestClient(notifying(content, certs, tmp_path, service, FakeLauncher(lambda run, command: []))) as local:
        turn_on(local, phone)
        app = local.app.state
        heard = "@agent look it up\n\nFrom this recording: “Agent, look it up.”"
        with app.agents.to_approve("heard-ask"):  # as a recording's write-up posts it (`pagefellow.recordings.recorder`)
            app.agents.comments.start("notes/fourier", heard, SAM, None, None, "heard-ask")
        wait_for(lambda: service.got)
        local.post(comments_url(), json={"body": "Mine, which isn't told"})
        time.sleep(0.3)
    [request] = service.got
    assert phone.read(request)["body"] == "Waiting for your OK: look it up From this recording: “Agent, look it up.”"


def test_a_message_is_a_short_line_of_plain_text_and_its_thread_in_the_inbox():
    assert plain("# Done\n\n```py\nx = 1\n```\n- **one** and `two`\n- see [it](a/b)", 100) == "Done one and two see it"
    assert plain("word " * 100, 20) == "word word word word…"
    assert inbox_url("notes/a b", "t1") == "/.inbox/t1/notes/a%20b"
