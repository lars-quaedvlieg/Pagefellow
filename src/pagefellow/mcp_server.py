"""Pagefellow for agents: an MCP server, at /api/mcp on Pagefellow itself (Streamable HTTP).

Agents on Pagefellow's machine (Claude Code and others) read, search, write and edit pages, read and answer
comments, and look at connectors — through the same stores as the browser, so the person's open
editor merges an agent's edit as it lands, and every change is attributed: comments are marked
AI, and the history commits an agent's changes separately, with the agent as their author.

Who the agent is: an `X-Pagefellow-Agent` header if its MCP config sends one, else the name its client
gives (Claude Code says "claude-code"). Only reachable from the machine itself: the SDK refuses any
Host other than localhost, so /api/mcp through a tunnel or proxy is turned away.
"""

import asyncio
import difflib
import functools
import inspect
import tempfile
from collections.abc import Callable
from contextlib import AbstractContextManager, nullcontext
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, Literal

from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import BaseModel, Field

from pagefellow import views
from pagefellow.anchors import resolve
from pagefellow.brand import AGENT_HEADER, NAME, RUN_HEADER, SHORT_NAME
from pagefellow.citations import citations_in
from pagefellow.comments import AmbiguousQuote, Comment, CommentStore, QuoteNotFound, Thread, ThreadNotFound, UnknownParent, parent_of
from pagefellow.connectors import ConfigError, Connector, ConnectorError
from pagefellow.connectors.scripts import InvalidName, ScriptConnector, ScriptConnectors
from pagefellow.files import FileStore, FileTooBig, NotAnImage, stem_of
from pagefellow.history import Author
from pagefellow.pages import AlreadyExists, EditConflict, InvalidPath, Page, PageNotFound, PageStore
from pagefellow.schemas import SourceType
from pagefellow.sources import AlreadyThere, InvalidSource, LookupFailed, SourceLookup, SourceNotFound, SourceStore, name_of, summary
from pagefellow.versions import NOW, PageVersions, VersionNotFound
from pagefellow.views import Panel

if TYPE_CHECKING:
    from pagefellow.agents import Agents

INSTRUCTIONS = """\
Pagefellow is the person's knowledge base: Markdown pages they and agents write together, which they
read and edit in their browser. Pages have paths like `notes/fourier` (no `.md`). Any page can
have pages inside: create `notes/fourier/proof` and it goes inside `notes/fourier` (whose file becomes
`notes/fourier/index.md`, path `notes/fourier/index`; `notes/fourier` still reads it, and its
address and links stay). A page starts with `# Title`, and its address follows its title: write
`# Fourier series` and it moves to `notes/fourier-series` (old addresses still lead to it; use the
path a tool gives back). Its icon, shown before the title wherever the page
is named, is `icon:` in its front matter (the `---` block above the title): an emoji, `icon: 🚀`,
or an image from add_image. Math is LaTeX: `$…$` inline, `$$…$$` on its own lines. Pseudocode
goes in an ```algorithm fence, written as LaTeX's algpseudocode (`\\caption{…}`, `\\State`,
`\\For{…}` … `\\EndFor`, `\\If{…}` … `\\EndIf`, `\\Comment{…}`, `$…$` math): it shows as a paper's
algorithm, numbered Algorithm 1, 2, … down the page. Images:
`![what it shows](/.files/…)`, from add_image. So are explainers: an interactive HTML page you
write (sliders, step-throughs, 3D), shown in the page sandboxed; read explainer_guide first. Any
other file (a paper's PDF, a video, a data file) goes in with add_file, the same way: a PDF's
pages, a video, a sound or text show in the page; anything else is a card to download it. A
fenced block named after a connector (see list_connectors) shows live data, e.g.
```machine-status``` — its body is the connector's YAML config. You can write new connectors for any
data (connector_guide, then write_connector): a Python function returning views Pagefellow draws.

The person may have the page open and be typing in it: change pages with edit_page (exact
snippets, applied to the page as it is now) rather than rewriting them with write_page. Your
changes are recorded under your name; page_history shows every version of a page, and
restore_page_version undoes changes. Comments are how the person asks for things on a page:
list_comments shows open ones; answer with reply_to_comment and resolve_comment when done.
A thread can branch: each comment says which one it replies to.

Cite sources the way papers do, with Pandoc's syntax: `[@key]`, `[@a; @b]`, `[@a, p. 3]`, or `@a`
in a sentence ("Sokota et al. (2026) show…"). Pagefellow draws them as (Sokota et al., 2026) and lists
the page's references at its bottom by itself: don't write a Sources or References section. A key
comes from add_source (give it a DOI, an arXiv link or a web address); list_sources finds the
sources already there, so cite those rather than adding them again.

Agents don't delete pages. If one should go, add a comment on it asking the person to delete it.
A page the person locked (`locked: true` in its front matter) is read-only for agents: propose
changes with suggest_edit, which the person accepts or rejects like a tracked change (also good
on any page for a change they should decide on). Don't get around a lock by editing its file.
"""

