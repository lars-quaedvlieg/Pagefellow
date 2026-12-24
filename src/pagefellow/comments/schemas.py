"""What the comment routes return and take (`pagefellow.comments.routes`)."""

from typing import Annotated, Literal

from pydantic import BaseModel, StringConstraints

from pagefellow.agents import AgentChoice, AgentRun, Effort
from pagefellow.schemas import Author

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class Anchor(BaseModel):
    """Where a comment sits: its text, some context around it, and where it was (a hint)."""

    quote: str
    prefix: str
    suffix: str
    start: int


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
    servers: list[str] | None = None  # … and which of the person's MCP servers it got (None: all, or not known)
    read_only: bool = False  # … only to read with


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


class ThreadChange(BaseModel):
    resolved: bool
