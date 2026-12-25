from pathlib import Path

import pytest
from conftest import meanwhile

from pagefellow.pages import AlreadyExists, EditConflict, InvalidPath, PageNotFound, PageStore, address_of, version_of
from pagefellow.state import State


def test_the_version_follows_the_content(tmp_path: Path):
    store = PageStore(tmp_path)
    page = store.create("a", "# A")
    assert page.version == version_of("# A") != version_of("# B")
    assert store.save("a", "# B", base=page.version).version == version_of("# B")


def test_a_stale_edit_gets_the_page_as_it_is_now(tmp_path: Path):
    store = PageStore(tmp_path)
    first = store.create("a", "one")
    store.save("a", "two", base=first.version)
    with pytest.raises(EditConflict) as conflict:
        store.save("a", "three", base=first.version)
    assert conflict.value.current.content == "two"
    assert (tmp_path / "a.md").read_text() == "two"


def test_never_overwrites_or_moves_onto_something(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("a", "A")
    store.create("f/index", "F")
    with pytest.raises(AlreadyExists):
        store.create("a", "again")
    with pytest.raises(AlreadyExists):
        store.move("a", "f")  # the page with pages inside that's there
    with pytest.raises(InvalidPath):
        store.move("a", "f/index")  # `index` is a page's own file, never an address
    with pytest.raises(InvalidPath):
        store.move_folder("f", "f/inner")  # into itself
    assert store.get("a").content == "A"


def test_saving_leaves_no_temporary_files(tmp_path: Path):
    store = PageStore(tmp_path)
    page = store.create("a", "one")
    store.save("a", "two", base=page.version)
    assert sorted(p.name for p in tmp_path.iterdir()) == ["a.md"]


def test_moving_a_page_updates_links_to_it_and_its_own(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("notes/math", "# Math\n\nSee [Fourier](fourier).\n")
    store.create("notes/fourier", "# Fourier\n\nUses [math](math).\n")
    store.create("index", "# Home\n\n[Math](notes/math) and `[code](notes/math)`.\n")
    store.move("notes/math", "archive/math")
    assert store.get("archive/math").content == "# Math\n\nSee [Fourier](../notes/fourier).\n"
    assert store.get("notes/fourier").content == "# Fourier\n\nUses [math](../archive/math).\n"
    assert store.get("index").content == "# Home\n\n[Math](archive/math) and `[code](notes/math)`.\n"


def test_moving_a_folder_updates_links_into_it(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("notes/index", "# Notes\n\n[Math](math)\n")
    store.create("notes/math", "# Math\n")
    store.create("pi", "# Pi\n\n[the notes](/notes/) and [math](notes/math)\n")
    store.move_folder("notes", "work/notes")
    assert store.get("work/notes/index").content == "# Notes\n\n[Math](math)\n"  # moved with it: still right
    assert store.get("pi").content == "# Pi\n\n[the notes](/work/notes/) and [math](work/notes/math)\n"


# ---- Pages inside pages --------------------------------------------------------------------------


def test_a_page_gets_its_folder_when_the_first_page_goes_inside_the_same_page_at_the_same_address(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("notes/math", "# Math\n\nSee [Fourier](fourier) and [home](/).\n")
    store.create("notes/fourier", "# Fourier\n\nUses [math](math).\n")
    store.create("index", "# Home\n\n[Math](notes/math)\n")
    store.arrange("notes", order=["math", "fourier"])
    store.create("notes/math/algebra", "# Algebra\n\nBack to [math](../math/).\n")
    assert not (tmp_path / "notes" / "math.md").exists()
    math = store.get("notes/math")  # its folder's address gives it
    assert math.path == "notes/math/index"
    assert math.content == "# Math\n\nSee [Fourier](../fourier) and [home](/).\n"  # its relative links, from its new place
    assert store.get("notes/fourier").content == "# Fourier\n\nUses [math](math).\n"  # links to it: still right, untouched
    assert store.get("index").content == "# Home\n\n[Math](notes/math)\n"
    assert store.index.folder_settings()["notes"].order == ("math", "fourier")  # where it was in the tree
    store.move("notes/fourier", "notes/math/fourier")  # moving into a page with pages inside: as into a folder
    assert store.get("notes/math/fourier").title == "Fourier"
    current = store.get("notes/math").version
    saved = store.save("notes/math", "# Math\n\nTyped meanwhile.\n", base=current)  # an editor with its old path
    assert (saved.path, store.get("notes/math/index").content) == ("notes/math/index", "# Math\n\nTyped meanwhile.\n")


def test_moving_a_page_into_a_page_without_pages_gives_it_its_folder(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("trip", "# Trip\n")
    store.create("loose", "# Loose\n")
    store.move("loose", "trip/loose")
    assert (tmp_path / "trip" / "index.md").read_text() == "# Trip\n"
    assert store.get("trip/loose").title == "Loose"
    with pytest.raises(InvalidPath):
        store.move("trip", "trip/inner/trip")  # never inside itself
    store.create("solo", "# Solo\n")
    with pytest.raises(InvalidPath):
        store.move("solo", "solo/inside")  # nor a page without pages yet
    assert (tmp_path / "solo.md").exists()


def test_a_folder_always_has_its_page_blank_until_written(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("drawing/sketch", "# Sketch\n")  # the folder, made without its page
    blank = store.get("drawing")
    assert (blank.path, blank.title, blank.content) == ("drawing/index", "drawing", "# drawing\n\n")
    assert not (tmp_path / "drawing" / "index.md").exists()
    store.lock("drawing", True)  # a change writes it
    assert store.get("drawing").locked
    assert (tmp_path / "drawing" / "index.md").exists()
    with pytest.raises(AlreadyExists):
        store.create("drawing", "# A page where the folder is")  # its address is the folder's page


def test_a_page_without_a_title_is_called_by_its_address_never_index(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("events/index", "\n\n")
    store.create("events/talk", "No heading.\n")
    store.create("index", "")
    assert store.get("events").title == "events"
    assert store.get("events/talk").title == "talk"
    assert store.get("index").title == "Home"
    events = next(folder for folder in store.index.tree().folders if folder.name == "events")
    assert events.title == "events"
    assert {page.title for page in events.pages} == {"events", "talk"}


def test_moving_a_page_with_pages_inside_takes_them_along(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("events/index", "# Events\n")
    store.create("events/talk", "# Talk\n")
    store.move("events/index", "archive/events")  # by its own page
    assert store.get("archive/events/talk").title == "Talk"
    store.move("archive/events", "old")  # or by its folder
    assert (store.get("old").path, store.get("old/talk").title) == ("old/index", "Talk")


# ---- Addresses follow titles; old ones lead on ---------------------------------------------------


def remembering(tmp_path: Path) -> PageStore:
    """A store whose moves are remembered, as Pagefellow's is (`pagefellow.state`)."""
    store = PageStore(tmp_path)
    state = State(tmp_path)
    store.observers.append(state)
    store.forward, store.forward_folder = state.forward, state.forward_folder
    return store


def test_a_title_makes_an_address_never_index():
    assert address_of("Fourier séries") == "fourier-series"
    assert address_of("LFG: Lessons from Grok!") == "lfg-lessons-from-grok"
    assert address_of("Index") == "index-page"
    assert address_of("!!!") == "untitled"
    assert len(address_of("word " * 40)) <= 80


def test_the_address_follows_the_title_numbered_if_taken(tmp_path: Path):
    store = remembering(tmp_path)
    store.create("notes/draft", "# Fourier series\n")
    store.create("notes/other", "# Other\n")
    assert store.follow_title("notes/draft").path == "notes/fourier-series"
    assert store.follow_title("notes/fourier-series").path == "notes/fourier-series"  # already there: stays
    store.save("notes/other", "# Fourier series\n", base=store.get("notes/other").version)
    assert store.follow_title("notes/other").path == "notes/fourier-series-2"  # its title's is taken
    assert store.follow_title("notes/fourier-series-2").path == "notes/fourier-series-2"  # and it stays there
    store.create("untitled-page", "No heading.\n")
    store.create("index", "# Welcome\n")
    assert store.follow_title("untitled-page").path == "untitled-page"  # no title to follow
    assert store.follow_title("index").path == "index"  # Home is Pagefellow's own address


def test_a_page_with_pages_inside_takes_them_along_to_its_titles_address(tmp_path: Path):
    store = remembering(tmp_path)
    store.create("events/index", "# Talks and events\n")
    store.create("events/lfg", "# LFG\n")
    assert store.follow_title("events").path == "talks-and-events/index"
    assert store.get("talks-and-events/lfg").title == "LFG"


def test_old_addresses_lead_to_where_the_page_is_now(tmp_path: Path):
    store = remembering(tmp_path)
    store.create("a", "# A\n")
    store.move("a", "b")
    store.move("b", "c")
    assert store.get("a").path == store.get("b").path == "c"  # each old address, however long ago
    saved = store.save("a", "# A\n\nTyped in an editor that still has its old address.\n", base=store.get("c").version)
    assert saved.path == "c"
    store.move("c", "a")  # back again
    assert (store.get("a").path, store.get("b").path, store.get("c").path) == ("a", "a", "a")
    store.create("folder/index", "# Folder\n")
    store.create("folder/inside", "# Inside\n")
    store.move_folder("folder", "renamed")
    assert (store.get("folder").path, store.get("folder/inside").path) == ("renamed/index", "renamed/inside")
    store.create("b", "# A new page where one was\n")
    assert store.get("b").title == "A new page where one was"  # a page there wins
    store.delete("a")
    with pytest.raises(PageNotFound):
        store.get("c")  # nowhere to lead to


def test_an_old_address_leads_to_the_page_while_it_moves_too(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    store = remembering(tmp_path)
    old = "recording"
    opened = meanwhile(store, lambda: (store.get(old).path, store.where_now(old)), monkeypatch)
    store.create("recording", "# The oak worktop\n")
    store.follow_title("recording")
    assert opened[-1].result(5) == ("the-oak-worktop", "the-oak-worktop")
    store.create("recording", "# The museum\n")  # another page, where the first one was made
    store.follow_title("recording")
    assert opened[-1].result(5) == ("the-museum", "the-museum")  # not the page that had the address before it
    store.move("the-museum", "outings")
    assert opened[-1].result(5) == ("outings", "outings")  # from an address it had longer ago
    old = "the-museum"
    store.move("outings", "the-museum")
    assert opened[-1].result(5) == ("the-museum", "the-museum")  # back again
    store.create("trips/index", "# Trips\n")
    old = "trips"
    store.move_folder("trips", "travel")
    assert opened[-1].result(5) == ("travel/index", "travel")


def test_an_edit_and_a_new_page_go_where_the_page_or_folder_is_moving(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    store = remembering(tmp_path)
    store.create("trips/index", "# Trips\n")
    store.create("trips/rome", "# Rome\n")
    typed = lambda: store.update("trips/rome", lambda page: f"{page.content}\nIn May.\n").path
    done = meanwhile(store, lambda: (typed(), store.in_moved_folder("trips/oslo")), monkeypatch)
    store.move_folder("trips", "travel")
    assert done[-1].result(5) == ("travel/rome", "travel/oslo")
    assert store.get("travel/rome").content == "# Rome\n\nIn May.\n"


def test_index_is_never_an_address(tmp_path: Path):
    store = PageStore(tmp_path)
    store.create("x/index", "# X\n")  # a page's own file: fine
    store.create("loose", "# Loose\n")
    with pytest.raises(InvalidPath, match="'index'"):
        store.create("a/index/b", "# B\n")
    for to in ("x/index", "index"):
        with pytest.raises(InvalidPath, match="'index'"):
            store.move("loose", to)


def test_folders_keep_their_order_through_renames_moves_and_deletes(tmp_path: Path):
    store = PageStore(tmp_path)
    for path in ["notes/a", "notes/b", "notes/sub/x", "other/index"]:
        store.create(path, "# Page\n")
    store.arrange("notes", order=["b", "sub/", "a"], space=True)
    settings = (tmp_path / "notes" / ".folder.yaml").read_text()
    assert settings.endswith("space: true\norder:\n- b\n- sub/\n- a\n")
    store.move("notes/b", "notes/c")  # renamed in place: keeps its place
    store.move_folder("notes/sub", "notes/deeper")
    assert store.index.folder_settings()["notes"].order == ("c", "deeper/", "a")
    store.move("notes/a", "other/a")  # moved away: leaves the list
    store.delete("notes/c")
    assert store.index.folder_settings()["notes"].order == ("deeper/",)
    store.arrange("notes", order=[], space=False)
    assert not (tmp_path / "notes" / ".folder.yaml").exists()  # nothing left to say


def test_arranging_keeps_what_it_doesnt_know(tmp_path: Path):
    store = PageStore(tmp_path)
    (tmp_path / ".folder.yaml").write_text("icon: book\norder: [a]\n")
    store.arrange("", space=True)
    assert "icon: book" in (tmp_path / ".folder.yaml").read_text()
    assert store.index.tree().space
