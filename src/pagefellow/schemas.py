"""What the core API returns: the shapes the web (and later agents) get for pages, folders and the person.

FastAPI fits the returned objects to these models, so a field that isn't
listed here (like a page's content inside the tree) never goes out. Each feature keeps its own beside its
routes (`pagefellow.comments.schemas`, `pagefellow.sources.schemas`, …); what connectors return lives in
`pagefellow.views`.
"""

from typing import Literal

from pydantic import BaseModel

from pagefellow.agents import AgentAsk


class Info(BaseModel):
    """Which hub this is: shown in the sidebar so dev is never mistaken for prod."""

    env: Literal["dev", "prod"]
    commit: str | None  # short id of the commit being served


class PageLink(BaseModel):
    path: str
    title: str
    locked: bool = False  # for agents: they may read it, not change it (`locked: true` in its front matter)
    icon: str | None = None  # shown before its title: an emoji, or an image's /.files/ address (`icon:` in its front matter)


class Lock(BaseModel):
    locked: bool


class GuestAccess(BaseModel):
    """What a guest may do on a page (the most generous of the shares covering it)."""

    comments: bool  # comment and reply
    live: list[str] | None  # connectors whose blocks run for them: None none, ["*"] every one
    see_comments: bool  # the comments already there (else only their own threads)
    see_editors: bool  # who edited: the byline, the version history
    edit: bool = False  # change the text (not its live blocks)
    agent: Literal["off", "approve", "run"] = "off"  # ask @agent in a comment: no, with the person's OK, yes
    resolve: bool = False  # resolve (and reopen) the threads they started


class Page(PageLink):
    content: str  # Markdown
    version: str  # a hash of the content; edits say which version they started from
    access: GuestAccess | None = None  # a guest's: what they may do here (None for the person)


class Me(BaseModel):
    """Who's using Pagefellow: the person (guest false), or a guest, by their email."""

    guest: bool
    email: str | None
    # What people sign in through, as it's called ("Cloudflare Access"; `pagefellow.signin`); None on a hub
    # without a sign-in: it's the person's alone, and can't let in anyone something is shared with.
    signin: str | None = None
    agents: bool  # comments can ask @agent here (`pagefellow.agents`); a guest's, where a share lets them
    recordings: bool = False  # they can record here (`pagefellow.recordings`): the person only
    # The key a device subscribes to notifications with, where Pagefellow sends them (`pagefellow.notifications`): the person only
    notifications: str | None = None
    adding_in: list[str] = []  # a guest's: the folders ("" the top) and pages they may add pages inside


class NewPage(BaseModel):
    path: str  # a folder is made by creating its index page: `notes/index`
    content: str


class PageEdit(BaseModel):
    content: str
    base: str  # the version the edit started from; refused (409) if the page changed since


class Move(BaseModel):
    to: str  # the new path


class EditConflict(BaseModel):
    """The page changed since the edit's base version: here it is now, to merge with."""

    detail: Page


class Folder(BaseModel):
    name: str
    path: str  # "" for the content folder itself
    title: str  # its index page's title, else its name
    space: bool  # a space: a project with a page tree of its own
    icon: str | None = None  # its index page's icon
    folders: list["Folder"]  # by title
    pages: list[PageLink]  # the folder's index page first, then by title
    order: list[str]  # its folders (`name/`) and pages (`name`, not its index), in the order they show


class FolderChange(BaseModel):
    """How a folder shows; what's left out stays as it is."""

    order: list[str] | None = None  # its folders (`name/`) and pages (`name`), in the order they show
    space: bool | None = None


class SearchMatch(BaseModel):
    line: int  # 1-based, in the page's file
    text: str


class SearchHit(BaseModel):
    path: str
    title: str
    matches: list[SearchMatch]
    icon: str | None = None


class ContentChange(BaseModel):
    """What open pages are told. The pages (or folders) whose files changed, to load again where they
    show; `.pagefellow` stands for Pagefellow's own state (what's starred, recent or read). And the asks of
    @agent that moved on, as they are now: an agent's every step, so nothing is loaded for those."""

    paths: list[str]
    asks: list[AgentAsk] = []


# Who wrote something: a comment (`pagefellow.comments`), a version of a page (`pagefellow.history`).
class Author(BaseModel):
    name: str
    agent: bool  # an AI agent, not a person
    guest: bool = False  # someone something was shared with (named by their email)


class LinkTitle(BaseModel):
    title: str | None  # the web page's title; None: it has none, or couldn't be reached
