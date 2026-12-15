"""The MCP tools for comments (`pagefellow.comments`), added to the server by `pagefellow.mcp_server.build`."""

from collections.abc import Callable
from contextlib import AbstractContextManager
from typing import Literal

from mcp.server.mcpserver import Context
from pydantic import BaseModel

from pagefellow.comments import Comment, CommentStore, Thread, parent_of
from pagefellow.comments.anchors import resolve
from pagefellow.pages import PageStore
from pagefellow.tooling import READS, WRITES, Tool, agent_of, page_path


class CommentView(BaseModel):
    id: str  # for reply_to_comment's `reply_to`
    replies_to: str | None  # the comment it follows (None: the thread's first); two replies to one comment are two branches
    author: str
    agent: bool  # written by an agent
    at: str
    body: str


class ThreadView(BaseModel):
    id: str
    page: str
    on_text: str | None  # the passage it's about; None: about the whole page
    text_gone: bool  # that passage has since been deleted from the page
    resolved: bool
    branches: int  # its conversations: more than one where two replies follow the same comment
    comments: list[CommentView]  # a branch at a time: a comment, then what follows it (the older branch first)
    suggested: str | None = None  # a suggestion: what `on_text` would become
    outcome: Literal["accepted", "rejected"] | None = None  # a suggestion the person decided on


def in_branches(thread: Thread) -> list[tuple[Comment, str | None]]:
    """The thread's comments, each with the one it follows, a branch at a time (depth first, the
    older reply first): each branch reads in order, not mixed in with the others by time."""
    follows = {c.id: parent_of(thread, c) for c in thread.comments}
    replies: dict[str | None, list[Comment]] = {}
    for c in thread.comments:
        replies.setdefault(follows[c.id], []).append(c)
    shown: list[tuple[Comment, str | None]] = []
    seen: set[str] = set()
    stack = list(reversed(replies.get(None, [])))
    while stack:
        c = stack.pop()
        if c.id in seen:
            continue
        seen.add(c.id)
        shown.append((c, follows[c.id]))
        stack.extend(reversed(replies.get(c.id, [])))
    return shown + [(c, follows[c.id]) for c in thread.comments if c.id not in seen]  # following one that's gone: at the end


def thread_view(page: str, thread: Thread, text: str) -> ThreadView:
    anchor = thread.anchor
    shown = in_branches(thread)
    followed = {above for _, above in shown}
    return ThreadView(
        id=thread.id,
        page=page,
        on_text=anchor.quote if anchor else None,
        text_gone=bool(anchor) and resolve(anchor, text) is None,
        resolved=thread.resolved,
        branches=max(1, sum(c.id not in followed for c, _ in shown)),
        comments=[
            CommentView(id=c.id, replies_to=above, author=c.author.name, agent=c.author.agent, at=c.created, body=c.body)
            for c, above in shown
        ],
        suggested=thread.suggestion.replacement if thread.suggestion else None,
        outcome=thread.suggestion.outcome if thread.suggestion else None,
    )


def add_tools(tool: Tool, store: PageStore, comments: CommentStore, asking: Callable[[Context], AbstractContextManager[None]]) -> None:
    """`asking`: while an agent's comment is posted, whose run it is, so its @agent asks another agent."""

    @tool(READS)
    def list_comments(page: str | None = None, include_resolved: bool = False) -> list[ThreadView]:
        """Comment threads, on one page or (without `page`) on every page: what they're about,
        and every comment in them. Open ones only, unless `include_resolved`."""
        pages = [store.get(page_path(page))] if page else [*(store.get(p.path) for p in store.index.pages()), *store.unwritten()]
        return [
            thread_view(p.path, thread, p.content)
            for p in pages
            for thread in comments.threads(p.path)
            if include_resolved or not thread.resolved
        ]

    @tool(WRITES)
    def add_comment(page: str, body: str, ctx: Context, quote: str | None = None) -> ThreadView:
        """Starts a comment thread on a page: on the passage `quote` (exact text from the page; its
        first occurrence), or on the whole page without one."""
        path = page_path(page)
        author = agent_of(ctx)
        with asking(ctx):  # it may ask @agent: another agent answers (`Agents.asked_by`)
            thread = comments.start_on_quote(path, body, author, quote) if quote else comments.start(path, body, author, None)
        return thread_view(path, thread, store.get(path).content)

    @tool(WRITES)
    def suggest_edit(page: str, old_text: str, new_text: str, why: str, ctx: Context) -> ThreadView:
        """Proposes a change instead of making it, like a tracked change: `old_text` (exact text from
        the page, there once) would become `new_text`; `why` says why. The person sees it in the page
        and accepts or rejects it; list_comments shows the outcome. Works on locked pages too."""
        path = page_path(page)
        return thread_view(path, comments.suggest(path, why, agent_of(ctx), old_text, new_text), store.get(path).content)

    @tool(WRITES)
    def reply_to_comment(page: str, thread: str, body: str, ctx: Context, reply_to: str | None = None) -> ThreadView:
        """Adds a reply to a comment thread (`thread` is its id, from list_comments). A thread can
        branch: `reply_to` is the comment it answers (an id from list_comments), so the reply goes in
        that comment's branch (a new branch, if that comment has replies already). Without it, the
        reply follows the thread's newest comment, whichever branch that's in."""
        path = page_path(page)
        with asking(ctx):
            replied = comments.reply(path, thread, body, agent_of(ctx), parent=reply_to)
        return thread_view(path, replied, store.get(path).content)

    @tool(WRITES)
    def resolve_comment(page: str, thread: str, ctx: Context) -> ThreadView:
        """Marks a comment thread done (say what you did in a reply first)."""
        path = page_path(page)
        return thread_view(path, comments.set_resolved(path, thread, True, by=agent_of(ctx)), store.get(path).content)
