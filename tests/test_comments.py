import json
from pathlib import Path

import pygit2
import pytest
from conftest import meanwhile

from pagefellow.comments import (
    AmbiguousQuote,
    CommentStore,
    NotASuggestion,
    Origin,
    QuoteNotFound,
    SuggestionOutdated,
    ThreadNotFound,
    latest_after,
)
from pagefellow.comments.anchors import anchor_at, resolve
from pagefellow.history import Author, History
from pagefellow.pages import PageStore
from pagefellow.state import State

ME = Author("Robin", agent=False)
CLAUDE = Author("Claude", agent=True)
TEXT = "# Notes\n\nThe quick brown fox jumps over the lazy dog.\n"


@pytest.fixture
def stores(tmp_path: Path) -> tuple[PageStore, CommentStore]:
    pages = PageStore(tmp_path)
    comments = CommentStore(pages)
    pages.observers.append(comments)
    pages.create("notes", TEXT)
    return pages, comments


def on(text: str, words: str):
    at = text.index(words)
    return anchor_at(text, at, at + len(words))


def quoted(pages: PageStore, comments: CommentStore, page: str = "notes") -> list[str | None]:
    """The text each thread is on, now."""
    text = pages.get(page).content
    found = [resolve(t.anchor, text) if t.anchor else None for t in comments.threads(page)]
    return [text[f[0] : f[1]] if f else None for f in found]


def test_a_thread_with_replies_resolved_and_reopened(stores):
    _, comments = stores
    thread = comments.start("notes", "Too vague?", ME, on(TEXT, "brown fox"))
    comments.reply("notes", thread.id, "Sharpened it.", CLAUDE)
    comments.set_resolved("notes", thread.id, True)
    [saved] = comments.threads("notes")
    assert [(c.author.name, c.body) for c in saved.comments] == [("Robin", "Too vague?"), ("Claude", "Sharpened it.")]
    assert saved.resolved and saved.comments[1].author.agent
    assert not comments.set_resolved("notes", thread.id, False).resolved


def test_comments_live_beside_the_page_not_in_it(stores, tmp_path: Path):
    pages, comments = stores
    comments.start("notes", "A note on the page as a whole", ME, None)
    assert pages.get("notes").content == TEXT
    data = json.loads((tmp_path / ".comments" / "notes.json").read_text())
    assert data["threads"][0]["comments"][0]["body"] == "A note on the page as a whole"
    assert [f.name for f in pages.index.tree().folders] == []  # hidden from the page tree


def test_deleting_a_reply_or_the_whole_thread(stores, tmp_path: Path):
    _, comments = stores
    thread = comments.start("notes", "First", ME, None)
    reply = comments.reply("notes", thread.id, "Second", ME).comments[1]
    comments.delete("notes", thread.id, reply.id)
    assert [c.body for c in comments.threads("notes")[0].comments] == ["First"]
    comments.delete("notes", thread.id)
    assert comments.threads("notes") == []
    assert not (tmp_path / ".comments" / "notes.json").exists()
    with pytest.raises(ThreadNotFound):
        comments.reply("notes", thread.id, "Too late", ME)


def test_agents_point_at_text_by_quoting_it(stores):
    pages, comments = stores
    comments.start_on_quote("notes", "Which dog?", CLAUDE, "lazy dog")
    assert quoted(pages, comments) == ["lazy dog"]
    with pytest.raises(QuoteNotFound):
        comments.start_on_quote("notes", "?", CLAUDE, "a cat")


def test_comments_follow_their_text_through_saves(stores):
    pages, comments = stores
    comments.start("notes", "On the fox", ME, on(TEXT, "brown fox"))
    comments.start("notes", "On the dog", ME, on(TEXT, "lazy dog"))
    page = pages.save("notes", "# Notes\n\nA new first line.\n\nThe quick brown fox leaps over the dog.\n", base=pages.get("notes").version)
    assert quoted(pages, comments) == ["brown fox", "dog"]  # "lazy" was deleted: the thread keeps what's left
    page = pages.save("notes", page.content.replace("brown fox", "brown sly fox"), base=page.version)
    assert quoted(pages, comments) == ["brown sly fox", "dog"]  # edits inside its text are part of it
    pages.save("notes", page.content.replace(" the dog", ""), base=page.version)
    assert quoted(pages, comments) == ["brown sly fox", None]  # all of its text gone: the thread stays, on no text


