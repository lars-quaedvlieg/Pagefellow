"""Sharing: spaces, folders and pages shared with people (guests), and what each guest may see and do.

A share is a folder ("" is the top; a space is a folder) or a page, the people it's shared with,
and its settings: whether guests may comment (and resolve the threads they started), edit the text
(and add pages inside), which live blocks run for them, whether they see the comments already there
and who edited, and whether they may ask @agent. All off by default: a guest reads the text and its
images, nothing more. Sharing a folder covers everything in it, also pages added later; where several
shares cover a page, the most generous setting counts.

Kept in the state database (`pagefellow.state`), not in the pages: agents, who can edit files, can't share
anything or change what guests see. Shares follow their page or folder when it moves.

Who's a guest, and which routes they reach, is `pagefellow.front_door` and `pagefellow.sharing.guests`; this decides what
those routes may show.
"""

import json
import re
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Literal

from pagefellow.index import Folder, PageInfo
from pagefellow.signin import normal
from pagefellow.state import State

Kind = Literal["folder", "page"]
EVERY = "*"  # `live`: every connector
AgentAsks = Literal["off", "approve", "run"]  # a guest's @agent: nothing, run once the person approves, run
_GENEROSITY: tuple[AgentAsks, ...] = ("off", "approve", "run")


@dataclass(frozen=True)
class Settings:
    comments: bool = False  # guests may comment (and reply)
    live: tuple[str, ...] | None = None  # connectors whose blocks run for guests: None none, ("*",) every one
    see_comments: bool = False  # guests see the comments already there (else only their own threads)
    see_editors: bool = False  # guests see who edited: the byline, the version history
    edit: bool = False  # guests may change the text (not its live blocks, not a page locked for agents)
    agent: AgentAsks = "off"  # guests may ask @agent in a comment (`pagefellow.agents`): with the person's OK, or straight away
    add_pages: bool = False  # guests who may edit may also add pages inside (`Shares.may_add`), never move or delete one
    resolve: bool = False  # guests may resolve (and reopen) the threads they started

    def runs(self, connector: str) -> bool:
        return self.live is not None and (EVERY in self.live or connector in self.live)

    def joined(self, other: "Settings") -> "Settings":
        """The most generous of the two."""
        live = None if self.live is None and other.live is None else tuple(sorted({*(self.live or ()), *(other.live or ())}))
        return Settings(
            comments=self.comments or other.comments,
            live=(EVERY,) if live and EVERY in live else live,
            see_comments=self.see_comments or other.see_comments,
            see_editors=self.see_editors or other.see_editors,
            edit=self.edit or other.edit,
            agent=max(self.agent, other.agent, key=_GENEROSITY.index),
            add_pages=self.add_pages or other.add_pages,
            resolve=self.resolve or other.resolve,
        )


@dataclass(frozen=True)
class Share:
    kind: Kind
    path: str  # a page's path, or a folder's ("" for the top)
    settings: Settings
    people: tuple[str, ...]  # emails, lowercase
    created: str
    visits: dict[str, str] = field(default_factory=dict)  # email → their latest visit to a page it covers

    def covers(self, page: str) -> bool:
        if self.kind == "page":
            return page == self.path
        return self.path == "" or page.startswith(f"{self.path}/")


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")


class InvalidEmail(ValueError):
    def __init__(self, email: str):
        super().__init__(f"'{email}' isn't an email address")


