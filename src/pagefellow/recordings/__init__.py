"""Recordings in Pagefellow: talk, and it's written down as you go, then kept as a page. An optional part.

This module is all the rest of Pagefellow knows of it: `Recordings`, which as it is here is a hub without
them: no button in the app, no routes. `pagefellow.recordings.recorder.Recorder` is the one that records. Only
what puts Pagefellow together (`pagefellow.app`) reaches past this module, to pick one by how Pagefellow is set up
(`pagefellow.recordings.config`): a test sees to that, as for `pagefellow.agents`.
"""

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from fastapi import FastAPI

__all__ = ["Recordings"]


class Recordings:
    """What Pagefellow asks of its recordings; as it is, a hub without any."""

    on = False  # the person can record here: the app offers it (`schemas.Me.recordings`)

    def mount(self, app: "FastAPI") -> None:
        """Adds its routes to the person's app, before the API's own (the last of those takes every path). Guests get none."""

    def start(self) -> None:
        """Pagefellow has started."""

    async def stop_working(self) -> None:
        """Pagefellow is stopping."""
