"""Pages a block names (`PagePath`): from the page it's on, as they are now, and kept right when they move
(`pagefellow.connectors.places`)."""

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from pagefellow.app import create_app
from pagefellow.connectors import ConfigError, ConnectorConfig, PagePath, connector
from pagefellow.connectors.places import page_fields, placed, relocated
from pagefellow.pages import PageStore
from pagefellow.state import State
from pagefellow.views import Note, Panel


class ShelfConfig(ConnectorConfig):
    folder: PagePath = "."
    """The pages to show: those inside this one, or another's."""
    also: PagePath | None = None
    """Another page to show beside them."""
    file: str = "notes.txt"
    """Not a page: left as it is."""


@connector("shelf", title="Shelf")
def shelf(config: ShelfConfig) -> Panel:
    return Panel(views=[Note(text=f"{config.folder}|{config.also}|{config.file}")])


SCHEMA = shelf.schema
same = lambda address: address


def config_of(source: str) -> dict:
    return yaml.safe_load(source)


def test_a_page_path_says_so_in_the_schema():
    assert page_fields(SCHEMA) == {"folder": ".", "also": None}


@pytest.mark.parametrize(
    ("value", "page", "address"),
    [
        (".", "recipes/index", "recipes"),  # a page with pages inside: the folder's address
        (".", "recipes/shakshuka", "recipes/shakshuka"),
        ("..", "recipes/shakshuka", "recipes"),
        ("./mains", "recipes/index", "recipes/mains"),
        ("../books", "reading/papers/index", "reading/books"),
        (".", "index", ""),  # Home: the top
        ("notes/fourier", "anywhere", "notes/fourier"),
        ("/notes/fourier/", "anywhere", "notes/fourier"),
    ],
)
def test_pages_are_named_from_the_blocks_page_or_the_top(value: str, page: str, address: str):
    assert config_of(placed(f"folder: {value}", SCHEMA, page, same))["folder"] == address


def test_the_default_is_filled_in_and_a_config_without_pages_runs_as_written():
    assert config_of(placed("file: a.txt", SCHEMA, "recipes/index", same)) == {"file": "a.txt", "folder": "recipes"}
    assert placed("folder: recipes", SCHEMA, "recipes/index", same) == "folder: recipes"  # already right: as written
    assert placed("show: [load]", {"properties": {"show": {"type": "array"}}}, None, same) == "show: [load]"


def test_an_old_address_leads_where_the_page_went():
    where = {"learning/papers": "reading/papers"}.get
    assert config_of(placed("also: learning/papers", SCHEMA, "x", lambda a: where(a, a)))["also"] == "reading/papers"


def test_a_page_that_cant_be_is_the_blocks_to_fix():
    with pytest.raises(ConfigError, match="above the top"):
        placed("folder: ../..", SCHEMA, "recipes/index", same)
    with pytest.raises(ConfigError, match="isn't on one"):
        placed("", SCHEMA, None, same)  # `.` from no page


def test_a_move_rewrites_blocks_that_name_the_page_and_nothing_else():
    page = """# Reading

```shelf
folder: learning/papers  # the library
also: "/learning/papers/attention"
file: learning/papers
```

```shelf
folder: ..
```

```python
folder: learning/papers
```

folder: learning/papers
"""
    moved = lambda path: path.replace("learning/", "reading/", 1) if path.startswith("learning/papers") else path
    fields = {"shelf": ["folder", "also"]}.get
    after = relocated(page, lambda name: fields(name, []), moved)
    assert after == page.replace(
        'folder: learning/papers  # the library\nalso: "/learning/papers/attention"',
        'folder: reading/papers  # the library\nalso: "/reading/papers/attention"',
    )


@pytest.fixture
def client(tmp_path: Path):
    content = tmp_path / "content"
    (content / "recipes").mkdir(parents=True)
    (content / "index.md").write_text("# Home\n")
    (content / "recipes" / "index.md").write_text("# Recipes\n\n```shelf\n```\n")
    (content / "recipes" / "soup.md").write_text("# Soup\n\n```shelf\nfolder: ..\n```\n")
    (content / "list.md").write_text("# List\n\n```shelf\nfolder: recipes\n```\n")
    with TestClient(create_app(content, tmp_path / "dist", connectors={"shelf": shelf})) as client:
        yield client


def shown(client: TestClient, source: str, page: str | None) -> str:
    with client.websocket_connect("/api/live") as socket:
        socket.send_json({"type": "watch", "block": "b1", "connector": "shelf", "source": source, "page": page})
        update = socket.receive_json()
    return update["panel"]["views"][0]["text"] if update["panel"] else update["problem"]["message"]


