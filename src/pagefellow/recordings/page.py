"""A recording as a page: what's on it, and where it goes."""

import contextlib
import re
from collections.abc import Sequence
from datetime import datetime

from pagefellow.history import Author
from pagefellow.index import Folder
from pagefellow.pages import AlreadyExists, PageNotFound, PageStore, address_of
from pagefellow.recordings.schemas import RecordingPiece
from pagefellow.recordings.store import RATE
from pagefellow.recordings.write_up import Ask, Place, WriteUp

NEW_PARAGRAPH = 2.0  # seconds of silence that start one
LONG_PARAGRAPH = 700  # characters after which the next sentence does
NOTHING_HEARD = "*Nothing was said, or it couldn't be heard.*"
TEXT_FOLLOWS = "*It's being written down: the text comes here.*"
PLACES = 200  # folders to choose a recording's from, at most
INSIDE = 8  # … and pages in each, to tell what it's for

_MARKDOWN = re.compile(r"([\\`*_\[\]<>$|~])")
_STARTS_BLOCK = re.compile(r"^(\s*)([#+-]|\d+(?=[.)]))")


def plain(text: str) -> str:
    """Text as it was said, whatever it would mean in Markdown: "$5 or $10" isn't a formula."""
    text = _MARKDOWN.sub(r"\\\1", text)
    return _STARTS_BLOCK.sub(lambda m: f"{m[1]}{m[2]}\\" if m[2][0].isdigit() else f"{m[1]}\\{m[2]}", text)


def paragraphs(pieces: Sequence[RecordingPiece]) -> list[str]:
    """The pieces as running text, as it was heard: a new paragraph after a longer silence, or when one gets long."""
    found: list[str] = []
    ended = 0.0  # when the last one that had text did
    for piece in pieces:
        text = piece.text.strip()
        if not text:
            continue
        pause = piece.start + piece.quiet - ended
        full = found and len(found[-1]) > LONG_PARAGRAPH and found[-1].endswith((".", "?", "!"))
        if not found or pause >= NEW_PARAGRAPH or full:
            found.append(text)
        else:
            found[-1] += f" {text}"
        ended = piece.end
    return found


def lasting(samples: int) -> str:
    """How long a recording is: `48 s`, `4 min 12 s`, `1 h 5 min`."""
    seconds = round(samples / RATE)
    hours, minutes = seconds // 3600, seconds // 60 % 60
    if hours:
        return f"{hours} h {minutes} min"
    return f"{minutes} min {seconds % 60} s" if minutes else f"{seconds} s"


def moment(started: datetime) -> str:
    return f"{started.day} {started:%b %Y, %H:%M}"  # as the device's clock had it


def title_of(started: datetime) -> str:
    return f"Recording {moment(started)}"


def embed_of(address: str, samples: int) -> str:
    return f"![Recording, {lasting(samples)}]({address})"


def body_of(text: Sequence[str]) -> str:
    return "\n\n".join(plain(paragraph) for paragraph in text)


def text_of(pieces: Sequence[RecordingPiece], problem: str | None = None) -> str:
    """What was heard, and why there's no more of it if so, as the page has it."""
    body = body_of(paragraphs(pieces))
    if problem:
        body += f"\n\n*The rest isn't written down: {plain(problem)}. The sound has all of it.*"
    return body.strip() or NOTHING_HEARD


def content_of(started: datetime, address: str, samples: int, text: str) -> str:
    """The page as it's made: what was heard, under the sound."""
    return f"---\nicon: 🎙️\n---\n# {title_of(started)}\n\n{embed_of(address, samples)}\n\n{text}\n"


def with_text(content: str, text: str) -> str:
    """The page of a long recording, now that it's written down: where it says so, or at the end if the person took that away."""
    if content.count(TEXT_FOLLOWS) == 1:
        return content.replace(TEXT_FOLLOWS, text)
    return f"{content.rstrip()}\n\n{text}\n"


