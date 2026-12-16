import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pygit2
import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp_types import Implementation

from pagefellow.app import create_app
from pagefellow.brand import AGENT_HEADER
from pagefellow.comments import CommentStore
from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.connectors.scripts import ScriptConnectors
from pagefellow.files import FileStore
from pagefellow.history import AGENT_EMAIL, Author, History
from pagefellow.mcp_server import build
from pagefellow.pages import PageStore
from pagefellow.state import State
from pagefellow.tooling import agent_of
from pagefellow.views import Note, Panel

PERSON = Author("Ada", agent=False)


class EchoConfig(ConnectorConfig):
    text: str = "hello"


@connector("echo", title="Echo")
def echo(config: EchoConfig) -> Panel:
    """Repeats its text."""
    return Panel(views=[Note(text=config.text)])


@pytest.fixture
def hub(tmp_path: Path):
    repo = pygit2.init_repository(str(tmp_path), initial_head="main")
    repo.config["user.name"] = "Ada"
    repo.config["user.email"] = "ada@example.com"
    (tmp_path / "notes").mkdir()
    (tmp_path / "notes" / "fourier.md").write_text("# Fourier\n\nSums of sines.\n\nSines are smooth.\n")
    history = History(repo, quiet=3600)  # commits only when the test says
    store = PageStore(tmp_path, history)
    comments = CommentStore(store)
    store.observers.append(comments)
    return SimpleNamespace(root=tmp_path, repo=repo, history=history, store=store, comments=comments)


def call(hub, tool: str, scripts: ScriptConnectors | None = None, **arguments):
    """Calls a tool as Claude Code would (its client calls itself "claude-code")."""

    async def go():
        connectors = scripts.connectors if scripts else {"echo": echo}
        server = build(hub.store, hub.comments, FileStore(hub.store), connectors, scripts)
        async with Client(server, client_info=Implementation(name="claude-code", version="1")) as client:
            return await client.call_tool(tool, arguments)

    return asyncio.run(go())


def data(result):
    assert not result.is_error, result.content
    content = result.structured_content
    return content["result"] if isinstance(content, dict) and set(content) == {"result"} else content


def error(result) -> str:
    assert result.is_error
    return result.content[0].text


def commits(repo: pygit2.Repository) -> list[tuple[str, str, str]]:
    """(author, committer, message) of each commit, newest first."""
    return [(c.author.name, c.committer.name, c.message.strip()) for c in repo.walk(repo.head.target)]


# --- reading


def test_lists_searches_and_reads_pages(hub):
    assert data(call(hub, "list_pages")) == [{"path": "notes/fourier", "title": "Fourier", "locked": False}]
    [hit] = data(call(hub, "search_pages", query="sines"))
    assert hit["path"] == "notes/fourier" and [m["line"] for m in hit["lines"]] == [3, 5]
    text = call(hub, "read_page", path="/notes/fourier.md").content[0].text  # forgiving about the path
    assert text.startswith("path: notes/fourier\ntitle: Fourier\nversion: ")
    assert text.endswith("\n\n# Fourier\n\nSums of sines.\n\nSines are smooth.\n")


def test_a_missing_page_is_explained(hub):
    assert "Nothing at 'notes/laplace'" in error(call(hub, "read_page", path="notes/laplace"))


# --- writing, attributed


def test_creating_a_page_is_the_agents_commit(hub):
    written = data(call(hub, "create_page", path="notes/laplace", content="# Laplace\n"))
    assert written["title"] == "Laplace"
    assert (hub.root / "notes" / "laplace.md").read_text() == "# Laplace\n"
    hub.history.commit()
    assert commits(hub.repo)[0] == ("Claude Code", "Ada", "Create notes/laplace")
    assert next(hub.repo.walk(hub.repo.head.target)).author.email == AGENT_EMAIL


def test_edits_replace_exact_text_on_the_page_as_it_is_now(hub):
    edits = [{"old_text": "Sums of sines.", "new_text": "Sums of sines and cosines."}, {"old_text": "smooth", "new_text": "periodic"}]
    data(call(hub, "edit_page", path="notes/fourier", edits=edits))
    assert (hub.root / "notes" / "fourier.md").read_text() == "# Fourier\n\nSums of sines and cosines.\n\nSines are periodic.\n"


