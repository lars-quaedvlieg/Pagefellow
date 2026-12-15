"""What the API returns: the shapes the web (and later agents) get.

FastAPI fits the returned objects to these models, so a field that isn't
listed here (like a page's content inside the tree) never goes out. What
connectors return lives in `pagefellow.views`.
"""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StringConstraints

from pagefellow.agents import AgentAsk, AgentChoice, AgentRun, Effort
from pagefellow.views import Panel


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
    # Those of `people` Pagefellow's sign-in won't let in yet (`pagefellow.guest_list`); None where it doesn't
    # keep track of that, or Pagefellow has no sign-in (the dev hub).
    waiting: list[str] | None = None
    created: str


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


class ConnectorInfo(BaseModel):
    name: str  # the fence language that embeds it
    title: str
    description: str
    refresh: int | None  # seconds between runs; None: only on load (or live)
    live: bool  # it sends new data by itself, as it comes
    config: dict[str, Any]  # JSON Schema of the block's config


class ConnectorRun(BaseModel):
    source: str  # the block's config text (YAML)


class ConnectorProblem(BaseModel):
    """Why a block couldn't show its data: a config to fix, or a failure while fetching."""

    message: str
    problems: list[str] = []  # one line per config mistake


class ConnectorFailure(BaseModel):
    detail: ConnectorProblem


# ---- Live blocks: messages over the /api/live WebSocket (see pagefellow.live) ---------------------
# Not routes, so `pagefellow.openapi` adds them to the schema the frontend's types come from.


class Watch(BaseModel):
    """Start sending a block's updates. `block` is the browser's name for it, echoed in updates."""

    type: Literal["watch"] = "watch"
    block: str
    connector: str
    source: str  # the block's config text
    page: str | None = None  # the page it's on (a guest may only start blocks of pages shared with them)


class Unwatch(BaseModel):
    type: Literal["unwatch"] = "unwatch"
    block: str


class Rerun(BaseModel):
    """Run the block again now (a live one starts over)."""

    type: Literal["rerun"] = "rerun"
    block: str


LiveRequest = Annotated[Watch | Unwatch | Rerun, Field(discriminator="type")]


class LiveUpdate(BaseModel):
    """What a watched block shows now: its latest data, and why it couldn't update, if it couldn't."""

    block: str
    panel: Panel | None
    problem: ConnectorProblem | None
    at: datetime


# ---- Comments (see pagefellow.comments) ----------------------------------------------------------

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class Anchor(BaseModel):
    """Where a comment sits: its text, some context around it, and where it was (a hint)."""

    quote: str
    prefix: str
    suffix: str
    start: int


class Author(BaseModel):
    name: str
    agent: bool  # an AI agent, not a person
    guest: bool = False  # someone something was shared with (named by their email)


class Comment(BaseModel):
    id: str
    author: Author
    created: str  # ISO 8601, UTC
    body: str
    parent: str | None = None  # the comment it follows (None: the one before it; the first comment: none)
    run: str | None = None  # the @agent run it's the answer of
    schedule: str | None = None  # the scheduled task it's the ask of (its prompt, posted when it came due)


class Suggestion(BaseModel):
    """A change an agent proposes for a thread's text: accepted or rejected by the person."""

    original: str  # the text it replaces, as it was (if the page's text there changed since, it's out of date)
    replacement: str  # what that text becomes
    outcome: Literal["accepted", "rejected"] | None = None


class ThreadOrigin(BaseModel):
    """The agent's answer in another thread a thread goes on from: its asks of @agent fork that
    answer's conversation."""

    page: str  # where that thread is now
    thread: str
    comment: str  # the answer
    run: str  # the run that gave it
    title: str | None = None  # its page's title (None: the page is gone)
    said: str | None = None  # how the answer starts (None: it's gone)
    model: str | None = None  # what the answer ran with: the default for this thread's first ask
    effort: Effort | None = None


class Continuation(BaseModel):
    """A thread that goes on from one of this thread's answers."""

    comment: str  # the answer here
    page: str
    title: str
    thread: str
    said: str  # how it starts


