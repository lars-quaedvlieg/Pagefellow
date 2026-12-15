"""The /api routes for comments and the inbox (`pagefellow.comments`). The page is a query parameter: its path
has slashes of its own. The person's alone; guests get theirs in `pagefellow.sharing.guests`.

The inbox is every thread on every page in one place (the open ones, and the latest resolved), with up to when
the person read each, so what came since shows as new. A comment asking @agent may say what the agent runs
with (`agent`); else the thread's last ask's, or the defaults."""

import hashlib

from fastapi import APIRouter

from pagefellow.agents import AgentRun
from pagefellow.comments import Thread, new_id, schemas
from pagefellow.comments.anchors import Anchor
from pagefellow.context import Context
from pagefellow.pages import PageNotFound

RESOLVED_IN_INBOX = 30  # the latest resolved threads the inbox shows too


def last_activity(thread: Thread) -> str:
    return thread.comments[-1].created if thread.comments else ""


def with_runs(threads: list[Thread], runs: dict[str, list[AgentRun]]) -> list[schemas.Thread]:
    """Threads as they go out, each with its asks of @agent (`runs`: by thread, `Agents.asked_on`)."""
    as_sent = (schemas.Thread.model_validate(thread, from_attributes=True) for thread in threads)
    return [thread.model_copy(update={"runs": runs.get(thread.id, [])}) for thread in as_sent]


SAID = 300  # characters of a linked thread's comment sent along: how it starts


class ThreadLinks:
    """Which answers threads go on from, and which threads go on from them, worked out once for an answer
    that shows many threads (the inbox): every thread and the pages' titles are read once, and where a
    moved page is now is looked up once, not again for each thread shown."""

    def __init__(self, hub: Context, every: list[tuple[str, Thread]] | None = None):
        """`every`: every thread on every page, when it's been read already."""
        self.hub = hub
        self.every = hub.comments.every_thread() if every is None else every
        self.going_on = [(page, t) for page, t in self.every if t.origin]  # the threads that go on from an answer
        self._found = {(page, t.id): t for page, t in self.every} if self.going_on else {}
        self._titles = {p.path: p.title for p in [*hub.store.index.pages(), *hub.store.unwritten()]} if self.going_on else {}
        self._now: dict[str, str] = {}

    def now(self, path: str) -> str:
        """Where a page is now (an old address: where it moved)."""
        if path not in self._now:
            try:
                self._now[path] = self.hub.store.get(path).path
            except PageNotFound:
                self._now[path] = path
        return self._now[path]

    def add(self, page: str, threads: list[schemas.Thread]) -> list[schemas.Thread]:
        """Threads (on `page`) with the answer each goes on from — where it is now, its page's title, how it
        starts, what it ran with — and the threads that go on from their answers."""
        if not self.going_on:
            return threads
        out = []
        for thread in threads:
            origin = thread.origin
            if origin:
                where = self.now(origin.page)
                source = self._found.get((where, origin.thread))
                answer = next((c for c in source.comments if c.id == origin.comment), None) if source else None
                ran = self.hub.agents.ran_with(origin.run)
                said = answer.body[:SAID] if answer else None
                origin = origin.model_copy(
                    update={"page": where, "title": self._titles.get(where), "said": said, **(ran.model_dump() if ran else {})}
                )
            continued = [
                schemas.Continuation(
                    comment=t.origin.comment, page=p, title=self._titles.get(p, p), thread=t.id, said=t.comments[0].body[:SAID]
                )
                for p, t in self.going_on
                if t.origin and t.origin.thread == thread.id and self.now(t.origin.page) == page
            ]
            out.append(thread.model_copy(update={"origin": origin, "continued": continued}))
        return out


def with_links(
    hub: Context, page: str, threads: list[schemas.Thread], every: list[tuple[str, Thread]] | None = None
) -> list[schemas.Thread]:
    """Threads (on `page`) with where they go on from and what goes on from them (`ThreadLinks.add`)."""
    return ThreadLinks(hub, every).add(page, threads)