def test_an_edit_that_doesnt_fit_changes_nothing(hub):
    before = (hub.root / "notes" / "fourier.md").read_text()
    missing = [{"old_text": "Sums of sines.", "new_text": "Sums."}, {"old_text": "cosines", "new_text": "x"}]
    assert "Edit 2: old_text isn't in the page" in error(call(hub, "edit_page", path="notes/fourier", edits=missing))
    twice = [{"old_text": "ines", "new_text": "x"}]
    assert "is in the page 2 times" in error(call(hub, "edit_page", path="notes/fourier", edits=twice))
    assert (hub.root / "notes" / "fourier.md").read_text() == before


def test_write_page_needs_the_version_it_read(hub):
    version = hub.store.get("notes/fourier").version
    hub.store.save("notes/fourier", "# Fourier\n\nThe person typed.\n", base=version, by=PERSON)
    refused = error(call(hub, "write_page", path="notes/fourier", content="# Mine\n", version=version))
    assert "changed since you read it" in refused and "read it again" in refused
    current = hub.store.get("notes/fourier").version
    assert data(call(hub, "write_page", path="notes/fourier", content="# Mine\n", version=current))["title"] == "Mine"


def test_the_person_and_an_agent_get_separate_commits(hub):
    page = hub.store.get("notes/fourier")
    hub.store.save("notes/fourier", page.content + "\nMine.\n", base=page.version, by=PERSON)
    data(call(hub, "edit_page", path="notes/fourier", edits=[{"old_text": "Mine.", "new_text": "Mine, tidied."}]))
    hub.history.commit()
    assert [c[:2] for c in commits(hub.repo)] == [("Claude Code", "Ada"), ("Ada", "Ada")]
    agents, persons = list(hub.repo.walk(hub.repo.head.target))[:2]
    in_commit = lambda commit: (commit.tree / "notes" / "fourier.md").data.decode()
    assert "Mine.\n" in in_commit(persons) and "tidied" not in in_commit(persons)  # as the person left it
    assert "Mine, tidied." in in_commit(agents)


def test_page_history_shows_each_version_what_it_did_and_restores_one(hub):
    data(call(hub, "create_page", path="notes/laplace", content="# Laplace\n\nFirst draft.\n"))
    hub.history.commit()
    page = hub.store.get("notes/laplace")
    hub.store.save("notes/laplace", "# Laplace\n\nThe person rewrote it.\n", base=page.version, by=PERSON)
    hub.history.commit()

    history = data(call(hub, "page_history", path="notes/laplace"))
    assert history["unrecorded"] is False
    assert [(v["author"], v["agent"], v["change"]) for v in history["versions"]] == [
        ("Ada", False, "edited"),
        ("Claude Code", True, "created"),
    ]
    newest, first = (v["version"] for v in history["versions"])

    assert data(call(hub, "read_page_version", path="notes/laplace", version=first)).endswith("# Laplace\n\nFirst draft.\n")
    diff = data(call(hub, "read_page_version", path="notes/laplace", version=newest, diff=True))
    assert "-First draft.\n" in diff and "+The person rewrote it.\n" in diff

    same = data(call(hub, "read_page_version", path="notes/laplace", version=first, diff=True, against=first))
    assert same == "The two versions have the same text."
    against = data(call(hub, "read_page_version", path="notes/laplace", version=newest, diff=True, against=first))
    assert "-First draft.\n" in against

    restored = data(call(hub, "restore_page_version", path="notes/laplace", version=first))
    assert hub.store.get("notes/laplace").content == "# Laplace\n\nFirst draft.\n" and restored["version"]
    assert data(call(hub, "page_history", path="notes/laplace"))["unrecorded"] is True
    hub.history.commit()
    assert commits(hub.repo)[0][0] == "Claude Code"  # the restore is the agent's change
    assert "has no version 'nope'" in error(call(hub, "read_page_version", path="notes/laplace", version="nope"))
    assert "`now` is the page as it is" in error(call(hub, "restore_page_version", path="notes/laplace", version="now"))


def test_moving_a_page_takes_its_links_along(hub):
    (hub.root / "index.md").write_text("# Home\n\nSee [Fourier](notes/fourier).\n")
    data(call(hub, "move_page", path="notes/fourier", to="math/fourier"))
    assert (hub.root / "math" / "fourier.md").exists()
    assert "(math/fourier)" in (hub.root / "index.md").read_text()


