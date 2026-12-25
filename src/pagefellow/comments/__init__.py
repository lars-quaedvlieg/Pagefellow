"""Comments on pages: threads on a passage (or on the whole page) with replies, resolved when done,
written by a person (in the browser) or an agent (through the MCP server, `pagefellow.mcp_server`).

A thread is a tree: each reply follows a comment (`Comment.parent`), so replies can branch off an
earlier step (an @agent answer asked again from there, `pagefellow.agents`); a path from the first
comment to a last one is one branch. Comments from before branching have no parent: each follows
the one before it, so old threads are one path.

They live beside the page, never in its Markdown: `.comments/<page>.json` in the content folder —
hidden from the page tree, in the content folder's history like the pages — and they move and go
with their page. A thread's anchor follows its text through every edit saved through Pagefellow
(see `anchors.py`); if its text is deleted, the thread stays, on text that's gone.
"""

import json
import re
import secrets
import threading
from collections.abc import Callable, Collection
from dataclasses import asdict, dataclass, fields, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

from pagefellow.comments.anchors import Anchor, anchor_at, follow, resolve
from pagefellow.history import Author
from pagefellow.pages import Page, PageStore, write_whole

if TYPE_CHECKING:
    from _typeshed import DataclassInstance  # what `fields` takes: any dataclass

FOLDER = ".comments"


class ThreadNotFound(Exception):
    def __init__(self, page: str, thread: str):
        super().__init__(f"No comment thread '{thread}' on '{page}'")


class SuggestionOutdated(ValueError):
    def __init__(self, page: str):
        super().__init__(f"The text this suggestion changes isn't in '{page}' anymore")


class NotASuggestion(ValueError):
    def __init__(self, page: str, thread: str):
        super().__init__(f"Thread '{thread}' on '{page}' isn't a suggestion (or it was decided already)")


class AmbiguousQuote(ValueError):
    def __init__(self, page: str, count: int):
        super().__init__(f"The text to change is in '{page}' {count} times: give more of it, so it's there once")


class UnknownParent(ValueError):
    def __init__(self, page: str, thread: str, parent: str):
        super().__init__(f"Thread '{thread}' on '{page}' has no comment '{parent}' to reply to")


class QuoteNotFound(ValueError):
    def __init__(self, page: str, quote: str):
        super().__init__(f"'{page}' has no text '{quote}' to comment on")


@dataclass(frozen=True)
class Comment:
    id: str
    author: Author
    created: str  # ISO 8601, UTC
    body: str  # Markdown
    parent: str | None = None  # the comment it follows (None: the one before it in the thread; the first: none)
    run: str | None = None  # the @agent run whose answer it is (`pagefellow.agents`)
    schedule: str | None = None  # the scheduled task it's the ask of: its prompt, posted when it came due (`pagefellow.agents.schedules`)


@dataclass(frozen=True)
class Suggestion:
    """A change proposed for a thread's text, like a tracked change: the person accepts or rejects it."""

    original: str  # the text it replaces, as it was: if that changed since, it's out of date
    replacement: str  # what that text becomes
    outcome: Literal["accepted", "rejected"] | None = None


@dataclass(frozen=True)
class Origin:
    """An agent's answer in another thread (maybe on another page) that a thread goes on from: its
    asks of @agent fork that answer's conversation, so the conversation goes on in a thread of its own."""

    page: str  # where that thread was then (an old address of a page that moved still finds it)
    thread: str
    comment: str  # the answer
    run: str  # the @agent run that gave it: its conversation is forked


@dataclass(frozen=True)
class Thread:
    id: str
    anchor: Anchor | None  # None: about the whole page
    resolved: bool
    comments: list[Comment]  # the first one opens the thread; the rest are replies
    suggestion: Suggestion | None = None  # a proposed change to its text (always with an anchor)
    origin: Origin | None = None  # the answer in another thread it goes on from


def parent_of(thread: Thread, comment: Comment) -> str | None:
    """The comment it follows: its own say, else (from before branching) the one before it."""
    if comment.parent is not None:
        return comment.parent
    at = next(i for i, c in enumerate(thread.comments) if c.id == comment.id)
    return thread.comments[at - 1].id if at > 0 else None


def path_to(thread: Thread, comment_id: str) -> list[Comment]:
    """The comments from the thread's first to `comment_id`: one branch, as far as that comment."""
    by_id = {c.id: c for c in thread.comments}
    path: list[Comment] = []
    at: str | None = comment_id
    while at is not None and at in by_id and len(path) <= len(by_id):
        path.append(by_id[at])
        at = parent_of(thread, by_id[at])
    return path[::-1]


