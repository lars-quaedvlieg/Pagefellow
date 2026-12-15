"""Where a comment sits in a page's text, held so it survives edits — the W3C Web Annotation way
(a text quote with some context around it, and a position as a hint), as Hypothesis does it.

- `anchor_at` describes a range of the text; `resolve` finds it again in a text that has
  changed since (the browser does the same, in `web/src/editor/anchors.ts`, tested against the
  same cases in `testdata/anchors.json`).
- `follow` keeps an anchor on its text through an edit Pagefellow saw (before → after): the text
  it was on, mapped through the edit.
"""

import difflib
from collections.abc import Callable
from dataclasses import dataclass

CONTEXT = 32  # characters of context kept on each side


@dataclass(frozen=True)
class Anchor:
    quote: str  # the text the comment is on
    prefix: str  # the text just before it
    suffix: str  # the text just after it
    start: int  # where it was, as a hint when the quote occurs more than once


def anchor_at(text: str, start: int, end: int) -> Anchor:
    return Anchor(text[start:end], text[max(0, start - CONTEXT) : start], text[end : end + CONTEXT], start)


def resolve(anchor: Anchor, text: str) -> tuple[int, int] | None:
    """Where the anchor's text is in `text`: the occurrence whose context fits best (nearest the
    hint on a tie); None when the quote isn't there anymore."""
    if not anchor.quote:
        return None
    best: tuple[int, int] | None = None
    best_score = (-1, 0)
    at = text.find(anchor.quote)
    while at != -1:
        score = (_fit(anchor, text, at), -abs(at - anchor.start))
        if score > best_score:
            best, best_score = (at, at + len(anchor.quote)), score
        at = text.find(anchor.quote, at + 1)
    return best


def _fit(anchor: Anchor, text: str, at: int) -> int:
    """How many characters of context around `at` match the anchor's."""
    before = text[max(0, at - len(anchor.prefix)) : at]
    after = text[at + len(anchor.quote) : at + len(anchor.quote) + len(anchor.suffix)]
    fit = 0
    for a, b in zip(reversed(before), reversed(anchor.prefix), strict=False):
        if a != b:
            break
        fit += 1
    for a, b in zip(after, anchor.suffix, strict=False):
        if a != b:
            break
        fit += 1
    return fit


def follow(anchor: Anchor, before: str, after: str) -> Anchor:
    """The anchor after `before` became `after`: on the same text, now wherever that went. If its
    text was deleted, the anchor stays as it was (it no longer resolves: the text is gone)."""
    found = resolve(anchor, before)
    if found is None:  # not in the old text (written before it was saved, say): look in the new
        again = resolve(anchor, after)
        return anchor_at(after, *again) if again else anchor
    move = _mapping(before, after)
    start, end = move(found[0], start=True), move(found[1], start=False)
    # A diff may align spaces oddly ("the lazy dog" → "the dog" keeps " dog"): no new space at the edges.
    if not anchor.quote[:1].isspace():
        while start < end and after[start].isspace():
            start += 1
    if not anchor.quote[-1:].isspace():
        while end > start and after[end - 1].isspace():
            end -= 1
    return anchor_at(after, start, end) if start < end else anchor


def _mapping(before: str, after: str) -> Callable[..., int]:
    """Maps positions in `before` to `after`. Text inserted right at a range's edge stays outside
    the range; an edge inside replaced text moves to the replacement's edge (the range keeps it)."""
    # An edit is usually in one place: diff only what lies between the common start and end.
    limit = min(len(before), len(after))
    head = 0
    while head < limit and before[head] == after[head]:
        head += 1
    tail = 0
    while tail < limit - head and before[-1 - tail] == after[-1 - tail]:
        tail += 1
    old, new = before[head : len(before) - tail], after[head : len(after) - tail]
    opcodes = difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes()

    def move(position: int, *, start: bool) -> int:
        if position < head:
            return position
        if position > len(before) - tail:
            return position + len(after) - len(before)
        x = position - head
        for op, i1, i2, j1, j2 in opcodes:
            if op == "equal" and i1 <= x < i2:
                return head + j1 + (x - i1)
            if op == "insert" and x == i1:
                return head + (j2 if start else j1)
            if op in ("delete", "replace") and i1 <= x < i2:
                return head + (j1 if start or x == i1 else j2)
        return head + len(new)  # the end of the changed part

    return move