class Shares:
    def __init__(self, state: State):
        self.state = state

    # ---- Shares, as the person manages them ---------------------------------------------------

    def all(self) -> list[Share]:
        people: dict[tuple[str, str], list[str]] = {}
        for kind, path, email in self.state.rows("SELECT kind, path, email FROM share_people ORDER BY added"):
            people.setdefault((kind, path), []).append(email)
        visits = {(email, path): at for email, path, at in self.state.rows("SELECT email, path, at FROM guest_visits")}
        shares = []
        for kind, path, comments, live, see_comments, see_editors, edit, agent, add_pages, resolve, created in self.state.rows(
            "SELECT kind, path, comments, live, see_comments, see_editors, edit, agent, add_pages, resolve, created"
            " FROM shares ORDER BY created"
        ):
            settings = Settings(
                comments=bool(comments),
                live=tuple(json.loads(live)) if live else None,
                see_comments=bool(see_comments),
                see_editors=bool(see_editors),
                edit=bool(edit),
                agent=agent if agent in _GENEROSITY else "off",
                add_pages=bool(add_pages),
                resolve=bool(resolve),
            )
            share = Share(kind, path, settings, tuple(people.get((kind, path), [])), created)
            latest = {
                email: max(at for (who, page), at in visits.items() if who == email and share.covers(page))
                for email in share.people
                if any(who == email and share.covers(page) for (who, page) in visits)
            }
            shares.append(replace(share, visits=latest))
        return shares

    def get(self, kind: Kind, path: str) -> Share | None:
        return next((s for s in self.all() if (s.kind, s.path) == (kind, path)), None)

    def share(self, kind: Kind, path: str, people: list[str], settings: Settings) -> Share:
        """Shares a folder or page with these people, with these settings (replacing what it had)."""
        emails = list(dict.fromkeys(normal(email) for email in people if email.strip()))
        for email in emails:
            if not EMAIL.fullmatch(email):
                raise InvalidEmail(email)
        live = json.dumps(list(settings.live)) if settings.live is not None else None
        flags = (
            int(settings.comments),
            live,
            int(settings.see_comments),
            int(settings.see_editors),
            int(settings.edit),
            settings.agent,
            int(settings.add_pages),
            int(settings.resolve),
        )
        self.state.run(
            (
                "INSERT INTO shares (kind, path, comments, live, see_comments, see_editors, edit, agent, add_pages, resolve, created)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT (kind, path) DO UPDATE SET comments = excluded.comments, live = excluded.live,"
                " see_comments = excluded.see_comments, see_editors = excluded.see_editors, edit = excluded.edit,"
                " agent = excluded.agent, add_pages = excluded.add_pages, resolve = excluded.resolve",
                (kind, path, *flags, _now()),
            ),
            ("DELETE FROM share_people WHERE kind = ? AND path = ?", (kind, path)),
            *(("INSERT INTO share_people (kind, path, email, added) VALUES (?, ?, ?, ?)", (kind, path, email, _now())) for email in emails),
        )
        share = self.get(kind, path)
        assert share
        return share

    def people(self) -> set[str]:
        """Everyone something is shared with."""
        return {email for (email,) in self.state.rows("SELECT DISTINCT email FROM share_people")}

    def unshare(self, kind: Kind, path: str) -> None:
        self.state.run(
            ("DELETE FROM shares WHERE kind = ? AND path = ?", (kind, path)),
            ("DELETE FROM share_people WHERE kind = ? AND path = ?", (kind, path)),
        )

    # ---- What a guest may see and do -----------------------------------------------------------

    def of(self, email: str) -> list[Share]:
        """The shares a guest is in."""
        email = normal(email)
        return [share for share in self.all() if email in share.people]

    def access(self, email: str, page: str) -> Settings | None:
        """What a guest may do on a page: the most generous of the shares covering it; None if none does."""
        found = None
        for share in self.of(email):
            if share.covers(page):
                found = share.settings if found is None else found.joined(share.settings)
        return found

    def adding_in(self, email: str) -> list[str]:
        """Where a guest may add pages: the folders ("" the top) and pages of the shares that let them
        edit and add pages. Not inside the top's own page (pages inside it are at the top)."""
        found = {
            share.path
            for share in self.of(email)
            if share.settings.edit and share.settings.add_pages and not (share.kind == "page" and _is_own_page(share.path))
        }
        return sorted(found)

    def may_add(self, email: str, page: str) -> bool:
        """Whether a guest may add this page: inside a folder or page a share lets them add pages to.
        (A page then has pages inside, and its share becomes its folder's, covering them: `pagefellow.state`.)"""
        return any(path == "" or page.startswith(f"{path}/") for path in self.adding_in(email))

    def visited(self, email: str, page: str) -> None:
        self.state.run(("INSERT OR REPLACE INTO guest_visits (email, path, at) VALUES (?, ?, ?)", (normal(email), page, _now())))


def _is_own_page(path: str) -> bool:
    """A folder's own page (`index`, `notes/index`): its folder is where pages inside it go."""
    return path.rsplit("/", 1)[-1] == "index"


def guest_tree(tree: Folder, shares: list[Share]) -> Folder:
    """The page tree as a guest sees it: the folders and pages shared with them at the top (a shared
    folder with everything in it), never the folders around them."""
    if any(share.kind == "folder" and share.path == "" for share in shares):
        return tree
    folders: list[Folder] = []
    pages: list[PageInfo] = []
    in_shared_folder = [share.path for share in shares if share.kind == "folder"]

    def find(folder: Folder, path: str) -> Folder | None:
        if folder.path == path:
            return folder
        return next((found for sub in folder.folders if (found := find(sub, path))), None)

    def page_info(folder: Folder, path: str) -> PageInfo | None:
        for page in folder.pages:
            if page.path == path:
                return page
        return next((found for sub in folder.folders if (found := page_info(sub, path))), None)

    for share in shares:
        if share.kind == "folder":
            # Not inside another shared folder (it shows there already).
            if any(share.path != other and share.path.startswith(f"{other}/") for other in in_shared_folder):
                continue
            if found := find(tree, share.path):
                folders.append(found)
        elif not any(share.path.startswith(f"{other}/") for other in in_shared_folder) and (info := page_info(tree, share.path)):
            pages.append(info)
    folders.sort(key=lambda f: f.title.casefold())
    pages.sort(key=lambda p: p.title.casefold())
    return replace(tree, folders=folders, pages=pages, order=[], space=False, title=tree.title)


# ---- Live blocks a guest may start: one in the page, exactly as it is there ----------------------

_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^\n]*$")


def blocks_of(markdown: str) -> list[tuple[str, str]]:
    """The fenced blocks in a page: (language, the text inside), as the editor reads them."""
    found = []
    lines = markdown.split("\n")
    n = 0
    while n < len(lines):
        opening = _FENCE.match(lines[n])
        if not opening:
            n += 1
            continue
        fence, language = opening.group(1), opening.group(2)
        inside = []
        n += 1
        while n < len(lines) and not re.match(rf"^ {{0,3}}{re.escape(fence[0])}{{{len(fence)},}}[ \t]*$", lines[n]):
            inside.append(lines[n])
            n += 1
        found.append((language, "\n".join(inside)))
        n += 1
    return found
