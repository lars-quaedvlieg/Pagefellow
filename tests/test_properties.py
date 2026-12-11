"""Page properties: YAML front matter at the top of a page (the same rule as the editor's)."""

import pytest

from pagefellow.index import title_of
from pagefellow.properties import icon_of, is_locked, properties_of, split, with_lock


@pytest.mark.parametrize(
    ("markdown", "front"),
    [
        ("---\nlocked: true\n---\n# Title\n", "locked: true"),
        ("---\ntags:\n  - a\n# a comment\n...\nText\n", "tags:\n  - a\n# a comment"),
        ("---\n\nlocked: true\n---\n", None),  # a blank line first: a rule, not front matter
        ("---\nlocked: true\n\n# Title\n", None),  # never closed
        ("---\nJust a sentence after a rule.\n---\n", None),  # not YAML: a rule and a setext heading
        ("# Title\n---\nlocked: true\n---\n", None),  # only at the very top
        ("---\n---\n", None),
    ],
)
def test_front_matter_is_yaml_between_dashes_at_the_top(markdown: str, front: str | None):
    assert split(markdown)[0] == front


def test_properties_and_the_lock():
    assert properties_of("---\nlocked: true\ntags: [a, b]\n---\n# T\n") == {"locked": True, "tags": ["a", "b"]}
    assert properties_of("---\nlocked: [\n---\n") == {}  # broken YAML: no properties
    assert is_locked("---\nlocked: true\n---\n") and not is_locked("---\nlocked: no way\n---\n") and not is_locked("# T\n")


def test_locking_and_unlocking_keep_the_rest():
    assert with_lock("# Title\n\nText\n", True) == "---\nlocked: true\n---\n# Title\n\nText\n"
    assert with_lock("---\nlocked: true\n---\n# Title\n", False) == "# Title\n"
    assert with_lock("---\ntags: [a]\nlocked: false\n---\n# T\n", True) == "---\nlocked: true\ntags: [a]\n---\n# T\n"
    assert with_lock("---\nlocked: true\ntags: [a]\n---\n# T\n", False) == "---\ntags: [a]\n---\n# T\n"


def test_the_title_comes_after_the_front_matter():
    assert title_of("---\n# not a heading: a YAML comment\nlocked: true\n---\n# Real\n", "file") == "Real"


@pytest.mark.parametrize(
    ("markdown", "icon"),
    [
        ("---\nicon: 🚀\n---\n# Title\n", "🚀"),
        ("---\nicon: 👩🏽‍💻\n---\n", "👩🏽‍💻"),  # one emoji of several characters
        ("---\nicon: /.files/logo-3f9a2c1b.png\n---\n", "/.files/logo-3f9a2c1b.png"),  # an image Pagefellow keeps
        ("---\nicon: /.files/report-3f9a2c1b.pdf\n---\n", None),  # a file Pagefellow keeps, but not a picture
        ("---\nicon: https://example.com/tracker.png\n---\n", None),  # never one from elsewhere
        ("---\nicon: /etc/passwd\n---\n", None),
        ("---\nicon: A whole sentence is not an icon\n---\n", None),
        ("---\nicon: 3\n---\n", None),  # YAML reads a number
        ('---\nicon: ""\n---\n', None),
        ("# No front matter\n", None),
    ],
)
def test_icons(markdown, icon):
    assert icon_of(markdown) == icon
