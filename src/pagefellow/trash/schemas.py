"""What the trash routes return (`pagefellow.trash.routes`)."""

from datetime import datetime

from pydantic import BaseModel

from pagefellow import trash


class Trashed(BaseModel):
    """A deleted page in the trash (`pagefellow.trash`), with the pages inside it if it had any."""

    id: str
    path: str  # where it was
    title: str
    folder: bool  # it had pages inside, which went with it
    pages: int  # how many pages went, itself included
    at: datetime  # when it was deleted
    until: datetime  # when it goes for good
    tasks: int = 0  # scheduled tasks on its pages, which wait with it (`pagefellow.state`)

    @classmethod
    def of(cls, item: trash.Trashed, tasks: dict[str, int]) -> "Trashed":
        """An item as it's sent, with how many tasks wait with it (`State.tasks_in_trash`)."""
        return cls(
            id=item.id,
            path=item.path,
            title=item.title,
            folder=item.folder,
            pages=item.pages,
            at=item.at,
            until=item.until,
            tasks=tasks.get(item.id, 0),
        )


class Restored(BaseModel):
    path: str  # the page's path now: where it was, or numbered beside it if that was taken meanwhile