def latest_after(thread: Thread, comment_id: str, apart: Collection[str] = ()) -> str:
    """The latest comment on what goes on from `comment_id` (itself, if nothing does): the end of the
    branch last written in, which is the one that shows. `apart`: comments that start a branch of their
    own below it, left out with all that follows them."""
    for comment in reversed(thread.comments):
        path = [c.id for c in path_to(thread, comment.id)]
        if comment_id in path and not any(below in apart for below in path[path.index(comment_id) + 1 :]):
            return comment.id
    return comment_id


def new_id() -> str:
    return secrets.token_urlsafe(6)


ID = re.compile(r"[A-Za-z0-9_-]{6,40}")  # an id a client chose (made offline, so a retry finds it was already posted)


class InvalidId(ValueError):
    def __init__(self, given: str):
        super().__init__(f"'{given}' can't be a comment's id")


def _id_or_new(given: str | None) -> str:
    if given is None:
        return new_id()
    if not ID.fullmatch(given):
        raise InvalidId(given)
    return given


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _known(cls: "type[DataclassInstance]", data: dict[str, Any]) -> dict[str, Any]:
    """What of `data` a dataclass has fields for: a field a newer hub added (dev and prod share the
    files) is left out, not an error."""
    names = {f.name for f in fields(cls)}
    return {k: v for k, v in data.items() if k in names}


def _comment_from(data: dict[str, Any]) -> Comment:
    known = _known(Comment, data)
    known["author"] = Author(**_known(Author, data["author"]))
    return Comment(**known)


def _thread_from(data: dict) -> Thread:
    return Thread(
        id=data["id"],
        anchor=Anchor(**_known(Anchor, data["anchor"])) if data.get("anchor") else None,
        resolved=data.get("resolved", False),
        comments=[_comment_from(c) for c in data["comments"]],
        suggestion=Suggestion(**_known(Suggestion, data["suggestion"])) if data.get("suggestion") else None,
        origin=Origin(**_known(Origin, data["origin"])) if data.get("origin") else None,
    )


def _thread_data(thread: Thread) -> dict:
    """A thread as it's written: a comment's `parent`, `run` and `schedule`, and a thread's `origin`, only
    when it has them, so comments from before stay as they were (and a hub that doesn't know them yet
    still reads them)."""
    data = asdict(thread)
    if data["origin"] is None:
        del data["origin"]
    for comment in data["comments"]:
        for optional in ("parent", "run", "schedule"):
            if comment[optional] is None:
                del comment[optional]
    return data


