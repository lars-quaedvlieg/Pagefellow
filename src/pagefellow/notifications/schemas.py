"""What the notifications' routes take."""

from pydantic import BaseModel


class PushKeys(BaseModel):
    p256dh: str  # the browser's public key (base64url)
    auth: str  # its secret (base64url)


class PushSubscription(BaseModel):
    """A device's subscription to notifications, as its browser gives it (`PushSubscription.toJSON()`)."""

    endpoint: str
    keys: PushKeys


class PushDevice(BaseModel):
    """A device that gets notifications, by its subscription's address."""

    endpoint: str
