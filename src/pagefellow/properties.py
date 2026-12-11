"""A page's properties: YAML front matter at the top of its Markdown, as Obsidian, Jekyll and Hugo
write it. In the page itself, so properties move with it, are in its history, and agents see them:

    ---
    locked: true
    ---
    # Title

The ones Pagefellow acts on: `locked: true` — agents may read the page, not change it (the MCP server
refuses; they can still comment) — and `icon:`, shown before its title wherever the page is named:
an emoji (`icon: 🚀`), or an image Pagefellow keeps (`icon: /.files/logo-3f9a2c1b.png`).

The rule for what counts as front matter is the editor's too (`web/src/editor/frontmatter-syntax.ts`):
`---` on the first line, then lines that look like YAML (`key: value`, `- item`, indented lines,
comments; no blank lines), closed by `---` or `...`.
"""

import re
from typing import Any

import yaml

OPEN = re.compile(r"---[ \t]*")
CLOSE = re.compile(r"(?:---|\.\.\.)[ \t]*")
YAML_LINE = re.compile(r"[ \t]*#.*|[ \t]*-(?:[ \t].*)?|[^\s#:-][^:]*:(?:[ \t].*)?|[ \t]+\S.*")


def split(markdown: str) -> tuple[str | None, str]:
    """The front matter's YAML (None if there's none) and the Markdown after it."""
    lines = markdown.split("\n")
    if len(lines) < 3 or not OPEN.fullmatch(lines[0]) or not YAML_LINE.fullmatch(lines[1]):
        return None, markdown
    for n, line in enumerate(lines[1:], 1):
        if CLOSE.fullmatch(line):
            return "\n".join(lines[1:n]), "\n".join(lines[n + 1 :])
        if not YAML_LINE.fullmatch(line):
            break
    return None, markdown  # not closed: not front matter


def properties_of(markdown: str) -> dict[str, Any]:
    front, _ = split(markdown)
    try:
        data = yaml.safe_load(front) if front else {}
    except yaml.YAMLError:
        return {}
    return data if isinstance(data, dict) else {}


def is_locked(markdown: str) -> bool:
    """Locked for agents: they may read it, not change it."""
    return properties_of(markdown).get("locked") is True


ICON_FILE = re.compile(r"/\.files/[a-z0-9-]+\.(?:png|jpg|gif|webp|avif|svg)")  # a picture Pagefellow keeps: not elsewhere, not a PDF
ICON_TEXT = 16  # characters at most: an emoji is a few (👩🏽‍💻 is 4); words aren't icons


def icon_of(markdown: str) -> str | None:
    """The page's icon (`icon:` in its front matter): an emoji (or a few characters), or an image
    Pagefellow keeps (`/.files/…`); None without one, or for anything else."""
    icon = properties_of(markdown).get("icon")
    if not isinstance(icon, str) or not (icon := icon.strip()):
        return None
    if icon.startswith("/"):
        return icon if ICON_FILE.fullmatch(icon) else None
    return icon if len(icon) <= ICON_TEXT else None


def with_lock(markdown: str, locked: bool) -> str:
    """The page locked or unlocked: its `locked` line set or taken out, the rest as it was (a
    front matter left empty goes too)."""
    front, body = split(markdown)
    lines = [line for line in (front.split("\n") if front else []) if not re.match(r"locked[ \t]*:", line)]
    if locked:
        lines.insert(0, "locked: true")
    return f"---\n{'\n'.join(lines)}\n---\n{body}" if lines else body