def test_a_block_shows_its_own_page_and_follows_it_when_it_moves(client: TestClient):
    assert shown(client, "", "recipes/index") == "recipes|None|notes.txt"
    assert shown(client, "folder: ..", "recipes/soup") == "recipes|None|notes.txt"
    assert client.patch("/api/folders/recipes", json={"to": "food/recipes"}).status_code == 204
    assert shown(client, "", "food/recipes/index") == "food/recipes|None|notes.txt"
    assert shown(client, "folder: recipes", "list") == "food/recipes|None|notes.txt"  # an old address leads on
    assert client.get("/api/pages/list").json()["content"] == "# List\n\n```shelf\nfolder: food/recipes\n```\n"  # and is rewritten
    assert client.get("/api/pages/food/recipes/soup").json()["content"].endswith("```shelf\nfolder: ..\n```\n")
    assert shown(client, "folder: ../../..", "food/recipes/index").endswith("leads above the top of the pages")


def test_run_once_and_tried_by_an_agent_from_a_page(client: TestClient):
    panel = client.post("/api/connectors/shelf", json={"source": "", "page": "recipes/soup"}).json()
    assert panel["views"][0]["text"] == "recipes/soup|None|notes.txt"
    assert client.post("/api/connectors/shelf", json={"source": ""}).status_code == 422  # `.` from no page


def test_a_block_that_waits_for_a_move_holds_nobody_else_up(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    """The page it names is moving: it waits for that in a thread, not in the one that answers everybody."""
    halfway, go_on = threading.Event(), threading.Event()
    update_links = PageStore._update_links

    def slowly(*args):
        halfway.set()
        go_on.wait(20)
        return update_links(*args)

    monkeypatch.setattr(PageStore, "_update_links", slowly)
    with ThreadPoolExecutor(4) as pool:
        moving = pool.submit(client.patch, "/api/folders/recipes", json={"to": "food"})
        assert halfway.wait(10)
        once = pool.submit(client.post, "/api/connectors/shelf", json={"source": "folder: recipes", "page": "list"})
        watched = pool.submit(shown, client, "folder: recipes", "list")
        time.sleep(0.3)  # both wait by now
        try:
            assert pool.submit(client.get, "/api/me").result(5).status_code == 200
            assert not once.done() and not watched.done()
        finally:
            go_on.set()
        assert moving.result(10).status_code == 204
        assert once.result(10).json()["views"][0]["text"] == watched.result(10) == "food|None|notes.txt"


def test_a_page_store_finds_where_an_address_is_now(tmp_path: Path):
    store = PageStore(tmp_path)
    state = State(tmp_path)
    store.observers.append(state)
    store.forward, store.forward_folder = state.forward, state.forward_folder
    store.create("learning/papers/attention", "# Attention\n")
    store.create("learning/page", "# Page\n")
    store.move_folder("learning/papers", "reading/papers")
    store.move("learning/page", "reading/page")
    assert store.where_now("learning/papers") == "reading/papers"  # a folder without a page of its own
    assert store.where_now("learning/papers/attention") == "reading/papers/attention"
    assert store.where_now("learning/page") == "reading/page"
    assert store.where_now("reading") == "reading"
    assert store.where_now("nowhere") == "nowhere"
    assert store.where_now("bad/../path") == "bad/../path"


def test_a_folder_moved_before_its_own_page_was_kept_is_found_by_where_its_pages_went(tmp_path: Path):
    store = PageStore(tmp_path)
    state = State(tmp_path)
    store.forward, store.forward_folder = state.forward, state.forward_folder
    store.create("food/recipes/soup", "# Soup\n")
    store.create("food/recipes/stew", "# Stew\n")
    store.create("food/stew", "# Another stew\n")
    # As a move of a folder without a page of its own left them until 2026-12-16: its pages' moves only.
    state.run(
        *(
            ("INSERT INTO moves (path, now, at) VALUES (?, ?, '')", pair)
            for pair in [
                ("recipes/soup", "food/recipes/soup"),
                ("recipes/stew", "food/recipes/stew"),
                ("recipes/old-stew", "food/stew"),  # one that moved away by itself later doesn't outvote them
            ]
        )
    )
    assert store.where_now("recipes") == "food/recipes"
    assert store.in_moved_folder("recipes/bread") == "food/recipes/bread"


def test_a_trailing_slash_stays_when_a_block_is_rewritten():
    moved = lambda path: "reading/papers" if path == "learning/papers" else path
    after = relocated("```shelf\nfolder: learning/papers/\n```\n", lambda name: ["folder"], moved)
    assert after == "```shelf\nfolder: reading/papers/\n```\n"