READS = ToolAnnotations(read_only_hint=True, destructive_hint=False, open_world_hint=False)
WRITES = ToolAnnotations(read_only_hint=False, destructive_hint=False, open_world_hint=False)
REPLACES = ToolAnnotations(read_only_hint=False, destructive_hint=True, open_world_hint=False)

# What the stores refuse with a message meant for whoever asked: passed on to the agent as is.
REFUSALS = (
    PageNotFound,
    InvalidPath,
    AlreadyExists,
    QuoteNotFound,
    ThreadNotFound,
    UnknownParent,
    AmbiguousQuote,
    VersionNotFound,
    ConnectorError,
    InvalidName,
    FileTooBig,
    NotAnImage,
    SourceNotFound,
    InvalidSource,
    LookupFailed,
)


def explained(tool: Callable) -> Callable:
    """The tool, with the stores' refusals passed to the agent as tool errors it can act on
    (anything else would reach it only as "Error executing tool")."""

    def explain(error: Exception) -> ToolError:
        if isinstance(error, EditConflict):
            return ToolError(f"'{error.current.path}' changed since you read it (now version {error.current.version}): read it again")
        if isinstance(error, ConfigError):
            return ToolError("\n".join([error.message, *error.problems]))
        return ToolError(str(error))

    if inspect.iscoroutinefunction(tool):

        @functools.wraps(tool)
        async def run_async(*args: Any, **kwargs: Any) -> Any:
            try:
                return await tool(*args, **kwargs)
            except (*REFUSALS, EditConflict, ConfigError) as error:
                raise explain(error) from error

        return run_async

    @functools.wraps(tool)
    def run(*args: Any, **kwargs: Any) -> Any:
        try:
            return tool(*args, **kwargs)
        except (*REFUSALS, EditConflict, ConfigError) as error:
            raise explain(error) from error

    return run


def agent_of(ctx: Context) -> Author:
    """Who's calling, for comments and the history."""
    headers = ctx.headers or {}
    name = headers.get(AGENT_HEADER.lower(), "").strip()
    if not name:
        params = ctx.session.client_params
        given = params.client_info.name if params and params.client_info else ""
        name = given.replace("-", " ").replace("_", " ").strip().title()  # claude-code → Claude Code
    return Author(name or "An agent", agent=True)


def run_key_of(ctx: Context) -> str:
    """The key an @agent run's agent comes with (`RUN_HEADER`): what it writes is known to be its run's ("" if none)."""
    return (ctx.headers or {}).get(RUN_HEADER.lower(), "").strip()


def page_path(path: str) -> str:
    """Forgiving about how agents write paths: `/notes/fourier.md` is `notes/fourier`."""
    return path.strip().strip("/").removesuffix(".md")


# ---- What tools return ------------------------------------------------------------------------


class PageEntry(BaseModel):
    path: str
    title: str
    locked: bool  # read-only for agents


class Line(BaseModel):
    line: int
    text: str


class Hit(BaseModel):
    path: str
    title: str
    lines: list[Line]  # the lines that match, numbered from 1


class Written(BaseModel):
    """A page after a change: `version` is what write_page needs next."""

    path: str
    title: str
    version: str


class Edit(BaseModel):
    old_text: Annotated[str, Field(min_length=1, description="Exact text now in the page; must occur exactly once")]
    new_text: str = Field(description="What replaces it ('' removes it)")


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


class AddedImage(BaseModel):
    url: str
    markdown: str  # put this in a page (edit_page, create_page) to show the image or figure


class AddedFile(BaseModel):
    url: str
    markdown: str  # put this in a page (edit_page, create_page), on its own line, to show the file


