"""The notifications' part of the API, the person's only: a device turns them on or off, and asks for a test.
A subscription's address goes in the body, never the address bar: it's kept like a key, and logs show paths."""

from typing import TYPE_CHECKING, Annotated

from fastapi import APIRouter, Header

from pagefellow.api import refuse
from pagefellow.notifications import schemas
from pagefellow.notifications.push import Device, DeviceNotFound, InvalidDevice, PushRefused

if TYPE_CHECKING:
    from pagefellow.notifications.push import WebPush

ERROR_HANDLERS = {InvalidDevice: refuse(422), DeviceNotFound: refuse(404), PushRefused: refuse(502)}


def router(push: "WebPush") -> APIRouter:
    api = APIRouter()

    @api.put("/notifications/devices", status_code=204)
    def add_device(subscription: schemas.PushSubscription, origin: Annotated[str | None, Header()] = None) -> None:
        """This device gets notifications (again, with its subscription as it is now)."""
        push.add(Device(subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, origin or ""))

    @api.delete("/notifications/devices", status_code=204)
    def forget_device(device: schemas.PushDevice) -> None:
        push.forget(device.endpoint)

    @api.post("/notifications/test", status_code=204)
    async def test_device(device: schemas.PushDevice) -> None:
        await push.test(device.endpoint)

    return api