def router(hub: Context) -> APIRouter:
    api = APIRouter()

    @api.get("/comments", response_model=list[schemas.Thread])
    def comments(page: str):
        threads = hub.comments.threads(page)
        path = hub.store.get(page).path
        return with_links(hub, path, with_runs(threads, hub.agents.asked_on(path)))

    @api.get("/inbox", response_model=list[schemas.InboxThread])
    def inbox():
        every = found = hub.comments.every_thread()
        # By their last comment; a tie (comments' times are to the second) goes to the one made later.
        resolved = sorted(((last_activity(t), page, t.id) for page, t in found if t.resolved), key=lambda r: r[0])
        shown = {(page, id_) for _, page, id_ in resolved[-RESOLVED_IN_INBOX:]}
        found = [(page, t) for page, t in found if not t.resolved or (page, t.id) in shown]
        reads = hub.state.reads()
        pages = {page.path: page for page in hub.store.index.pages()}
        blank = {page.path: page.title for page in hub.store.unwritten()}  # folders' pages nobody wrote yet
        runs = {path: hub.agents.asked_on(path) for path in {page for page, _ in found}}
        links = ThreadLinks(hub, every)  # once for all of them
        threads = [(page, links.add(page, with_runs([thread], runs[page]))[0]) for page, thread in found]
        return [
            schemas.InboxThread(
                page=page,
                title=pages[page].title if page in pages else blank.get(page, page),
                icon=pages[page].icon if page in pages else None,
                read=reads.get((page, thread.id)),
                version=hashlib.sha256(thread.model_dump_json().encode()).hexdigest()[:16],
                thread=thread,
            )
            for page, thread in threads
        ]

    @api.post("/inbox", response_model=list[schemas.InboxThread])
    def inbox_since(held: schemas.InboxHeld):
        """The same, for a device that has some of it: a thread it has as it is now is only named, by its
        version. The app asks after every change, and a long thread weighs more than the rest together."""
        versions = set(held.versions)
        return [item.model_copy(update={"thread": None}) if item.version in versions else item for item in inbox()]

    @api.put("/inbox/read", status_code=204)
    def read_thread(read: schemas.ThreadRead):
        page = hub.store.get(read.page).path  # the page must be there (an old address: where it is now)
        hub.state.read(page, read.thread, read.up_to)

    @api.post("/comments", response_model=schemas.Thread, status_code=201)
    def start_thread(page: str, new: schemas.NewThread):
        anchor = Anchor(**new.anchor.model_dump()) if new.anchor else None
        comment = new.comment or new_id()
        # Going on from an agent's answer in another thread: its asks fork that answer's conversation.
        origin = hub.agents.origin_of(new.origin.page, new.origin.thread, new.origin.comment) if new.origin else None
        with hub.agents.asking_with(comment, new.agent):
            return hub.comments.start(page, new.body, hub.me, anchor, new.id, comment, origin)

    @api.post("/comments/{thread}/replies", response_model=schemas.Thread, status_code=201)
    def reply(page: str, thread: str, reply: schemas.Reply):
        comment = reply.id or new_id()
        with hub.agents.asking_with(comment, reply.agent):
            return hub.comments.reply(page, thread, reply.body, hub.me, comment, reply.parent)

    @api.patch("/comments/{thread}", response_model=schemas.Thread)
    def change_thread(page: str, thread: str, change: schemas.ThreadChange):
        return hub.comments.set_resolved(page, thread, change.resolved)

    @api.post("/comments/{thread}/accept", response_model=schemas.Thread)
    def accept_suggestion(page: str, thread: str):
        """Puts a suggestion's text into the page (as its suggester's change) and resolves it."""
        decided = hub.comments.decide(page, thread, True, hub.me)
        hub.store.follow_title(page, by=hub.me)  # it may have changed the title
        return decided

    @api.post("/comments/{thread}/reject", response_model=schemas.Thread)
    def reject_suggestion(page: str, thread: str):
        return hub.comments.decide(page, thread, False, hub.me)

    @api.delete("/comments/{thread}", status_code=204)
    def delete_thread(page: str, thread: str):
        hub.comments.delete(page, thread)

    @api.delete("/comments/{thread}/{comment}", status_code=204)
    def delete_comment(page: str, thread: str, comment: str):
        hub.comments.delete(page, thread, comment)

    return api
