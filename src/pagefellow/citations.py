"""Citations in a page, read the way the editor's parser reads them (`web/src/editor/citation-syntax.ts`):
Pandoc's syntax — `[@key]`, `[@a; @b]`, `[see @a, p. 3]`, `[-@a]` (the year only), or `@a` in a
sentence — never in code, math, front matter, link targets or web addresses. `testdata/citations.json`
holds both readers to the same cases. The library they cite is `pagefellow.sources`.
"""

import re

# A key: starts with a letter, digit or `_`; punctuation only inside (`a:b`, not `a.` at a sentence's end).
KEY = r"[A-Za-z0-9_](?:[A-Za-z0-9_]|[:.#$%&+?<>~/-](?=[A-Za-z0-9_]))*"
# A key in a citation: `@key` not right after a letter, a digit, `@` or `\` (an email, `\@`).
_AT_KEY = re.compile(rf"(?<![\w@\\])@({KEY})")

# What isn't the page's running text — the same as the editor's parser (`web/src/editor/`) reads it;
# `testdata/citations.json` holds both to the same cases.
_FENCE = re.compile(r"^[ \t>]*(`{3,}|~{3,})")
_REFERENCE_DEFINITION = re.compile(r"^ {0,3}\[[^\]\n]+\]:")
_CODE_SPAN = re.compile(r"(`+)(?:(?!\1).)+?\1")
_LINK_TARGET = re.compile(r"(?<=\]\()[^)\n]*(?=\))")
_WEB_ADDRESS = re.compile(r"(?<![\w/])(?:https?://|www\.)[^\s<]+", re.IGNORECASE)


def _is_word(c: str) -> bool:
    return c.isascii() and (c.isalnum() or c == "_")


def _escaped(text: str, at: int) -> bool:
    count = 0
    while at - count - 1 >= 0 and text[at - count - 1] == "\\":
        count += 1
    return count % 2 == 1


def bracketed_keys(inside: str) -> list[str] | None:
    """The keys of a `[…]` citation's inside (`see @a, p. 3; @b`): each item's first key. None if it
    isn't a citation: every item needs a key."""
    keys = []
    for item in inside.split(";"):
        found = _AT_KEY.search(item)
        if not found:
            return None
        keys.append(found.group(1))
    return keys


def _blocks_out(markdown: str) -> list[str]:
    """The page's lines, with front matter, fenced code, display math and link definitions blanked."""
    lines = markdown.split("\n")
    if lines and lines[0].strip() == "---":
        end = next((n for n in range(1, len(lines)) if lines[n].strip() in ("---", "...")), None)
        if end is not None:
            lines = [""] * (end + 1) + lines[end + 1 :]
    kept: list[str] = []
    n = 0
    while n < len(lines):
        line = lines[n]
        stripped = line.strip()
        if opening := _FENCE.match(line):
            fence = opening.group(1)
            kept.append("")
            n += 1
            while n < len(lines):
                closing = _FENCE.match(lines[n])
                only_fence = not lines[n].strip(" \t>" + fence[0])
                kept.append("")
                n += 1
                if closing and closing.group(1)[0] == fence[0] and len(closing.group(1)) >= len(fence) and only_fence:
                    break
            continue
        if stripped.startswith(("$$", "\\[")):
            close = "$$" if stripped.startswith("$$") else "\\]"
            rest = stripped[2:]
            if close in rest:  # on one line: display math only if nothing follows it
                inline = close == "$$" and rest[rest.index(close) + 2 :].strip()
                kept.append(line if inline else "")
                n += 1
                continue
            end = next((m for m in range(n + 1, len(lines)) if not lines[m].strip() or close in lines[m]), None)
            if end is not None and lines[end].strip():  # closed before a blank line
                kept += [""] * (end - n + 1)
                n = end + 1
                continue
        kept.append("" if _REFERENCE_DEFINITION.match(line) else line)
        n += 1
    return kept


def _inline_math(text: str) -> list[tuple[int, int]]:
    """Where `$…$` and `\\(…\\)` are, by the editor's rules (`math-syntax.ts`): pandoc's for `$`, so
    prices stay prices. Within a paragraph (it ends at a blank line)."""
    spans = []
    at = 0
    while at < len(text):
        c = text[at]
        paragraph_end = text.find("\n\n", at)
        end = len(text) if paragraph_end < 0 else paragraph_end
        if c == "\\" and text.startswith("\\(", at):
            close = at + 2
            while close < end - 1:
                if text[close] == "\\":
                    if text[close + 1] == ")":
                        spans.append((at, close + 2))
                        break
                    close += 1
                close += 1
            at = spans[-1][1] if spans and spans[-1][0] == at else at + 2
            continue
        if c == "\\":
            at += 2  # an escape: `\$` is a dollar sign
            continue
        if c == "$" and (found := _dollar_math(text, at, end)):
            spans.append(found)
            at = found[1]
            continue
        at += 1
    return spans


def _dollar_math(text: str, at: int, end: int) -> tuple[int, int] | None:
    char = lambda i: text[i] if 0 <= i < end else ""
    space = lambda c: c in (" ", "\t")
    if char(at - 1) == "$" or _is_word(char(at - 1)) or space(char(at + 1)):
        return None
    for close in range(at + 1, end):
        if text[close] != "$" or _escaped(text, close):
            continue
        prev, after = char(close - 1), char(close + 1)
        if after != "$" and not _is_word(after) and not space(prev):
            return None if close == at + 1 else (at, close + 1)
        if space(prev) and (close + 1 >= end or space(after)):
            continue
        return None
    return None


def _blank(text: str, spans: list[tuple[int, int]]) -> str:
    chars = list(text)
    for start, stop in spans:
        for i in range(start, stop):
            if chars[i] != "\n":
                chars[i] = " "
    return "".join(chars)


def _prose(markdown: str) -> str:
    """The page's running text: code, math, front matter, link targets and web addresses blanked out."""
    text = "\n".join(_blocks_out(markdown))
    text = _blank(text, [m.span() for m in _CODE_SPAN.finditer(text)])
    text = _blank(text, _inline_math(text))
    return _blank(text, [m.span() for pattern in (_LINK_TARGET, _WEB_ADDRESS) for m in pattern.finditer(text)])


def citations_in(markdown: str, *, bracketed_only: bool = False) -> list[str]:
    """The keys a page cites, in the order it first cites them: in `[@…]` citations, and `@key` in
    a sentence (which counts only if the library has that key: `@agent` in a page is just text).
    `bracketed_only`: only those in `[@…]`, which are meant as citations whatever the library has."""
    text = _prose(markdown)
    found: list[tuple[int, str]] = []
    at = text.find("[")
    while at >= 0:
        close = _bracket_close(text, at) if not _escaped(text, at) else None
        if close is not None and (keys := bracketed_keys(text[at + 1 : close])) is not None:
            found += [(at, key) for key in keys]
            text = _blank(text, [(at, close + 1)])
            at = close
        at = text.find("[", at + 1)
    if not bracketed_only:
        found += [(m.start(), m.group(1)) for m in _AT_KEY.finditer(text)]
    found.sort()
    return list(dict.fromkeys(key for _, key in found))


def _bracket_close(text: str, at: int) -> int | None:
    """The `]` closing a citation's `[` at `at`, on its line; None if there isn't one, or a `(` or `[` follows it (a link)."""
    close = at + 1
    while close < len(text):
        c = text[close]
        if c == "\\":
            close += 2
            continue
        if c in "[\n":
            return None
        if c == "]":
            return None if text[close + 1 : close + 2] in ("(", "[") else close
        close += 1
    return None