def with_write_up(content: str, started: datetime, address: str, samples: int, pieces: Sequence[RecordingPiece], made: WriteUp) -> str:
    """The page with what Claude made of it: a title instead of the moment, the summary and to-dos under the
    sound, the better text. Where the person changed the page meanwhile, theirs stays: each part only
    takes the place of what Pagefellow wrote there."""
    title = re.sub(r"[\\`*_\[\]<>$|~#]", "", made.title).strip()[:100]
    if title:
        content = re.sub(rf"^# {re.escape(title_of(started))}$", lambda _: f"# {title}", content, count=1, flags=re.MULTILINE)
    heard = body_of(paragraphs(pieces))
    if content.count(heard) == 1:
        content = content.replace(heard, f"## Transcript\n\n{body_of(made.paragraphs)}")
    lines = [plain(line) for line in made.summary]
    top = "\n".join(f"- {line}" for line in lines) if len(lines) > 1 else "".join(lines)
    if made.todos:
        top += "\n\n## To do\n\n" + "\n".join(f"- [ ] {plain(todo)}" for todo in made.todos)
    embed = f"![{moment(started)} · {lasting(samples)}]({address})"
    under = re.compile(rf"^!\[[^\]\n]*\]\({re.escape(address)}\)$", re.MULTILINE)  # or the title, if the player is gone
    if not under.search(content):
        under, embed = re.compile(r"^# .*$", re.MULTILINE), ""
    return under.sub(lambda found: f"{embed or found[0]}\n\n{top.strip()}", content, count=1)


def ask_of(ask: Ask) -> str:
    """An ask from a recording, as the comment that asks @agent on its page, with what was said that it's from."""
    return f"@agent {plain(ask.ask)}\n\nFrom this recording: “{plain(ask.said)}”"


def places(pages: PageStore, but: str) -> list[Place]:
    """The folders a recording could go in: all `but` the one they're all in at first."""
    found: list[Place] = []

    def look(folder: Folder, trail: str) -> None:
        for inner in folder.folders:
            if inner.path == but:
                continue
            title = f"{trail} / {inner.title}" if trail else inner.title
            inside = [page.title for page in inner.pages if page.path != f"{inner.path}/index"]
            found.append(Place(inner.path, title, tuple([*(f.title for f in inner.folders), *inside][:INSIDE])))
            look(inner, title)

    look(pages.index.tree(), "")
    return found[:PLACES]


def move(pages: PageStore, path: str, folder: str, by: Author) -> str:
    """The page in that folder, numbered if there's one of that name; where it is then."""
    name = path.removesuffix("/index").rpartition("/")[2]
    number = 1
    while True:
        to = f"{folder}/{name}" if number == 1 else f"{folder}/{name}-{number}"
        try:
            pages.move(path, to, by=by)
            return pages.get(to).path
        except AlreadyExists:
            number += 1


def folder_for(pages: PageStore, folder: str, by: Author) -> str:
    """The folder recordings go in, with a page of its own; where it is now, if the person moved or renamed it."""
    try:
        return pages.get(f"{folder}/index").path.removesuffix("/index")
    except PageNotFound:
        name = folder.rsplit("/", 1)[-1].replace("-", " ").capitalize()
        with contextlib.suppress(AlreadyExists):  # another recording, finished in the same moment, just made it
            pages.create(f"{folder}/index", f"---\nicon: 🎙️\n---\n# {name}\n", by=by)
        return folder


def make(pages: PageStore, folder: str, content: str, started: datetime, by: Author) -> str:
    """The recording's page, numbered if there's one of that minute; its path."""
    address = f"{folder_for(pages, folder, by)}/{address_of(title_of(started))}"
    number = 1
    while True:
        try:
            return pages.create(address if number == 1 else f"{address}-{number}", content, by=by).path
        except AlreadyExists:
            number += 1


def unlink(pages: PageStore, address: str, by: Author) -> None:
    """Takes a deleted recording's player off the pages that have it; the text stays."""
    line = re.compile(rf"^[ \t]*!\[[^\]\n]*\]\({re.escape(address)}[^)\n]*\)[ \t]*\n(?:[ \t]*\n)?", re.MULTILINE)
    for path in pages.index.containing(address):
        pages.update(
            path,
            lambda page: line.sub("", page.content).replace(f"\n{TEXT_FOLLOWS}\n", ""),
            by=by,
            summary=f"Delete the recording on {path}",
        )