class CommentStore:
    def __init__(self, pages: PageStore):
        self.pages = pages
        self.root = pages.root / FOLDER
        self._lock = threading.Lock()  # read-change-write of a page's comments mustn't interleave
        # Told of each new comment (a thread's first or a reply), once it's written: `pagefellow.agents`
        # looks for @agent in it.
        self.listeners: list[Callable[[str, Thread, Comment], None]] = []

    def file_of(self, page: str) -> Path:
        return self.root / f"{page}.json"

    def threads(self, page: str) -> list[Thread]:
        # The page must exist (PageNotFound otherwise), and may be asked for by another address: a folder's, or an old one.
        return self._load(self.pages.get(page).path)

    def thread(self, page: str, thread_id: str) -> Thread:
        for thread in self.threads(page):
            if thread.id == thread_id:
                return thread
        raise ThreadNotFound(page, thread_id)

    def open_threads(self) -> list[tuple[str, Thread]]:
        """Every thread not yet resolved, on every page."""
        return [(page, t) for page, t in self.every_thread() if not t.resolved]

    def every_thread(self) -> list[tuple[str, Thread]]:
        """Every thread on every page, resolved ones too (the inbox); also on a folder's page nobody wrote yet."""
        pages = [*self.pages.index.pages(), *self.pages.unwritten()]
        return [(page.path, t) for page in pages for t in self._load(page.path)]

    def written_on(self, page: str) -> str:
        """A page's comments as they're kept, unread: to look for a file's address in (`pagefellow.files`)."""
        file = self.file_of(page)
        return file.read_text(encoding="utf-8") if file.exists() else ""

    def written(self) -> str:
        """Every page's comments, as they're kept."""
        with self._lock:  # none goes between finding it and reading it
            return "\n".join(file.read_text(encoding="utf-8") for file in self.root.rglob("*.json"))

    def start(
        self,
        page: str,
        body: str,
        author: Author,
        anchor: Anchor | None,
        thread_id: str | None = None,
        comment_id: str | None = None,
        origin: Origin | None = None,
        schedule: str | None = None,
    ) -> Thread:
        """A new thread on `anchor`'s text (None: on the whole page); `origin`: the answer in another
        thread it goes on from; `schedule`: the scheduled task whose ask its first comment is. Ids a client
        chose (`thread_id`, `comment_id`: written offline) make it once: if that thread is there already,
        it's returned."""
        if thread_id is not None and (existing := next((t for t in self.threads(page) if t.id == thread_id), None)):
            return existing
        first = Comment(_id_or_new(comment_id), author, _now(), body, schedule=schedule)
        thread = Thread(_id_or_new(thread_id), anchor, False, [first], origin=origin)
        self._change(page, f"Comment on {page}", lambda threads: [*threads, thread], author)
        self._tell(page, thread, thread.comments[0])
        return thread

    def start_on_quote(self, page: str, body: str, author: Author, quote: str) -> Thread:
        """A new thread on the first place `quote` appears in the page (how agents point at text)."""
        text = self.pages.get(page).content
        at = text.find(quote)
        if not quote or at == -1:
            raise QuoteNotFound(page, quote)
        return self.start(page, body, author, anchor_at(text, at, at + len(quote)))

    def suggest(self, page: str, body: str, author: Author, old_text: str, new_text: str) -> Thread:
        """Proposes replacing `old_text` (exactly as it is in the page, once) with `new_text`; `body`
        says why. Nothing changes until the person accepts it."""
        text = self.pages.get(page).content
        count = text.count(old_text) if old_text else 0
        if count != 1:
            raise QuoteNotFound(page, old_text) if count == 0 else AmbiguousQuote(page, count)
        at = text.find(old_text)
        anchor = anchor_at(text, at, at + len(old_text))
        thread = Thread(new_id(), anchor, False, [Comment(new_id(), author, _now(), body)], Suggestion(old_text, new_text))
        self._change(page, f"Suggest a change on {page}", lambda threads: [*threads, thread], author)
        return thread

    def decide(self, page: str, thread_id: str, accept: bool, by: Author) -> Thread:
        """Accepts a suggestion (its text goes into the page, as the suggester's change) or rejects it;
        either way the thread is resolved, with who decided."""
        thread = self.thread(page, thread_id)
        suggestion = thread.suggestion
        if not suggestion or suggestion.outcome or not thread.anchor:
            raise NotASuggestion(page, thread_id)
        if accept:
            anchor, suggester = thread.anchor, thread.comments[0].author

            def applied(current: Page) -> str:
                at = resolve(anchor, current.content)
                # The anchor follows edits onto whatever replaced its text: the text must be the one it was about.
                if at is None or current.content[at[0] : at[1]] != suggestion.original:
                    raise SuggestionOutdated(page)
                return current.content[: at[0]] + suggestion.replacement + current.content[at[1] :]

            self.pages.update(page, applied, by=suggester, summary=f"Accept {suggester.name}'s suggestion on {page}")
        outcome: Literal["accepted", "rejected"] = "accepted" if accept else "rejected"
        note = Comment(new_id(), by, _now(), "Accepted" if accept else "Rejected", thread.comments[-1].id)
        return self._update(
            page,
            thread_id,
            f"{outcome.capitalize()} a suggestion on {page}",
            lambda t: replace(t, resolved=True, suggestion=replace(suggestion, outcome=outcome), comments=[*t.comments, note]),
            by,
        )

    def reply(
        self,
        page: str,
        thread_id: str,
        body: str,
        author: Author,
        comment_id: str | None = None,
        parent: str | None = None,
        run: str | None = None,
    ) -> Thread:
        """A reply, following `parent` (a comment in the thread: a branch from there), else the thread's
        latest comment. With an id a client chose (written offline), made once: if it's there already,
        nothing changes. `run`: the @agent run it's the answer of."""
        found = self.thread(page, thread_id)
        if comment_id is not None and any(c.id == comment_id for c in found.comments):
            return found
        if parent is not None and not any(c.id == parent for c in found.comments):
            raise UnknownParent(page, thread_id, parent)
        follows = parent if parent is not None else found.comments[-1].id
        comment = Comment(_id_or_new(comment_id), author, _now(), body, follows, run)
        thread = self._update(page, thread_id, f"Reply on {page}", lambda t: replace(t, comments=[*t.comments, comment]), author)
        self._tell(page, thread, comment)
        return thread

    def _tell(self, page: str, thread: Thread, comment: Comment) -> None:
        for listener in self.listeners:
            listener(self.pages.get(page).path, thread, comment)

    def set_resolved(self, page: str, thread_id: str, resolved: bool, by: Author | None = None) -> Thread:
        change = f"{'Resolve' if resolved else 'Reopen'} a comment on {page}"
        return self._update(page, thread_id, change, lambda t: replace(t, resolved=resolved), by)

    def delete(self, page: str, thread_id: str, comment_id: str | None = None) -> None:
        """Deletes a reply, or (without `comment_id`, or for its first comment) the whole thread."""
        thread = self.thread(page, thread_id)
        if comment_id is None or comment_id == thread.comments[0].id:
            self._change(page, f"Delete a comment on {page}", lambda threads: [t for t in threads if t.id != thread_id])
        else:
            gone = next(c for c in thread.comments if c.id == comment_id)
            above = parent_of(thread, gone)
            # Its replies follow what it followed (a reply without a parent of its own follows the one before it anyway).
            keep = [replace(c, parent=above) if c.parent == comment_id else c for c in thread.comments if c.id != comment_id]
            self._update(page, thread_id, f"Delete a reply on {page}", lambda t: replace(t, comments=keep))

    # ---- Following the pages (PageStore calls these as changes happen) ----------------------

    def saved(self, page: str, before: str, after: str) -> list[Path]:
        """The page's text changed: anchors follow their text."""

        def follow_all(threads: list[Thread]) -> list[Thread]:
            return [replace(t, anchor=follow(t.anchor, before, after)) if t.anchor else t for t in threads]

        with self._lock:
            return self._rewrite(page, follow_all)

    def moved(self, pages: list[str], moved: Callable[[str], str]) -> list[Path]:
        """Pages moved: their comments move with them."""
        files = []
        with self._lock:
            for before in pages:
                source, target = self.file_of(before), self.file_of(moved(before))
                if source != target and source.exists():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    source.rename(target)
                    files += [source, target]
        return files

    def deleted(self, pages: list[str], trash: Path) -> list[Path]:
        """Pages went into the trash: their comments go with them, to come back with them."""
        return self._carry({self.file_of(page): trash / FOLDER / f"{page}.json" for page in pages})

    def restored(self, pages: list[str], trash: Path, moved: Callable[[str], str]) -> list[Path]:
        """Pages came back from the trash: so do their comments."""
        return self._carry({trash / FOLDER / f"{page}.json": self.file_of(moved(page)) for page in pages})

    def _carry(self, moves: dict[Path, Path]) -> list[Path]:
        files = []
        with self._lock:
            for source, target in moves.items():
                if source.exists():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    source.rename(target)
                    files += [source, target]
        return files

    # ---- Reading and writing a page's comments ----------------------------------------------

    def _load(self, page: str) -> list[Thread]:
        file = self.file_of(page)
        return [_thread_from(t) for t in json.loads(file.read_text(encoding="utf-8"))["threads"]] if file.exists() else []

    def _update(self, page: str, thread_id: str, change: str, update: Callable[[Thread], Thread], by: Author | None = None) -> Thread:
        self.thread(page, thread_id)
        self._change(page, change, lambda threads: [update(t) if t.id == thread_id else t for t in threads], by)
        return self.thread(page, thread_id)

    def _change(self, page: str, change: str, update: Callable[[list[Thread]], list[Thread]], by: Author | None = None) -> None:
        with self.pages.still():  # moved in between, its comments would come after these and replace them
            page = self.pages.get(page).path  # where its comments are, whichever of its addresses was used
            if self.pages.history:
                self.pages.history.begin(by)
            with self._lock:
                files = self._rewrite(page, update)
        if self.pages.history and files:
            self.pages.history.record(change, *files, by=by)

    def _rewrite(self, page: str, update: Callable[[list[Thread]], list[Thread]]) -> list[Path]:
        """Applies `update` to the page's threads and writes them if they changed (lock held)."""
        threads = self._load(page)
        updated = update(threads)
        if updated == threads:
            return []
        file = self.file_of(page)
        if not updated:
            file.unlink(missing_ok=True)
        else:
            file.parent.mkdir(parents=True, exist_ok=True)
            write_whole(file, json.dumps({"threads": [_thread_data(t) for t in updated]}, indent=2, ensure_ascii=False) + "\n")
        return [file]
