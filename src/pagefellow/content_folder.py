"""The content folder: where the pages are, and getting it ready the first time a hub runs on it.

It's `PAGEFELLOW_CONTENT`, else `content/` in the folder Pagefellow is started from. On a first run Pagefellow makes
the folder, starts its history (a git repository: each change made through Pagefellow becomes a commit, so
any of them can be looked up and undone, `pagefellow.history`) and writes a page to start from. It writes only
into a folder without pages: one that has pages, and no history, is left as it is, and Pagefellow says how to
start one.
"""

import os
from pathlib import Path

import pygit2
from pygit2.enums import RepositoryOpenFlag

from pagefellow.environment import BadSetting
from pagefellow.history import History
from pagefellow.index import scan
from pagefellow.pages import PageStore

# The first page of a new hub: an ordinary page (Home, so the app opens it), to change or delete. A paragraph is one
# line of it (`\` joins them here): Pagefellow shows a line break in a page as one.
WELCOME = """\
# Home

Welcome to your hub: pages in Markdown that you and your agents write together. This is one of them, and \
Pagefellow opens it first. Change it, or delete it, as you like.

- **Make a page** with **+** beside Pages in the sidebar. Its first line, `# Its title`, gives it its address. A \
page can hold pages too: "Add page inside" in its "…" menu.
- **Edit** by clicking anywhere in a page. It stays as it looks, the Markdown shows where the cursor is, and what \
you type is saved by itself. Type `/` for what can go in a page: an image, a table, math, code, a live block, a \
link to another page.
- **Find** a page with `Ctrl+P`, and search them all with `Ctrl+Shift+F`.
- **Comment** on text by selecting it. **Every version** of a page is behind "Saved", at the top right.

Each page is a Markdown file in Pagefellow's folder, so other programs can read and change them too. Agents on this \
machine (Claude Code, for one) work with the pages through Pagefellow's MCP server, at `/api/mcp`.
"""


def locate() -> Path:
    """Where the pages are: `PAGEFELLOW_CONTENT`, else `content/` in the current folder (BadSetting if it's a file)."""
    folder = Path(os.environ.get("PAGEFELLOW_CONTENT") or "content").expanduser().absolute()
    if folder.exists() and not folder.is_dir():
        raise BadSetting(f"The pages' folder {folder} is a file: set PAGEFELLOW_CONTENT to a folder")
    return folder


def prepare(root: Path) -> list[str]:
    """Gets the content folder ready for a hub: made if it's missing, with a history and a first page if
    it has no pages yet. Says what it did, or what's missing, a line each (nothing for a folder in use)."""
    said = []
    if not root.exists():
        root.mkdir(parents=True, mode=0o700)  # the person's own: not for every account on the machine to read
        said.append(f"Made the folder for the pages: {root}")
    pages = scan(root).pages
    try:
        repo = pygit2.Repository(str(root), RepositoryOpenFlag.NO_SEARCH)
    except pygit2.GitError:
        if pages:
            return [*said, f"{root} has no history (it isn't a git repository): to keep every version of its pages, git init it"]
        repo = pygit2.init_repository(str(root))
        said.append("Started its history (git): every change made through Pagefellow is kept, to look up or undo")
    if not pages and repo.head_is_unborn:
        history = History(repo)
        PageStore(root, history).create("index", WELCOME)
        history.commit()
        said.append(f"Wrote a page to start from: {root / 'index.md'}")
    return said