def test_an_agents_page_gets_its_titles_address(hub):
    written = data(call(hub, "create_page", path="notes/draft", content="# Laplace transform\n"))
    assert written["path"] == "notes/laplace-transform"
    edited = data(call(hub, "edit_page", path="notes/laplace-transform", edits=[{"old_text": "Laplace", "new_text": "Z"}]))
    assert edited["path"] == "notes/z-transform"
    assert "title: Z transform" in data(call(hub, "read_page", path="notes/z-transform"))


def test_an_agent_puts_a_page_inside_another_by_its_path(hub):
    data(call(hub, "create_page", path="notes/fourier/proof", content="# Proof\n"))
    assert (hub.root / "notes" / "fourier" / "index.md").exists()  # `notes/fourier` got pages inside
    assert "title: Fourier" in data(call(hub, "read_page", path="notes/fourier"))


# --- comments


def test_lists_the_comments_on_a_folders_page_nobody_wrote_yet(hub):
    thread = hub.comments.start("notes/index", "What goes here?", PERSON, None)  # `notes` has no index.md
    [listed] = data(call(hub, "list_comments"))
    assert (listed["id"], listed["page"]) == (thread.id, "notes/index")


def test_a_comment_by_a_folders_address_is_on_its_own_page(hub):
    made = data(call(hub, "add_comment", page="notes", body="What goes here?"))
    assert [t["id"] for t in data(call(hub, "list_comments", page="notes/index"))] == [made["id"]]
    assert [(t["id"], t["page"]) for t in data(call(hub, "list_comments"))] == [(made["id"], "notes/index")]
    data(call(hub, "reply_to_comment", page="notes", thread=made["id"], body="A list of them."))
    assert len(hub.comments.threads("notes/index")[0].comments) == 2


def test_reads_the_persons_comments_and_answers_them(hub):
    hub.comments.start_on_quote("notes/fourier", "Is this right?", PERSON, "Sines are smooth.")
    [thread] = data(call(hub, "list_comments"))
    assert thread["on_text"] == "Sines are smooth." and not thread["text_gone"]
    first = thread["comments"][0]
    assert first == {"id": first["id"], "replies_to": None, "author": "Ada", "agent": False, "at": first["at"], "body": "Is this right?"}
    assert thread["branches"] == 1

    replied = data(call(hub, "reply_to_comment", page="notes/fourier", thread=thread["id"], body="Yes: sines are smooth."))
    assert replied["comments"][1]["author"] == "Claude Code" and replied["comments"][1]["agent"]
    data(call(hub, "resolve_comment", page="notes/fourier", thread=thread["id"]))
    assert data(call(hub, "list_comments")) == []
    assert len(data(call(hub, "list_comments", page="notes/fourier", include_resolved=True))) == 1


def test_a_branched_thread_reads_a_branch_at_a_time_and_a_reply_goes_where_its_asked(hub):
    agent = Author("Agent", agent=True)
    thread = hub.comments.start("notes/fourier", "@agent hi", PERSON, None)
    hi = thread.comments[0].id
    hello = hub.comments.reply("notes/fourier", thread.id, "Hi! What would you like?", agent).comments[-1].id
    hub.comments.reply("notes/fourier", thread.id, "@agent idk", PERSON)
    hub.comments.reply("notes/fourier", thread.id, "Here's a suggestion.", agent)
    asked = hub.comments.reply("notes/fourier", thread.id, "@agent did the branch work?", PERSON, parent=hello).comments[-1].id

    [shown] = data(call(hub, "list_comments", page="notes/fourier"))
    assert shown["branches"] == 2
    said = [(c["body"], c["replies_to"]) for c in shown["comments"]]
    ids = [c["id"] for c in shown["comments"]]
    assert said == [  # a branch at a time, each comment with the one it follows
        ("@agent hi", None),
        ("Hi! What would you like?", hi),
        ("@agent idk", hello),
        ("Here's a suggestion.", ids[2]),
        ("@agent did the branch work?", hello),
    ]

    # In the branch it's asked from, not after the newest comment (the other branch's).
    replied = data(call(hub, "reply_to_comment", page="notes/fourier", thread=thread.id, body="Yes.", reply_to=asked))
    assert (replied["comments"][-1]["body"], replied["comments"][-1]["replies_to"]) == ("Yes.", asked)
    newest = data(call(hub, "reply_to_comment", page="notes/fourier", thread=thread.id, body="And?"))["comments"][-1]
    assert newest["replies_to"] == replied["comments"][-1]["id"]  # without reply_to: after the newest comment ("Yes.")
    refused = error(call(hub, "reply_to_comment", page="notes/fourier", thread=thread.id, body="?", reply_to="nope"))
    assert "has no comment 'nope'" in refused


