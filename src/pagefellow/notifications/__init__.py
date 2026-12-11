"""Notifications on the person's devices: what comes into their inbox while Pagefellow isn't open there (an
agent's or a guest's comment, an ask that failed) shows on their phone or computer like any app's. An
optional part. This module is all the rest of Pagefellow knows of it: `Notifications`, as it is here a hub
that notifies no one (`PAGEFELLOW_PUSH_KEY` not set): its routes aren't there, and the app doesn't offer
them. `pagefellow.notifications.push.WebPush` is the one that notifies. Only what puts Pagefellow together
(`pagefellow.app`) reaches past this module, to pick one by how Pagefellow is set up
(`pagefellow.notifications.config`).
"""

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from fastapi import FastAPI

__all__ = ["Notifications"]


class Notifications:
    """What Pagefellow asks of its notifications; as it is, a hub that sends none."""

    # The key a device subscribes with (Web Push's application server key: a P-256 public key,
    # base64url): the app offers notifications where there's one (`schemas.Me.notifications`).
    key: str | None = None

    def mount(self, app: "FastAPI") -> None:
        """Adds the person's routes under /api (never the guests'). Before the API's own: the last of those takes every path."""

    def start(self) -> None:
        """Pagefellow has started."""

    async def stop_working(self) -> None:
        """Pagefellow is stopping."""
