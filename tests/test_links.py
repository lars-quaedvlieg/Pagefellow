import pytest

from pagefellow.links import resolve, retarget


@pytest.mark.parametrize(
    ("href", "page", "target"),
    [
        ("math", "notes/fourier", "notes/math"),
        ("../pi", "notes/fourier", "pi"),
        ("/notes/math", "projects/x", "notes/math"),
        ("notes/math.md", "index", "notes/math"),
        ("ideas#steps", "projects/hub/index", "projects/hub/ideas"),  # a folder's page links into the folder
        ("../", "notes/fourier", "index"),
        ("/projects/hub/", "pi", "projects/hub"),
        ("https://example.com/x", "pi", None),
        ("mailto:me@example.com", "pi", None),
        ("#section", "pi", None),
        ("/api/info", "pi", None),
    ],
)
def test_resolves_links_like_the_web_app(href: str, page: str, target: str | None):
    assert resolve(href, page) == target


def moving(old: str, new: str):
    return lambda path: new + path[len(old) :] if path == old or path.startswith(old + "/") else path


def test_links_to_a_moved_page_follow_it_in_their_own_style():
    page = "See [math](math), [abs](/notes/math), [md](math.md#L3 'title') and [ref].\n\n[ref]: <math>\n"
    moved = moving("notes/math", "archive/maths")
    assert retarget(page, "notes/fourier", "notes/fourier", moved) == (
        "See [math](../archive/maths), [abs](/archive/maths), [md](../archive/maths.md#L3 'title') and [ref].\n\n"
        "[ref]: <../archive/maths>\n"
    )


def test_a_moved_pages_own_links_still_lead_where_they_did():
    page = "Back to [the notes](./) and [Fourier](fourier), up to [home](../)."
    moved = moving("notes/math", "archive/2026/math")
    assert retarget(page, "notes/math", "archive/2026/math", moved) == (
        "Back to [the notes](../../notes/) and [Fourier](../../notes/fourier), up to [home](../../)."
    )


def test_links_between_pages_that_moved_together_stay_as_written():
    page = "[sibling](b) and [outside](../pi)"
    moved = moving("notes", "archive/notes")
    assert retarget(page, "notes/a", "archive/notes/a", moved) == "[sibling](b) and [outside](../../pi)"


def test_code_and_other_sites_are_never_touched():
    page = "`[x](math)` and [site](https://example.com/math)\n\n```md\n[x](math)\n```\n[x](math)\n"
    moved = moving("notes/math", "m")
    assert retarget(page, "notes/a", "notes/a", moved) == (
        "`[x](math)` and [site](https://example.com/math)\n\n```md\n[x](math)\n```\n[x](../m)\n"
    )


def test_unrelated_links_and_pages_are_unchanged():
    page = "[a](fourier) [b](/pi) ![img](figure.png)"
    assert retarget(page, "notes/a", "notes/a", moving("projects", "work")) == page
