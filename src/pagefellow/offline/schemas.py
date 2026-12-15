"""What a device fetches to keep the app working offline (`pagefellow.offline.routes`)."""

from pydantic import BaseModel, Field

from pagefellow.comments.schemas import Thread
from pagefellow.schemas import Page


class OfflineIndex(BaseModel):
    """What a device keeps for offline use, as it is now: it fetches only what changed since."""

    pages: dict[str, str]  # path → version
    comments: dict[str, str]  # path → a hash of its comments (pages with none aren't listed)
    files: list[str]  # every /.files/… address a page shows or links to


class OfflineWanted(BaseModel):
    """Pages and comments a device asks for at once (what changed since it last caught up)."""

    pages: list[str] = Field(default=[], max_length=200)
    comments: list[str] = Field(default=[], max_length=200)  # the pages whose comments it wants


class OfflinePages(BaseModel):
    pages: list[Page]  # those still there
    comments: dict[str, list[Thread]]  # page → its threads
