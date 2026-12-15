"""What the version history's routes return (`pagefellow.history.routes`)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

from pagefellow.schemas import Author


class Version(BaseModel):
    id: str  # the commit
    at: datetime
    author: Author
    change: Literal["created", "edited", "moved"]
    moved_from: str | None  # the page it was before a move
    restored: bool  # this change went back to an earlier version


class PageHistory(BaseModel):
    versions: list[Version]  # newest first
    pending: bool  # changed since the newest version: the history records after a minute of quiet


class VersionText(BaseModel):
    content: str
    previous: str | None  # the version before it (to show what the change did); None where the page began