def test_comments_on_a_quoted_passage_or_the_page(hub):
    on_text = data(call(hub, "add_comment", page="notes/fourier", body="Cite?", quote="Sums of sines."))
    assert on_text["on_text"] == "Sums of sines." and on_text["comments"][0]["agent"]
    assert data(call(hub, "add_comment", page="notes/fourier", body="Nice page."))["on_text"] is None
    assert "has no text 'Sums of cosines.'" in error(call(hub, "add_comment", page="notes/fourier", body="?", quote="Sums of cosines."))
    stored = json.loads((hub.root / ".comments" / "notes" / "fourier.json").read_text())
    assert stored["threads"][0]["comments"][0]["author"] == {"name": "Claude Code", "agent": True, "guest": False}


# --- connectors


def test_lists_and_tries_connectors(hub):
    [listed] = data(call(hub, "list_connectors"))
    assert listed["name"] == "echo" and listed["config"]["properties"]["text"]["default"] == "hello"
    assert data(call(hub, "try_connector", name="echo", config="text: hi"))["views"] == [{"kind": "note", "text": "hi", "status": None}]
    assert "text: Input should be a valid string" in error(call(hub, "try_connector", name="echo", config="text: [1]"))
    assert "No connector 'nope'" in error(call(hub, "try_connector", name="nope"))


# --- who the agent is, and who may connect


def context(headers: dict | None, client: str | None) -> SimpleNamespace:
    info = SimpleNamespace(client_info=SimpleNamespace(name=client)) if client else None
    return SimpleNamespace(headers=headers, session=SimpleNamespace(client_params=info))


def test_a_locked_page_is_read_only_for_agents_who_can_still_comment(hub):
    hub.store.lock("notes/fourier", True, by=PERSON)
    assert "locked: true" in data(call(hub, "read_page", path="notes/fourier"))
    assert data(call(hub, "list_pages")) == [{"path": "notes/fourier", "title": "Fourier", "locked": True}]
    version = hub.store.get("notes/fourier").version
    refusals = [
        call(hub, "edit_page", path="notes/fourier", edits=[{"old_text": "Sums", "new_text": "Totals"}]),
        call(hub, "edit_page", path="notes/fourier", edits=[{"old_text": "locked: true", "new_text": "locked: false"}]),
        call(hub, "write_page", path="notes/fourier", content="# Mine\n", version=version),
        call(hub, "move_page", path="notes/fourier", to="notes/elsewhere"),
    ]
    assert all("is locked: agents can read it, not change it. Propose the change with suggest_edit" in error(r) for r in refusals)
    assert hub.store.get("notes/fourier").version == version
    assert data(call(hub, "add_comment", page="notes/fourier", body="Could this mention cosines?"))["comments"]
    suggested = data(
        call(hub, "suggest_edit", page="notes/fourier", old_text="Sums of sines.", new_text="Sums of sines and cosines.", why="Cosines too")
    )
    assert (suggested["on_text"], suggested["suggested"], suggested["outcome"]) == ("Sums of sines.", "Sums of sines and cosines.", None)
    hub.comments.decide("notes/fourier", suggested["id"], True, PERSON)  # the person accepts it
    assert "Sums of sines and cosines." in hub.store.get("notes/fourier").content
    [decided] = [t for t in data(call(hub, "list_comments", page="notes/fourier", include_resolved=True)) if t["suggested"]]
    assert decided["outcome"] == "accepted"
    hub.store.lock("notes/fourier", False, by=PERSON)
    assert data(call(hub, "edit_page", path="notes/fourier", edits=[{"old_text": "Sums", "new_text": "Totals"}]))


HELLO = """
from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.views import Note, Panel


class HelloConfig(ConnectorConfig):
    who: str = "world"


@connector("hello", title="Hello")
def hello(config: HelloConfig) -> Panel:
    \"\"\"Says hello.\"\"\"
    return Panel(views=[Note(text=f"Hello, {config.who}")])
"""


