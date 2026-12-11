"""The content folder's git history, written by Pagefellow: changes made in the browser (and by
agents, through MCP) become commits, so any of them can be looked up or undone later.

Saves arrive every few seconds while someone types, so changes are grouped: a commit is made
once Pagefellow has been quiet for a while (one commit per editing session, not per keystroke).
"""

import threading
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

import pygit2
from pygit2.enums import DeltaStatus, RepositoryOpenFlag, SortMode

from pagefellow.brand import SHORT_NAME

QUIET_SECONDS = 60.0
RETRY_SECONDS = 5.0  # e.g. while an agent's own `git commit` holds the index
AGENT_EMAIL = f"agent@{SHORT_NAME}.invalid"  # agents have no address; `.invalid` is reserved for exactly this
# Commits by these addresses are an agent's: Pagefellow's own, and Claude committing in the content folder.
AGENT_EMAILS = {AGENT_EMAIL, "noreply@anthropic.com"}
# The person, where git doesn't say who they are (no user.name or user.email set up on this machine).
PERSON, PERSON_EMAIL = "You", f"you@{SHORT_NAME}.invalid"


@dataclass(frozen=True)
class Author:
    """Who made a change: Pagefellow's person (in the browser), an agent (through the MCP server), or a
    guest something was shared with (named by their email)."""

    name: str
    agent: bool  # an AI agent, not a person
    guest: bool = False  # someone the person shared with (`pagefellow.sharing`), not the person


@dataclass(frozen=True)
class Version:
    """A commit that changed a file, as that file's history shows it."""

    id: str  # the commit
    at: datetime
    author: Author
    change: Literal["created", "edited", "moved"]
    path: str  # where the file was then, relative to the content folder (pages move)
    moved_from: str | None = None
    message: str = ""  # the commit's whole message (what else changed with it)


