"""The MCP tools for files in pages (`pagefellow.files`): images, figures, explainers and any other file. Added to
the server by `pagefellow.mcp_server.build`."""

import tempfile
from pathlib import Path

from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import BaseModel

from pagefellow.files import FileStore, stem_of
from pagefellow.tooling import READS, WRITES, Tool, agent_of


class AddedImage(BaseModel):
    url: str
    markdown: str  # put this in a page (edit_page, create_page) to show the image or figure


class AddedFile(BaseModel):
    url: str
    markdown: str  # put this in a page (edit_page, create_page), on its own line, to show the file


EXPLAINERS = Path(__file__).parent / "explainers.md"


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


def add_tools(tool: Tool, files: FileStore) -> None:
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

    @tool(READS)
    def explainer_guide() -> str:
        """How to write an explainer: an interactive HTML page (sliders, step-throughs, diagrams,
        3D) shown inside a page. What the sandbox allows, Pagefellow's kit (its look in light and
        dark, sizing, colours), the libraries there are (D3, three.js, KaTeX), and how to check
        one. Read it before writing one."""
        return EXPLAINERS.read_text(encoding="utf-8")
