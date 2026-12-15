"""What the files route returns (`pagefellow.files.routes`)."""

from pydantic import BaseModel


class StoredFile(BaseModel):
    name: str
    url: str  # what a page links to, e.g. /.files/chart-3f9a2c1b.png