class VersionEntry(BaseModel):
    version: str  # for read_page_version and restore_page_version
    at: str
    author: str
    agent: bool  # made by an agent
    change: Literal["created", "edited", "moved"]
    moved_from: str | None = None


class PageHistory(BaseModel):
    path: str
    unrecorded: bool  # changed since the newest version (recorded after a minute of quiet); version `now` shows the page as it is
    versions: list[VersionEntry]  # newest first


class ConnectorEntry(BaseModel):
    name: str  # the fence language that embeds it
    title: str
    description: str
    live: bool  # sends new data by itself
    config: dict[str, Any]  # JSON Schema of the YAML in its fence
    written: bool  # a file in Pagefellow (`.connectors/<name>.py`): read_connector, then write_connector to change it
    problem: str | None = None  # its file doesn't make a connector (yet): why


TRY_TIMEOUT = 120.0  # seconds try_connector waits for a first panel
GUIDE = Path(__file__).parent / "connectors" / "guide.md"
EXPLAINERS = Path(__file__).parent / "explainers.md"


def guide() -> str:
    """How to write a connector, and every view, from Pagefellow's code (so it's never out of date)."""
    return f"{GUIDE.read_text(encoding='utf-8')}\n```python\n{inspect.getsource(views)}```\n"


def entry(c: Connector) -> ConnectorEntry:
    written = isinstance(c, ScriptConnector)
    return ConnectorEntry(name=c.name, title=c.title, description=c.description, live=c.live, config=c.schema, written=written)


def written(page: Page) -> Written:
    return Written(path=page.path, title=page.title, version=page.version)


def unlocked(page: Page) -> Page:
    """The page, if agents may change it."""
    if page.locked:
        raise ToolError(f"'{page.path}' is locked: agents can read it, not change it. Propose the change with suggest_edit instead.")
    return page


def apply_edits(page: Page, edits: list[Edit]) -> str:
    """The page with each edit made in turn; refuses (changing nothing) if an old text isn't
    there exactly once, or if the page is locked."""
    text = unlocked(page).content
    for n, edit in enumerate(edits, 1):
        count = text.count(edit.old_text)
        if count != 1:
            where = "isn't in the page (read it again: it may have changed)" if count == 0 else f"is in the page {count} times"
            raise ToolError(f"Edit {n}: old_text {where}; nothing was changed. old_text: {edit.old_text[:200]!r}")
        text = text.replace(edit.old_text, edit.new_text, 1)
    return text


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


# ---- The server ---------------------------------------------------------------------------------


def readable_file(file: str) -> Path:
    """A path an agent gave: a file in the home folder or the temp folder (where agents make them)."""
    path = Path(file).expanduser().resolve()
    if not any(path.is_relative_to(root) for root in (Path.home().resolve(), Path(tempfile.gettempdir()).resolve())):
        raise ToolError(f"{path} isn't in the home or temp folder")
    if not path.is_file():
        raise ToolError(f"No file at {path}")
    return path


def embed(text: str, url: str, caption: str) -> str:
    """`![text](url "caption")`: an image, figure or file shown in a page, its caption the link's title."""
    title = " ".join(caption.split()).replace("\\", "\\\\").replace('"', '\\"')  # a Markdown link title: one line, quoted
    return f'![{text}]({url} "{title}")' if title else f"![{text}]({url})"


def unified_diff(before: str | None, after: str, path: str, version: str) -> str:
    """What a change did, as a unified diff ("" when it changed nothing)."""
    lines = difflib.unified_diff(
        (before or "").splitlines(keepends=True),
        after.splitlines(keepends=True),
        fromfile=f"{path} (before)" if before is not None else "/dev/null",
        tofile=f"{path} ({version})",
    )
    return "".join(lines)


