"""Files in pages — images, Plotly figures (a figure's JSON, shown interactive) and explainers (an
HTML page an agent made, run in a sandbox inside the page; `explainers.md`), and any other file
(`/file`): a PDF, a video, a sound or text shows in the page, anything else as a card to download.
Kept in one hidden folder, `.files/` in the content folder, and shown by root-relative Markdown,
`![A chart](/.files/chart-3f9a2c1b.png)`, `![Firms by sector](/.files/firms-0c1d2e3f.plotly.json)`
or `![Annual report.pdf](/.files/annual-report-5e6f7a8b.pdf)`.
One folder, not one per page, so a page that moves keeps its images (and VS Code's preview finds
them too). A file is named by what it was called plus a short hash of its bytes: the same image is
kept once, and a name never changes what it shows (so browsers may keep it forever).

What a file is comes from its bytes, never its name or the browser's word for it. A file the bytes
don't tell keeps the extension it came with, but never one Pagefellow shows (a `.pdf` that isn't one
is a `.bin`), so it's only ever offered to download.

Images follow the pages (FileStore is a page observer, like comments): when a save takes away the
last link to an image, the image goes too — kept in the history first, so it's never lost. When a
link to it comes back (undo, an older version restored), so does the image, from the history; and
until then it's served from there. Without a history, nothing is deleted. Comments link to files
too (what someone attached, what an agent shows in its answer): a file one of them links to stays.
"""

import contextlib
import hashlib
import json
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from pagefellow.history import Author
from pagefellow.pages import PageNotFound, PageStore, write_whole

if TYPE_CHECKING:
    from pagefellow.comments import CommentStore

FOLDER = ".files"
MAX_BYTES = 25 * 1024 * 1024

MEDIA_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "gif": "image/gif",
    "webp": "image/webp",
    "avif": "image/avif",
    "svg": "image/svg+xml",
    "plotly.json": "application/vnd.plotly.v1+json",  # Plotly's own type for a figure (as Jupyter uses)
    "html": "text/html",  # an explainer: served sandboxed (api.py), shown in a frame
}

# Any other file (FileStore.add's `any_file`), shown in the page if browsers can: these by their bytes…
FILE_TYPES = {
    "pdf": "application/pdf",
    "mp4": "video/mp4",
    "mov": "video/quicktime",
    "webm": "video/webm",
    "m4a": "audio/mp4",
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "ogg": "audio/ogg",
    "flac": "audio/flac",
}
# … and text (UTF-8, no control characters) with the extension it came with if it's one of these (for its
# highlighting), else `.txt`. Always served as plain text: a script or page is never run.
TEXT = "text/plain; charset=utf-8"
TEXT_EXTENSIONS = frozenset(
    {"txt", "md", "markdown", "rst", "tex", "bib", "log", "diff", "patch"}  # writing
    | {"csv", "tsv", "json", "jsonl", "ndjson", "yaml", "yml", "toml", "ini", "cfg", "conf", "env", "xml"}  # data and settings
    | {"py", "ipynb", "r", "jl", "sql", "sh", "bash", "zsh", "fish", "ps1", "bat", "dockerfile", "makefile"}  # scripts
    | {"js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "scss", "sass", "less", "vue", "svelte", "graphql", "gql"}  # the web
    | {"c", "h", "cc", "cpp", "hpp", "cxx", "cs", "java", "kt", "kts", "scala", "swift", "m", "go", "rs", "dart"}  # compiled
    | {"rb", "php", "pl", "lua", "hs", "ml", "ex", "exs", "erl", "clj", "el", "vim", "nix", "tf", "proto"}  # and more
)
OTHER = "application/octet-stream"  # anything else: offered to download, never shown

_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}\.(?P<kind>plotly\.json|[a-z0-9]{1,10})")
_LINK = re.compile(rf"/{re.escape(FOLDER)}/(?P<name>{_NAME.pattern})")
FRESH_SECONDS = 600.0  # an image this new may be on its way into a page: a sweep leaves it


def links_in(markdown: str) -> set[str]:
    """The names of the files a page links to (`![…](/.files/<name>)`, or any other way)."""
    return {link["name"] for link in _LINK.finditer(markdown)}


class FileTooBig(Exception):
    def __init__(self) -> None:
        super().__init__(f"Files can be at most {MAX_BYTES // 1024 // 1024} MB")


def media_type_of(kind: str) -> str:
    """The type a file is served as, from its extension (which Pagefellow chose from its bytes)."""
    return MEDIA_TYPES.get(kind) or FILE_TYPES.get(kind) or (TEXT if kind in TEXT_EXTENSIONS else OTHER)