def test_agents_read_how_to_write_explainers(hub):
    guide = data(call(hub, "explainer_guide"))
    assert guide.startswith("# Explainers") and "/assets/kit/pagefellow.js" in guide and "add_image" in guide


def test_agents_write_connectors_check_them_and_read_any(hub):
    scripts = ScriptConnectors(hub.root, {"echo": echo}, hub.history)
    guide = data(call(hub, "connector_guide", scripts))
    assert "write_connector" in guide and "class Chart(BaseModel)" in guide  # the views, from Pagefellow's code

    written = data(call(hub, "write_connector", scripts, name="hello", code=HELLO))
    assert (written["name"], written["title"], written["written"]) == ("hello", "Hello", True)
    listed = {c["name"]: c["written"] for c in data(call(hub, "list_connectors", scripts))}
    assert listed == {"echo": False, "hello": True}
    panel = data(call(hub, "try_connector", scripts, name="hello", config="who: Ada"))
    assert panel["views"][0]["text"] == "Hello, Ada"
    assert data(call(hub, "read_connector", scripts, name="hello")) == HELLO
    assert "def echo" in data(call(hub, "read_connector", scripts, name="echo"))
    hub.history.commit()
    assert commits(hub.repo)[0][::2] == ("Claude Code", "Add connector hello")

    assert "SyntaxError" in error(call(hub, "write_connector", scripts, name="hello", code="def broken(:"))
    [broken] = [c for c in data(call(hub, "list_connectors", scripts)) if c["name"] == "hello"]
    assert "SyntaxError" in broken["problem"]
    assert "doesn't load" in error(call(hub, "try_connector", scripts, name="hello"))
    assert "built-in connector" in error(call(hub, "write_connector", scripts, name="echo", code=HELLO))
    assert "can't be a connector's name" in error(call(hub, "write_connector", scripts, name="Bad Name", code=HELLO))


def test_the_agent_is_named_by_its_header_or_its_client():
    assert agent_of(context({AGENT_HEADER.lower(): "Research agent"}, "claude-code")) == Author("Research agent", agent=True)  # type: ignore[arg-type]
    assert agent_of(context({}, "claude-code")) == Author("Claude Code", agent=True)  # type: ignore[arg-type]
    assert agent_of(context(None, None)) == Author("An agent", agent=True)  # type: ignore[arg-type]


INITIALIZE = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "probe", "version": "1"}},
}


def test_agents_on_the_pi_reach_it_and_nobody_through_the_tunnel(tmp_path: Path):
    headers = {"accept": "application/json, text/event-stream"}
    with TestClient(create_app(tmp_path, tmp_path / "dist", connectors={})) as client:
        local = client.post("/api/mcp", json=INITIALIZE, headers={**headers, "host": "127.0.0.1:8790"})
        assert local.status_code == 200 and '"serverInfo"' in local.text
        tunnel = client.post("/api/mcp", json=INITIALIZE, headers={**headers, "host": "hub.example.com"})
        assert tunnel.status_code >= 400


def test_an_agent_doesnt_make_a_folder_again_that_moved_away(hub):
    state = State(hub.root)
    hub.store.observers.append(state)
    hub.store.forward, hub.store.forward_folder = state.forward, state.forward_folder
    hub.store.create("learning/papers/attention", "# Attention\n")
    hub.store.move_folder("learning/papers", "reading/papers")  # 2026-12-16: an agent then made `learning/papers` again
    made = call(hub, "create_page", path="learning/papers/transformers", content="# Transformers\n")
    assert made.structured_content["path"] == "reading/papers/transformers"
    assert "moved" in made.structured_content["note"]
    assert not (hub.root / "learning" / "papers").exists()
    moved = call(hub, "move_page", path="notes/fourier", to="learning/papers/fourier")
    assert "reading/papers/fourier" in moved.content[0].text
    assert hub.store.get("reading/papers/fourier").title == "Fourier"
    made = call(hub, "create_page", path="learning/new", content="# New\n")  # `learning` is still there: as asked
    assert (made.structured_content["path"], made.structured_content["note"]) == ("learning/new", None)
    hub.store.create("ideas", "# Ideas\n")
    hub.store.move("ideas", "archive/ideas")  # a page that moved by itself leaves its old address free for a folder
    made = call(hub, "create_page", path="ideas/first", content="# First\n")
    assert (made.structured_content["path"], made.structured_content["note"]) == ("ideas/first", None)
