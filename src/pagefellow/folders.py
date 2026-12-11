"""How a folder shows: the order of what's in it, and whether it's a space (a project with a page
tree of its own, in the sidebar's space switcher). Kept in the folder, in `.folder.yaml` — with
the pages, in their history, readable and writable by agents and by hand:

    # How this folder shows in Pagefellow. Written by Pagefellow; fine to edit by hand.
    space: true
    order:
    - overview
    - setup/
    - notes

`order` names the pages and folders in it (`notes` is the page `notes.md`, or else the folder;
`notes/` is always the folder); what it doesn't name follows, folders first, by title. A file
that can't be read never breaks the tree: it's read as defaults. Keys Pagefellow doesn't know are
kept when it writes.
"""

from collections.abc import Callable
from dataclasses import dataclass

import yaml

FILE = ".folder.yaml"
HEADER = "# How this folder shows in Pagefellow. Written by Pagefellow; fine to edit by hand.\n"


@dataclass(frozen=True)
class FolderSettings:
    space: bool = False
    order: tuple[str, ...] = ()


def _data(text: str | None) -> dict:
    try:
        data = yaml.safe_load(text) if text else {}
    except yaml.YAMLError:
        return {}
    return data if isinstance(data, dict) else {}


def parse(text: str | None) -> FolderSettings:
    data = _data(text)
    order = data.get("order")
    names = tuple(str(name) for name in order if isinstance(name, str | int | float)) if isinstance(order, list) else ()
    return FolderSettings(space=data.get("space") is True, order=tuple(dict.fromkeys(names)))


def updated(text: str | None, *, order: list[str] | None = None, space: bool | None = None) -> str | None:
    """The file's text with these settings changed (None: leave them), or None if nothing's left."""
    data = _data(text)
    if order is not None:
        data["order"] = list(dict.fromkeys(order))
    if space is not None:
        data["space"] = space
    known = {key: data.pop(key) for key in ("space", "order") if key in data}  # first, in this order
    data = {key: value for key, value in {**known, **data}.items() if value not in (False, [], None)}
    if not data:
        return None
    return HEADER + yaml.safe_dump(data, sort_keys=False, default_flow_style=False, allow_unicode=True, width=1000)


def child(folder: str, name: str) -> str:
    return f"{folder}/{name}" if folder else name


def followed(settings: FolderSettings, folder: str, moved: Callable[[str], str]) -> tuple[str, ...]:
    """The folder's order after a move: a page or folder renamed in place keeps its place; one
    moved elsewhere leaves the list."""
    order = []
    for name in settings.order:
        before = child(folder, name.rstrip("/"))
        after = moved(before)
        if after.removesuffix("/index") == before:  # in place (a page that got pages inside, too)
            order.append(name)
        elif after.rpartition("/")[0] == folder:
            order.append(after.rpartition("/")[2] + ("/" if name.endswith("/") else ""))
    return tuple(order)