class NotAnImage(ValueError):
    def __init__(self) -> None:
        super().__init__(
            "That isn't an image Pagefellow can show (PNG, JPEG, GIF, WebP, AVIF or SVG), a Plotly figure (fig.write_json)"
            " or an explainer (an HTML page starting with <!doctype html>)"
        )


class FileNotFound(LookupError):
    def __init__(self, name: str):
        super().__init__(f"No file '{name}'")


def kind_of(data: bytes) -> str | None:
    """What the bytes are (an extension from MEDIA_TYPES), or None if not something we show."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[4:12] in (b"ftypavif", b"ftypavis"):
        return "avif"
    head = _past_comments(data[:4096].removeprefix(b"\xef\xbb\xbf").lower())
    if head.startswith((b"<!doctype html", b"<html")):
        return "html"
    if head.startswith(b"<svg") or (head.startswith((b"<?xml", b"<!doctype svg")) and b"<svg" in head):
        return "svg"
    if head.startswith(b"{") and is_figure(data):
        return "plotly.json"
    return None


def file_kind(data: bytes, name: str) -> str:
    """What any file is, as the extension to keep it by: a picture or figure as kind_of says, a PDF,
    a video, a sound or text from its bytes; anything else by the name it came with."""
    kind = kind_of(data) or _media_kind(data)
    if kind:
        return kind
    given = Path(name).suffix.lower().removeprefix(".")
    if _is_text(data):
        given = given or Path(name).name.lower()  # `Makefile`, `Dockerfile`: the name says the language
        return given if given in TEXT_EXTENSIONS else "txt"
    shown = given in MEDIA_TYPES or given in FILE_TYPES or given in TEXT_EXTENSIONS
    return given if re.fullmatch(r"[a-z0-9]{1,10}", given) and not shown else "bin"


MP4_BRANDS = {b"isom", b"iso2", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"dash", b"M4V ", b"MSNV"}


def _media_kind(data: bytes) -> str | None:
    """A PDF, video or sound, from its bytes (a FILE_TYPES extension), or None."""
    if b"%PDF-" in data[:1024]:  # the header may follow some junk, as readers allow
        return "pdf"
    if data[4:8] == b"ftyp":
        brand = data[8:12]
        return "m4a" if brand in (b"M4A ", b"M4B ") else "mov" if brand == b"qt  " else "mp4" if brand in MP4_BRANDS else None
    if data[:4] == b"\x1a\x45\xdf\xa3":
        return "webm" if b"webm" in data[:64] else None  # other Matroska (.mkv) browsers may not play
    if data[:3] == b"ID3" or (len(data) > 1 and data[0] == 0xFF and data[1] & 0xE0 == 0xE0 and data[1] & 0x06):
        return "mp3"  # an ID3 tag, or an MPEG audio frame (layers I to III; AAC's layer bits are 00)
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "wav"
    return {b"OggS": "ogg", b"fLaC": "flac"}.get(data[:4])


_CONTROL = re.compile(rb"[\x00-\x08\x0b\x0e-\x1a\x1c-\x1f\x7f]")  # not tabs, line breaks, form feeds, or a log's colours (ESC)


def _is_text(data: bytes) -> bool:
    if _CONTROL.search(data):
        return False
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def _past_comments(head: bytes) -> bytes:
    """The start of a document past the space and comments before its first tag."""
    head = head.lstrip()
    while head.startswith(b"<!--"):
        end = head.find(b"-->")
        if end < 0:
            return b""
        head = head[end + 3 :].lstrip()
    return head


def is_figure(data: bytes) -> bool:
    """A Plotly figure as `fig.write_json` saves it: an object with a list of traces (`data`), and
    maybe a `layout` and animation `frames`."""
    try:
        figure = json.loads(data)
    except ValueError:  # not JSON, or not UTF-8
        return False
    return (
        isinstance(figure, dict)
        and isinstance(figure.get("data"), list)
        and all(isinstance(trace, dict) for trace in figure["data"])
        and isinstance(figure.get("layout", {}), dict)
        and isinstance(figure.get("frames", []), list)
    )


def stem_of(name: str, otherwise: str = "image") -> str:
    """A file's name as letters, digits and dashes: "Screenshot 2026-10-03 at 14.02.png" → "screenshot-2026-10-03-at-14-02"
    ("firms.plotly.json" → "firms")."""
    stem = re.sub(r"[^a-z0-9]+", "-", Path(name).stem.lower().removesuffix(".plotly")).strip("-")
    return stem[:48].rstrip("-") or otherwise


@dataclass(frozen=True)
class StoredFile:
    name: str
    url: str  # what a page links to: /.files/<name>
    media_type: str


class FileStore:
    def __init__(self, pages: PageStore, comments: "CommentStore | None" = None):
        self.pages = pages
        self.comments = comments  # they link to files as pages do
        self.root = pages.root / FOLDER
        self._writing = threading.Lock()  # uploads run in threads: the same file added twice at once is written once

    def add(self, data: bytes, name: str, *, by: Author | None = None, any_file: bool = False) -> StoredFile:
        """Keeps an image or a figure — or with `any_file`, any file — (once: the same bytes get the
        same name) and says how to link to it."""
        if len(data) > MAX_BYTES:
            raise FileTooBig
        kind = file_kind(data, name) if any_file else kind_of(data)
        if kind is None:
            raise NotAnImage
        stem = stem_of(name, "image" if kind in MEDIA_TYPES else "file")
        file = self.root / f"{stem}-{hashlib.sha256(data).hexdigest()[:8]}.{kind}"
        with self._writing:
            if not file.exists():
                history = self.pages.history
                if history:
                    history.begin(by)
                self.root.mkdir(exist_ok=True)
                write_whole(file, data)
                if history:
                    history.record(f"Add {FOLDER}/{file.name}", file, by=by)
        return StoredFile(file.name, f"/{FOLDER}/{file.name}", media_type_of(kind))

    def read(self, name: str) -> tuple[StoredFile, Path | bytes]:
        """A stored file by name — where it is, or its bytes from the history if it's been deleted.
        Only names Pagefellow gives out, so nothing else is ever served."""
        match = _NAME.fullmatch(name)
        if not match:
            raise FileNotFound(name)
        stored = StoredFile(name, f"/{FOLDER}/{name}", media_type_of(match["kind"]))
        file = self.root / name
        if file.is_file():
            return stored, file
        data = self.pages.history.latest(f"{FOLDER}/{name}") if self.pages.history else None
        if data is None:
            raise FileNotFound(name)
        return stored, data

    # ---- Following the pages (PageStore calls these as changes happen, its lock held) ---------

    def saved(self, page: str, before: str, after: str) -> list[Path]:
        """Images the page stopped linking to go, if no page links to them; ones it links to again come back."""
        was, now = links_in(before), links_in(after)
        return [*self._bring_back(now), *self._forget(was - now)]

    def moved(self, pages: list[str], moved: Callable[[str], str]) -> list[Path]:
        return []  # links are root-relative: nothing to do

    def restored(self, pages: list[str], trash: Path, moved: Callable[[str], str]) -> list[Path]:
        """Pages came back from the trash (and their comments, which come before this): the images they link to come back too."""
        texts = []
        for page in pages:
            with contextlib.suppress(PageNotFound):
                texts.append(self.pages.get(moved(page)).content)
            if self.comments:
                texts.append(self.comments.written_on(moved(page)))
        return self._bring_back({name for text in texts for name in links_in(text)})

    def deleted(self, pages: list[str], trash: Path) -> list[Path]:
        """Pages went (into the trash): so do images no page links to anymore (not ones added just now).
        They're in the history first, and come back from there if a page that links to them does."""
        if not self.root.is_dir():
            return []
        settled = time.time() - FRESH_SECONDS
        return self._forget({f.name for f in self.root.iterdir() if _NAME.fullmatch(f.name) and f.stat().st_mtime < settled})

    def _bring_back(self, names: set[str]) -> list[Path]:
        history, back = self.pages.history, []
        for name in names:
            file = self.root / name
            with self._writing:
                data = history.latest(f"{FOLDER}/{name}") if history and not file.exists() else None
                if data is not None:
                    self.root.mkdir(exist_ok=True)
                    write_whole(file, data)
                    back.append(file)
        return back

    def _forget(self, names: set[str]) -> list[Path]:
        history = self.pages.history
        names = {n for n in names if (self.root / n).is_file()}
        if not history or not names:
            return []  # without a history, a deletion couldn't be undone
        linked = self.pages.index.mentioned(f"/{FOLDER}/{name}" for name in names)
        names = {name for name in names if f"/{FOLDER}/{name}" not in linked}
        if names and self.comments:
            names -= links_in(self.comments.written())
        if not names:
            return []
        history.commit()  # each image is in the history before it goes
        gone = []
        for name in names:
            if history.has(f"{FOLDER}/{name}"):
                (self.root / name).unlink()
                gone.append(self.root / name)
        return gone
