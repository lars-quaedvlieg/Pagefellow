"""Pagefellow for agents: an MCP server, at /api/mcp on Pagefellow itself (Streamable HTTP).

Agents on Pagefellow's machine (Claude Code and others) read, search, write and edit pages, read and answer
comments, and look at connectors — through the same stores as the browser, so the person's open
editor merges an agent's edit as it lands, and every change is attributed: comments are marked
AI, and the history commits an agent's changes separately, with the agent as their author.

Who the agent is: an `X-Pagefellow-Agent` header if its MCP config sends one, else the name its client
gives (Claude Code says "claude-code"). Only reachable from the machine itself: the SDK refuses any
Host other than localhost, so /api/mcp through a tunnel or proxy is turned away.
"""

from collections.abc import Callable
from contextlib import AbstractContextManager, nullcontext
from typing import TYPE_CHECKING, Annotated

from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import BaseModel, Field

from pagefellow.brand import NAME, SHORT_NAME
from pagefellow.citations import citations_in
from pagefellow.comments import CommentStore
from pagefellow.comments import tools as comments_tools
from pagefellow.connectors import Connector
from pagefellow.connectors import tools as connectors_tools
from pagefellow.connectors.scripts import ScriptConnectors
from pagefellow.files import FileStore
from pagefellow.files import tools as files_tools
from pagefellow.history import tools as history_tools
from pagefellow.history.versions import PageVersions
from pagefellow.pages import Page, PageStore
from pagefellow.sources import SourceLookup, SourceStore
from pagefellow.sources import tools as sources_tools
from pagefellow.tooling import READS, REPLACES, WRITES, Written, agent_of, explained, page_path, run_key_of, unlocked, written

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


# ---- What the core's tools return -------------------------------------------------------------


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


class Edit(BaseModel):
    old_text: Annotated[str, Field(min_length=1, description="Exact text now in the page; must occur exactly once")]
    new_text: str = Field(description="What replaces it ('' removes it)")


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


# ---- The server ---------------------------------------------------------------------------------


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

    def in_moved_folder(path: str) -> tuple[str, str | None]:
        """A path an agent gave, in its folder's new place if that moved away (`PageStore.in_moved_folder`), and
        what to tell it then."""
        now = store.in_moved_folder(path)
        if now == path:
            return path, None
        return now, f"The folder of {path} moved: it went to {now} (use the addresses list_pages gives)"

    @tool(WRITES)
    def create_page(path: str, content: str, ctx: Context) -> Written:
        """A new page at `path`; inside a page if its path goes on from that page's (`trip/day-one`
        goes inside `trip`). `content` is its Markdown; start it with `# Title`. Refused if a page is
        already there. Into a folder that has moved, it goes where the folder is now, and says so."""
        path, note = in_moved_folder(page_path(path))
        page = store.create(path, content, by=agent_of(ctx))
        return written(store.follow_title(page.path, by=agent_of(ctx)), note)  # its address is its title's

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
        links) are updated, and its comments go with it. `to` may be inside another page; inside a
        folder that has moved, it goes where the folder is now."""
        unlocked(store.get(page_path(path)))
        to, note = in_moved_folder(page_path(to))
        store.move(page_path(path), to, by=agent_of(ctx))
        return f"Moved {page_path(path)} to {to}; links to it were updated." + (f" {note}." if note else "")

    # -- Each feature's (its folder's `tools.py`)

    files_tools.add_tools(tool, files)
    history_tools.add_tools(tool, store, versions)
    comments_tools.add_tools(tool, store, comments, asking)
    sources_tools.add_tools(tool, store, sources, lookup)
    connectors_tools.add_tools(tool, connectors, scripts, store.where_now)

    # -- What agents add: scheduled tasks, where Pagefellow has agents (`pagefellow.agents`)

    if agents:
        agents.add_tools(tool)

    return server