class History:
    def __init__(self, repo: pygit2.Repository, quiet: float = QUIET_SECONDS):
        self.repo = repo
        self.workdir = Path(repo.workdir).resolve()
        self.quiet = quiet
        self._lock = threading.Lock()  # guards the pending changes
        self._committing = threading.Lock()  # one commit at a time
        self._files: set[str] = set()  # relative to the content folder; folders work too
        self._changes: list[str] = []  # what happened, in order, for the commit message
        self._by: Author | None = None  # whose changes are pending (None: Pagefellow's person)
        self._timer: threading.Timer | None = None

    @property
    def person(self) -> str:
        """Who Pagefellow's person is: the content repo's own user (Pagefellow has one)."""
        return self._signature().name

    def _signature(self) -> pygit2.Signature:
        """The person's, as git has it (the content repo's or the machine's user.name and user.email), now;
        a neutral one where git has none, so their changes are still committed."""
        try:
            return self.repo.default_signature
        except (KeyError, pygit2.GitError):
            return pygit2.Signature(PERSON, PERSON_EMAIL)

    @classmethod
    def of(cls, root: Path) -> "History | None":
        """The history of the content folder `root`; None when it isn't a git repository."""
        try:
            return cls(pygit2.Repository(str(root), RepositoryOpenFlag.NO_SEARCH))
        except pygit2.GitError:
            return None

    def begin(self, by: Author | None) -> None:
        """A change by `by` is about to be written (the stores call this first): what someone else
        did is committed now, so a commit never holds another author's later text."""
        by = _own(by)
        with self._lock:
            someone_else = bool(self._files) and by != self._by
        if someone_else:
            self.commit()

    def record(self, change: str, *files: Path, by: Author | None = None) -> None:
        """Notes `change` ("Edit notes/math") and the files it touched; commits once things are quiet.
        Each agent's (and guest's) changes are their own commits, authored by them (None: Pagefellow's person)."""
        by = _own(by)
        while True:
            with self._lock:
                if not self._files or by == self._by:
                    self._by = by
                    self._files.update(file.resolve().relative_to(self.workdir).as_posix() for file in files)
                    if change not in self._changes:
                        self._changes.append(change)
                    return self._schedule(self.quiet)
            self.commit()  # someone else's changes, recorded meanwhile: their own commit

    def _schedule(self, delay: float) -> None:
        if self._timer:
            self._timer.cancel()
        self._timer = threading.Timer(delay, self.commit)
        self._timer.daemon = True
        self._timer.start()

    def commit(self) -> None:
        """Commits what was recorded so far (also called on shutdown)."""
        with self._committing:
            with self._lock:
                if self._timer:
                    self._timer.cancel()
                    self._timer = None
                files, changes, by = sorted(self._files), self._changes, self._by
                self._files, self._changes = set(), []
            if not files:
                return
            try:
                self._commit(files, changes, by)
            except pygit2.GitError:
                with self._lock:  # put them back and try again soon
                    self._files.update(files)
                    self._changes[:0] = [c for c in changes if c not in self._changes]
                    self._by = by
                    self._schedule(RETRY_SECONDS)

    # ---- Reading it back ------------------------------------------------------------------

    def versions(self, file: str, limit: int = 500) -> list[Version]:
        """The commits that changed `file` (relative to the content folder), newest first,
        following it back through moves to where it was created."""
        if self.repo.head_is_unborn:
            return []
        found: list[Version] = []
        # Topological first: commits in the same second would otherwise come in any order.
        for commit in self.repo.walk(self.repo.head.target, SortMode.TOPOLOGICAL | SortMode.TIME):
            parent = commit.parents[0] if commit.parents else None
            diff = parent.tree.diff_to_tree(commit.tree) if parent else commit.tree.diff_to_tree(swap=True)
            diff.find_similar()  # moves show as one change, not a deletion and a new file
            delta = next((d for d in diff.deltas if d.new_file.path == file and d.status != DeltaStatus.DELETED), None)
            if delta is None:
                continue
            moved = delta.status == DeltaStatus.RENAMED
            change = "created" if delta.status == DeltaStatus.ADDED else "moved" if moved else "edited"
            moved_from = delta.old_file.path if moved else None
            found.append(Version(str(commit.id), _when(commit), _author(commit), change, file, moved_from, commit.message))
            if change == "created" or len(found) == limit:
                break
            file = delta.old_file.path
        return found

    def text_at(self, version: str, file: str) -> str | None:
        """The file's text in that commit; None if it isn't there (or there's no such commit)."""
        try:
            blob = self.repo.revparse_single(version).peel(pygit2.Tree) / file
        except (KeyError, ValueError, pygit2.GitError):
            return None
        return blob.data.decode("utf-8", errors="replace") if isinstance(blob, pygit2.Blob) else None

    def has(self, file: str) -> bool:
        """Whether the newest commit has the file (so deleting it now can be undone)."""
        if self.repo.head_is_unborn:
            return False
        try:
            return isinstance(self.repo.head.peel(pygit2.Tree) / file, pygit2.Blob)
        except KeyError:
            return False

    def latest(self, file: str) -> bytes | None:
        """The file's bytes in the newest commit that has it (it may have been deleted since)."""
        if self.repo.head_is_unborn:
            return None
        for commit in self.repo.walk(self.repo.head.target, SortMode.TOPOLOGICAL | SortMode.TIME):
            try:
                blob = commit.tree / file
            except KeyError:
                continue
            if isinstance(blob, pygit2.Blob):
                return blob.data
        return None

    def _commit(self, files: list[str], changes: list[str], by: Author | None) -> None:
        index = self.repo.index
        index.read()
        index.remove_all(files)  # drop what's gone (deleted, moved away)…
        index.add_all(files)  # …and take what's there now
        index.write()
        tree = index.write_tree()
        parents = [] if self.repo.head_is_unborn else [self.repo.head.target]
        if parents and self.repo[parents[0]].peel(pygit2.Tree).id == tree:
            return  # saved back to what was already committed
        message = changes[0] if len(changes) == 1 else f"{len(changes)} changes\n\n" + "\n".join(changes)
        person = self._signature()
        # An agent has no address; a guest is their address, as their name too (`_author` reads it back so).
        author = person if by is None else pygit2.Signature(by.name, by.name if by.guest else AGENT_EMAIL)
        self.repo.create_commit("HEAD", author, person, message, tree, parents)


def _own(by: Author | None) -> Author | None:
    """Whose commit a change is: an agent's or a guest's own; anything else is the person's (None)."""
    return by if by and (by.agent or by.guest) else None


def _when(commit: pygit2.Commit) -> datetime:
    return datetime.fromtimestamp(commit.author.time, UTC)


def _author(commit: pygit2.Commit) -> Author:
    name, email = commit.author.name, commit.author.email
    guest = "@" in name and name == email and email not in AGENT_EMAILS  # a guest's edit (`History._commit`)
    return Author(name, agent=email in AGENT_EMAILS, guest=guest)