class Thread(BaseModel):
    id: str
    anchor: Anchor | None  # None: about the whole page
    resolved: bool
    comments: list[Comment]  # the first opens the thread; the rest are replies
    suggestion: Suggestion | None = None  # a proposed change to its text
    runs: list[AgentRun] = []  # its comments' asks of @agent, oldest first
    origin: ThreadOrigin | None = None  # the answer in another thread it goes on from
    continued: list[Continuation] = []  # threads that go on from its answers


class InboxThread(BaseModel):
    """A thread in the person's inbox: every thread on every page, in one place."""

    page: str
    title: str  # the page's
    icon: str | None = None  # the page's
    read: str | None  # up to when the person read it: the newest comment or run they saw (None: never opened)
    version: str  # the thread's: another one as soon as anything in it changes
    thread: Thread | None  # None: the device has this version (`InboxHeld`)


class InboxHeld(BaseModel):
    """What a device has of the inbox already: the versions of its threads."""

    versions: list[str]


class ThreadRead(BaseModel):
    page: str
    thread: str
    up_to: str | None  # the newest comment's or run's time the person saw; None: unread again


class AnswerRef(BaseModel):
    """An agent's answer in a thread."""

    page: str
    thread: str
    comment: str


class NewThread(BaseModel):
    body: Text
    anchor: Anchor | None = None
    id: str | None = None  # chosen by the browser (written offline): posting it again changes nothing
    comment: str | None = None  # its first comment's id, likewise
    agent: AgentChoice | None = None  # if it asks @agent, what the agent runs with (else the asker's default)
    origin: AnswerRef | None = None  # an agent's answer in another thread it goes on from (the person's only)


class Reply(BaseModel):
    body: Text
    id: str | None = None  # chosen by the browser (written offline): posting it again changes nothing
    parent: str | None = None  # the comment it follows: a branch from there (None: the thread's latest)
    agent: AgentChoice | None = None  # if it asks @agent, what the agent runs with (else what the step it follows ran with)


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


class ThreadChange(BaseModel):
    resolved: bool


# ---- Versions of a page (see pagefellow.versions) -------------------------------------------------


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


# ---- Files in pages (see pagefellow.files) ---------------------------------------------------------


class StoredFile(BaseModel):
    name: str
    url: str  # what a page links to, e.g. /.files/chart-3f9a2c1b.png


class LinkTitle(BaseModel):
    title: str | None  # the web page's title; None: it has none, or couldn't be reached


# ---- Sources: what pages cite (see pagefellow.sources), in CSL-JSON's own names --------------------

SourceType = Literal[
    "article-journal",
    "paper-conference",
    "article",
    "book",
    "chapter",
    "report",
    "thesis",
    "webpage",
    "post-weblog",
    "software",
    "dataset",
    "motion_picture",
]


class Name(BaseModel):
    family: str | None = None
    given: str | None = None
    literal: str | None = None  # an organisation's name, or a name that doesn't split


class Issued(BaseModel):
    date_parts: list[list[int]] | None = Field(None, alias="date-parts")  # [[year, month?, day?]]
    literal: str | None = None

    model_config = {"populate_by_name": True, "serialize_by_alias": True}


class Source(BaseModel):
    """A paper, book or web page, as CSL-JSON writes it (Pandoc and Zotero read the library as it is)."""

    id: str = ""  # its key: pages cite it as [@id]; made when it's added
    type: SourceType = "article"
    title: str
    author: list[Name] = []
    issued: Issued | None = None
    container_title: str | None = Field(None, alias="container-title")  # the journal, conference or site
    publisher: str | None = None
    volume: str | None = None
    issue: str | None = None
    page: str | None = None
    DOI: str | None = None
    URL: str | None = None
    abstract: str | None = None
    note: str | None = None

    model_config = {"populate_by_name": True, "serialize_by_alias": True}


class Library(BaseModel):
    sources: list[Source]  # by key
    cited: dict[str, list[str]]  # key → the pages citing it, in tree order (keys no source has too)


class SourceLookup(BaseModel):
    identifier: str  # a DOI, an arXiv link or id, or a web address


class FoundSource(BaseModel):
    source: Source  # not in the library yet
    existing: str | None = None  # the key it's in the library as already, if it is
