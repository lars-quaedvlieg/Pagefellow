"""What the trash routes return (`pagefellow.trash.routes`)."""

from datetime import datetime

from pydantic import BaseModel


class Trashed(BaseModel):
    """A deleted page in the trash (`pagefellow.trash`), with the pages inside it if it had any."""

    id: str
    path: str  # where it was
    title: str
    folder: bool  # it had pages inside, which went with it
    pages: int  # how many pages went, itself included
    at: datetime  # when it was deleted
    until: datetime  # when it goes for good


class Restored(BaseModel):
    path: str  # the page's path now: where it was, or numbered beside it if that was taken meanwhile