def build(
    store: PageStore,
    comments: CommentStore,
    files: FileStore,
    connectors: dict[str, Connector],
    scripts: ScriptConnectors | None = None,
    sources: SourceStore | None = None,
    lookup: SourceLookup | None = None,
    agents: "Agents | None" = None,
) -> MCPServer:
    server = MCPServer(name=SHORT_NAME, title=NAME, instructions=INSTRUCTIONS)
    sources = sources or SourceStore(store)
    lookup = lookup or SourceLookup()
    versions = PageVersions(store)

    def tool(annotations: ToolAnnotations) -> Callable[[Callable], Callable]:
        return lambda fn: server.tool(annotations=annotations)(explained(fn))

    def asking(ctx: Context) -> AbstractContextManager[None]:
        """While an agent's comment is posted: whose run it is, so its @agent asks another agent (`Agents.asked_by`)."""
        return agents.asked_by(run_key_of(ctx)) if agents else nullcontext()

    # -- Pages

    @tool(READS)
    def list_pages() -> list[PageEntry]:
        """Every page in Pagefellow, in tree order: path and title."""
        return [PageEntry(path=p.path, title=p.title, locked=p.locked) for p in store.index.pages()]

    @tool(READS)
    def search_pages(query: str) -> list[Hit]:
        """Pages whose text contains `query` (ignoring case), with the matching lines. Pages whose
        title matches come first."""
        return [
            Hit(path=hit.path, title=hit.title, lines=[Line(line=m.line, text=m.text) for m in hit.matches])
            for hit in store.index.search(query)
        ]

    @tool(READS)
    def read_page(path: str) -> str:
        """A page's Markdown, after a header with its path, title and version (the version is
        what write_page needs). For a page with pages inside, its path or `<path>/index` alike."""
        page = store.get(page_path(path))
        locked = "locked: true (read-only for agents: propose changes with suggest_edit)\n" if page.locked else ""
        known = {source["id"] for source in sources.all()}
        cited = [f"[@{key}]" for key in citations_in(page.content) if key in known]
        cites = f"cites: {', '.join(cited)} (list_sources with this page says what they are)\n" if cited else ""
        return f"path: {page.path}\ntitle: {page.title}\nversion: {page.version}\n{locked}{cites}\n{page.content}"

    @tool(WRITES)
    def create_page(path: str, content: str, ctx: Context) -> Written:
        """A new page at `path`; inside a page if its path goes on from that page's (`trip/day-one`
        goes inside `trip`). `content` is its Markdown; start it with `# Title`. Refused if a page is
        already there."""
        page = store.create(page_path(path), content, by=agent_of(ctx))
        return written(store.follow_title(page.path, by=agent_of(ctx)))  # its address is its title's

    @tool(WRITES)
    def edit_page(path: str, edits: list[Edit], ctx: Context) -> Written:
        """Changes parts of a page: each edit replaces `old_text`, which must occur exactly once,
        with `new_text`, in order, on the page as it is now (so edits merge with someone typing in
        it). Nothing changes if any edit doesn't fit. Prefer this to write_page."""
        page = store.update(page_path(path), lambda page: apply_edits(page, edits), by=agent_of(ctx))
        return written(store.follow_title(page.path, by=agent_of(ctx)))  # a new title: a new address

    @tool(REPLACES)
    def write_page(path: str, content: str, version: str, ctx: Context) -> Written:
        """Replaces a page's whole Markdown. `version` is from read_page; refused if the page changed
        since (read it again). For changes to parts of a page, use edit_page."""
        unlocked(store.get(page_path(path)))
        page = store.save(page_path(path), content, base=version, by=agent_of(ctx))
        return written(store.follow_title(page.path, by=agent_of(ctx)))

    @tool(WRITES)
    def move_page(path: str, to: str, ctx: Context) -> str:
        """Moves or renames a page, with the pages inside it; links to it (and its own relative
        links) are updated, and its comments go with it. `to` may be inside another page."""
        unlocked(store.get(page_path(path)))
        store.move(page_path(path), page_path(to), by=agent_of(ctx))
        return f"Moved {page_path(path)} to {page_path(to)}; links to it were updated."

    @tool(WRITES)
    def add_image(file: str, ctx: Context, alt: str = "", caption: str = "") -> AddedImage:
        """Keeps an image or a figure in Pagefellow and gives the Markdown that shows it: put that in a
        page with edit_page or create_page, on its own line. `file` is its path on this machine: a PNG,
        JPEG, GIF, WebP, AVIF or SVG image (a screenshot); a Plotly figure saved with
        `fig.write_json(path)` — prefer that for charts: the page shows it interactive (hover,
        zoom, every chart type) in Pagefellow's light and dark theme; or an explainer, an HTML page
        starting with `<!doctype html>` that the page runs in a sandbox (explainer_guide says how
        to write one). `alt` says what it shows; `caption` goes under it (say where the data comes from)."""
        path = readable_file(file)
        stored = files.add(path.read_bytes(), path.name, by=agent_of(ctx))
        text = (alt or stem_of(path.name).replace("-", " ")).replace("]", "\\]")
        return AddedImage(url=stored.url, markdown=embed(text, stored.url, caption))

    @tool(WRITES)
    def add_file(file: str, ctx: Context, name: str = "", caption: str = "") -> AddedFile:
        """Keeps any file in Pagefellow and gives the Markdown that shows it in a page: put that in a
        page with edit_page or create_page, on its own line. `file` is its path on this machine. A PDF
        shows its pages; a video (MP4, WebM, MOV) or sound (MP3, M4A, WAV, Ogg, FLAC) a player; text
        and code (CSV, JSON, Python, …) its contents; anything else (a Word or Excel file, a zip) a
        card to download it. For images, figures and explainers use add_image. `name` is what the
        page calls it (the file's own name if empty, e.g. "Annual report 2025.pdf"); `caption` goes
        under it."""
        path = readable_file(file)
        stored = files.add(path.read_bytes(), path.name, by=agent_of(ctx), any_file=True)
        return AddedFile(url=stored.url, markdown=embed((name or path.name).replace("]", "\\]"), stored.url, caption))

    # -- History

    @tool(READS)
    def page_history(path: str, limit: int = 30) -> PageHistory:
        """A page's versions, newest first: when, by whom (agents marked) and what kind of change.
        Look at one with read_page_version; go back to one with restore_page_version."""
        page = store.get(page_path(path))
        listed = versions.list(page.path)
        return PageHistory(
            path=page.path,
            unrecorded=listed.pending,
            versions=[
                VersionEntry(
                    version=v.id[:12],
                    at=v.at.isoformat(timespec="seconds"),
                    author=v.author.name,
                    agent=v.author.agent,
                    change=v.change,
                    moved_from=v.moved_from.removesuffix(".md") if v.moved_from else None,
                )
                for v in listed.versions[:limit]
            ],
        )

    @tool(READS)
    def read_page_version(path: str, version: str, diff: bool = False, against: str | None = None) -> str:
        """A version of a page (`version` from page_history; `now` is the page as it is, with
        changes not yet recorded): its Markdown, or with `diff` what that change did — a unified
        diff against the version before it, or against the version `against` (any two compared)."""
        page = store.get(page_path(path))
        text = versions.text(page.path, version, against)
        if diff:
            same = "The two versions have the same text." if against else "This version changed nothing in the text."
            return unified_diff(text.previous, text.content, page.path, version) or same
        return f"path: {page.path}\nversion: {version}\n\n{text.content}"

    @tool(WRITES)
    def restore_page_version(path: str, version: str, ctx: Context) -> Written:
        """Puts a page back to the text of an earlier version (from page_history). That's a new change
        on top, recorded under your name, so it can be undone the same way."""
        if version == NOW:
            raise ToolError("`now` is the page as it is; restore one of the versions from page_history")
        unlocked(store.get(page_path(path)))
        page = versions.restore(page_path(path), version, by=agent_of(ctx))
        return written(store.follow_title(page.path, by=agent_of(ctx)))

    # -- Comments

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

    # -- Connectors

    # -- Sources

    @tool(WRITES)
    async def add_source(
        ctx: Context,
        identifier: str = "",
        title: str = "",
        authors: list[str] | None = None,
        year: int | None = None,
        venue: str = "",
        url: str = "",
        kind: SourceType | None = None,
        key: str = "",
        note: str = "",
    ) -> str:
        """Adds a source pages can cite (a paper, a book, a web page) and says its key: cite it in a
        page as [@key]. Give `identifier` — a DOI, an arXiv link or id, or a web address — and Pagefellow
        finds its title, authors, year and venue; or give them yourself (`title` at least, `authors`
        as names are written: "Samuel Sokota"); what you give is kept over what's found. Its key is
        made from its author and year, or is `key` (when a page cites it so already). `note` shows
        after its reference wherever it's listed (an evidence grade, what it's known for). If it's in
        the sources already, it says its key instead of adding it again."""
        found = await lookup.find(identifier) if identifier.strip() else {}
        given = {
            "title": title,
            "author": [name_of(author) for author in authors or [] if author.strip()],
            "issued": {"date-parts": [[year]]} if year else None,
            "container-title": venue,
            "URL": url,
            "type": kind,
            "note": note,
        }
        entry = {**found, **{field: value for field, value in given.items() if value}}
        try:
            added = await asyncio.to_thread(lambda: sources.add(entry, key=key.strip() or None, by=agent_of(ctx)))
        except AlreadyThere as there:
            return f"It's in the sources already: cite it as [@{there.key}]\n{summary(sources.get(there.key))}"
        return f"Added: cite it as [@{added['id']}]\n{summary(added)}"

    @tool(READS)
    def list_sources(query: str = "", page: str = "") -> str:
        """The sources in Pagefellow, one a line (`[@key] Authors (year). Title. Venue. Link`) with how
        many pages cite each: all of them, those whose key, title, authors, year or venue contain
        `query`, or those `page` cites (with keys it cites that no source has)."""
        library = {source["id"]: source for source in sources.all()}
        cited = store.index.cited()
        if page:
            content = store.get(page_path(page)).content
            chosen = [library[key] for key in citations_in(content) if key in library]
            # A key in a sentence (`@word`) that's no source's is just text, as the page shows it.
            missing = [key for key in citations_in(content, bracketed_only=True) if key not in library]
        else:
            chosen, missing = list(library.values()), []
        if query.strip():
            needle = query.casefold()
            chosen = [source for source in chosen if needle in summary(source).casefold()]
        lines = [f"{summary(source)} (cited on {len(cited.get(source['id'], []))} pages)" for source in chosen]
        lines += [f"[@{key}] isn't in the sources: add it with add_source" for key in missing]
        return "\n".join(lines) or "No sources match"

    @tool(READS)
    def list_connectors() -> list[ConnectorEntry]:
        """The connectors a page can embed: a fenced block named after one, its YAML config inside,
        shows its data. Also connector files that don't load yet, with why."""
        broken = [
            ConnectorEntry(name=name, title="", description="", live=False, config={}, written=True, problem=problem)
            for name, problem in (scripts.problems.items() if scripts else [])
        ]
        return [entry(c) for c in connectors.values()] + broken

    @tool(READS)
    async def try_connector(name: str, config: str = "") -> Panel:
        """Runs a connector once with a block's YAML config, as a page would: what it would show
        (a live one's first data), or what's wrong with the config."""
        if name not in connectors:
            why = scripts.problems.get(name) if scripts else None
            raise ToolError(f"'{name}' doesn't load: {why}" if why else f"No connector '{name}'; list_connectors has them all")
        try:
            async with asyncio.timeout(TRY_TIMEOUT):
                return await connectors[name].first(config)
        except TimeoutError:
            raise ToolError(f"It showed nothing within {TRY_TIMEOUT:.0f} s") from None

    @tool(READS)
    def explainer_guide() -> str:
        """How to write an explainer: an interactive HTML page (sliders, step-throughs, diagrams,
        3D) shown inside a page. What the sandbox allows, Pagefellow's kit (its look in light and
        dark, sizing, colours), the libraries there are (D3, three.js, KaTeX), and how to check
        one. Read it before writing one."""
        return EXPLAINERS.read_text(encoding="utf-8")

    @tool(READS)
    def connector_guide() -> str:
        """How to write a connector: the file, its config, live data, packages, errors, how to check
        it, and every view it can show (from Pagefellow's code). Read it before write_connector."""
        return guide()

    @tool(READS)
    def read_connector(name: str) -> str:
        """A connector's Python code: one written in Pagefellow (to change it with write_connector),
        or a built-in one (as an example)."""
        if not scripts:
            raise ToolError("Connector files aren't available here")
        return scripts.source(name)

    @tool(REPLACES)
    async def write_connector(name: str, code: str, ctx: Context) -> ConnectorEntry:
        """Adds a connector, or replaces a written one's code: `code` is a Python file defining one
        @connector named `name` (see connector_guide), with a PEP 723 header for the packages it
        needs. It's saved and checked at once (installing its packages the first time can take a
        minute); an error says what to fix. Pages showing it start over with the new code. Then
        try_connector, and embed it in a page as a fenced block named `name`."""
        if not scripts:
            raise ToolError("Connector files aren't available here")
        return entry(await scripts.write(name, code, by=agent_of(ctx)))

    # -- What agents add: scheduled tasks, where Pagefellow has agents (`pagefellow.agents`)

    if agents:
        agents.add_tools(tool)

    return server