def test_comments_move_and_go_with_their_page(stores, tmp_path: Path):
    pages, comments = stores
    comments.start("notes", "Hi", ME, None)
    pages.move("notes", "archive/notes")
    assert [t.comments[0].body for t in comments.threads("archive/notes")] == ["Hi"]
    pages.move_folder("archive", "old")
    assert len(comments.threads("old/notes")) == 1
    pages.delete_folder("old")
    assert not (tmp_path / ".comments" / "old" / "notes.json").exists()


@pytest.mark.parametrize("address", ["notes", "archive/notes"])
def test_a_comment_posted_while_its_page_moves_is_kept_with_the_others(stores, tmp_path: Path, address: str, monkeypatch):
    pages, comments = stores
    state = State(tmp_path)
    pages.observers.append(state)
    pages.forward = state.forward
    comments.start("notes", "Before", ME, None)
    posted = meanwhile(pages, lambda: comments.start(address, "Meanwhile", ME, None), monkeypatch)
    pages.move("notes", "archive/notes")
    posted[-1].result(5)
    assert [t.comments[0].body for t in comments.threads("archive/notes")] == ["Before", "Meanwhile"]


def test_a_folder_without_a_page_of_its_own_moves_with_its_comments_and_old_address(stores, tmp_path: Path):
    pages, comments = stores
    state = State(tmp_path)
    pages.observers.append(state)
    pages.forward, pages.forward_folder = state.forward, state.forward_folder
    pages.create("trip/days/one", "# Day one\n")
    comments.start("trip/index", "Where to?", ME, None)  # on the folder's own page, which nobody wrote (2026-12-16: left behind)
    pages.move_folder("trip", "travel/trip")
    assert [t.comments[0].body for t in comments.threads("travel/trip/index")] == ["Where to?"]
    assert not (tmp_path / ".comments" / "trip" / "index.json").exists()
    assert pages.get("trip").path == "travel/trip/index"  # its old address leads on


def test_open_threads_across_pages(stores):
    pages, comments = stores
    pages.create("other", "# Other\n")
    open_one = comments.start("notes", "Open", ME, None)
    done = comments.start("other", "Done", ME, None)
    comments.set_resolved("other", done.id, True)
    assert [(page, t.id) for page, t in comments.open_threads()] == [("notes", open_one.id)]


def test_a_save_and_the_comments_it_moved_are_one_history_entry(tmp_path: Path):
    repo = pygit2.init_repository(tmp_path)
    repo.config["user.name"], repo.config["user.email"] = "Robin", "robin@example.com"
    history = History.of(tmp_path)
    pages = PageStore(tmp_path, history)
    comments = CommentStore(pages)
    pages.observers.append(comments)
    page = pages.create("notes", TEXT)
    comments.start("notes", "On the fox", ME, on(TEXT, "brown fox"))
    history.commit()
    pages.save("notes", "Before.\n\n" + TEXT, base=page.version)
    history.commit()
    commit = repo[repo.head.target]
    assert commit.message == "Edit notes"
    changed = {d.new_file.path for d in repo.diff(commit.parents[0], commit).deltas}
    assert changed == {"notes.md", ".comments/notes.json"}


def test_a_suggestion_is_accepted_into_the_page_as_its_suggesters_change(stores):
    pages, comments = stores
    thread = comments.suggest("notes", "Foxes are red.", CLAUDE, "quick brown fox", "quick red fox")
    assert thread.suggestion and thread.suggestion.replacement == "quick red fox"
    assert pages.get("notes").content == TEXT  # nothing changes until it's accepted
    decided = comments.decide("notes", thread.id, True, ME)
    assert pages.get("notes").content == TEXT.replace("brown", "red")
    assert decided.resolved and decided.suggestion and decided.suggestion.outcome == "accepted"
    assert (decided.comments[-1].author, decided.comments[-1].body) == (ME, "Accepted")
    with pytest.raises(NotASuggestion):  # decided once
        comments.decide("notes", thread.id, False, ME)


