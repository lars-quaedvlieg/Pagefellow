"""What the sharing routes return and take (`pagefellow.sharing.routes`)."""

from typing import Literal

from pydantic import BaseModel


class ShareSettings(BaseModel):
    comments: bool = False
    live: list[str] | None = None  # None: no live blocks for guests; ["*"]: every connector
    see_comments: bool = False
    see_editors: bool = False
    edit: bool = False  # change the text (not its live blocks, not a page locked for agents)
    agent: Literal["off", "approve", "run"] = "off"  # ask @agent in a comment: no, with the person's OK, yes
    add_pages: bool = False  # with edit: add pages inside (never move or delete one)
    resolve: bool = False  # resolve (and reopen) the threads they started


class ShareChange(ShareSettings):
    people: list[str]  # emails


class Shared(ShareSettings):
    """A folder ("" is the top) or page shared with people, its settings, and when each last looked."""

    kind: Literal["folder", "page"]
    path: str
    title: str
    people: list[str]
    visits: dict[str, str]  # email → their latest visit (ISO 8601)
    # Those of `people` Pagefellow's sign-in won't let in yet (`pagefellow.sharing.guest_list`); None where it doesn't
    # keep track of that, or Pagefellow has no sign-in (the dev hub).
    waiting: list[str] | None = None
    created: str
    # Nothing is there any more (the page, or every page of the folder, was moved away outside Pagefellow or
    # deleted): its guests see nothing, and the share is only there to be removed.
    gone: bool = False
