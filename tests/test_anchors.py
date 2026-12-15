import json
from pathlib import Path

import pytest

from pagefellow.comments.anchors import Anchor, anchor_at, follow, resolve

CASES = json.loads((Path(__file__).parent.parent / "testdata" / "anchors.json").read_text())["resolve"]


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_resolves_like_the_browser(case: dict):
    found = resolve(Anchor(**case["anchor"]), case["text"])
    assert found == (tuple(case["found"]) if case["found"] else None)


def text_of(anchor: Anchor, text: str) -> str | None:
    found = resolve(anchor, text)
    return text[found[0] : found[1]] if found else None


TEXT = "Intro.\n\nThe quick brown fox jumps.\n\nOutro."


def test_follows_its_text_through_edits_around_it():
    anchor = anchor_at(TEXT, TEXT.index("brown"), TEXT.index("brown") + len("brown fox"))
    edited = "A new start.\n\n" + TEXT.replace("Outro.", "A new end.")
    assert text_of(follow(anchor, TEXT, edited), edited) == "brown fox"


def test_edits_inside_its_text_are_part_of_it():
    anchor = anchor_at(TEXT, TEXT.index("quick"), TEXT.index("fox") + 3)
    edited = TEXT.replace("brown", "red")
    assert text_of(follow(anchor, TEXT, edited), edited) == "quick red fox"


def test_text_typed_right_at_its_edges_stays_outside():
    anchor = anchor_at(TEXT, TEXT.index("brown"), TEXT.index("brown") + 5)
    edited = TEXT.replace("brown", "very brown!")
    assert text_of(follow(anchor, TEXT, edited), edited) == "brown"


def test_when_its_text_is_deleted_it_stays_as_it_was():
    anchor = anchor_at(TEXT, TEXT.index("brown"), TEXT.index("brown") + 5)
    edited = TEXT.replace("brown ", "")
    assert follow(anchor, TEXT, edited) == anchor
    assert resolve(anchor, edited) is None


def test_an_anchor_made_before_its_text_was_saved_is_found_in_the_new_text():
    anchor = Anchor("new words", "", "", 0)
    assert text_of(follow(anchor, TEXT, TEXT + " new words"), TEXT + " new words") == "new words"