def test_a_rejected_suggestion_changes_nothing_and_an_outdated_one_cant_be_accepted(stores):
    pages, comments = stores
    rejected = comments.suggest("notes", "Shorter?", CLAUDE, "jumps over", "leaps over")
    assert comments.decide("notes", rejected.id, False, ME).suggestion.outcome == "rejected"  # type: ignore[union-attr]
    assert pages.get("notes").content == TEXT
    outdated = comments.suggest("notes", "Which dog?", CLAUDE, "lazy dog", "sleepy dog")
    pages.update("notes", lambda page: page.content.replace("lazy dog", "cat"))
    with pytest.raises(SuggestionOutdated):
        comments.decide("notes", outdated.id, True, ME)
    plain = comments.start("notes", "Just a comment", ME, None)
    with pytest.raises(NotASuggestion):
        comments.decide("notes", plain.id, True, ME)


def test_a_suggestion_names_text_that_is_there_once(stores):
    _, comments = stores
    with pytest.raises(QuoteNotFound):
        comments.suggest("notes", "?", CLAUDE, "a cat", "a dog")
    with pytest.raises(AmbiguousQuote):
        comments.suggest("notes", "?", CLAUDE, "o", "0")


def test_comments_from_before_branching_stay_as_they_were_and_fields_from_a_newer_hub_are_skipped(stores, tmp_path: Path):
    _, comments = stores
    file = tmp_path / ".comments" / "notes.json"
    file.parent.mkdir(parents=True, exist_ok=True)
    old = {"id": "c1", "author": {"name": "Robin", "agent": False}, "created": "2026-12-01T10:00:00+00:00", "body": "Old"}
    newer = {**old, "id": "c2", "body": "From a newer hub", "parent": "c1", "reactions": ["+1"]}
    file.write_text(json.dumps({"threads": [{"id": "t1", "anchor": None, "resolved": False, "comments": [old, newer], "later": 1}]}))
    [thread] = comments.threads("notes")  # a field it doesn't know isn't an error
    assert [c.parent for c in thread.comments] == [None, "c1"]
    comments.reply("notes", "t1", "A reply", ME)
    written = json.loads(file.read_text())["threads"][0]["comments"]
    assert "parent" not in written[0] and "run" not in written[0]  # unchanged: as an older hub wrote it
    assert written[2]["parent"] == "c2" and "run" not in written[2]
    assert "origin" not in json.loads(file.read_text())["threads"][0]  # a thread's origin too, only when it has one


def test_what_goes_on_from_a_comment_ends_where_it_was_last_written_in(stores):
    _, comments = stores
    thread = comments.start("notes", "first", ME, None)
    say = lambda body, parent: comments.reply("notes", thread.id, body, ME, parent=parent).comments[-1].id
    first = thread.comments[0].id
    one = say("one way", first)
    other = say("another way", first)
    on_one = say("further on the one way", one)  # the later branch to start, but not the last written in
    thread = comments.thread("notes", thread.id)
    assert latest_after(thread, first) == latest_after(thread, one) == on_one
    assert latest_after(thread, other) == other and latest_after(thread, "gone") == "gone"
    # A comment that starts a branch of its own is left out, with what follows it; above it, it makes no difference.
    assert latest_after(thread, first, apart=[one]) == other and latest_after(thread, first, apart=[one, other]) == first
    assert latest_after(thread, one, apart=[first, one]) == on_one


def test_a_thread_keeps_the_answer_it_goes_on_from(stores):
    _, comments = stores
    origin = Origin("notes/other", "t0", "c0", "run0")
    made = comments.start("notes", "Going on here", ME, None, origin=origin)
    [thread] = comments.threads("notes")
    assert thread.id == made.id and thread.origin == origin
