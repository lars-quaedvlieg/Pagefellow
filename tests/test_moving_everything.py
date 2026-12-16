"""Moving pages around keeps everything working: one test that moves a folder with a bit of everything in it,
then sends it to the trash and back (2026-12-16: a tidy-up of the person's pages broke three blocks, left a
thread behind, and lost a scheduled task)."""

from pathlib import Path

from fastapi.testclient import TestClient
from test_places import shelf

from pagefellow.agents.config import AgentsConfig
from pagefellow.app import create_app


def threads(local: TestClient, page: str) -> list[str]:
    return [thread["comments"][0]["body"] for thread in local.get("/api/comments", params={"page": page}).json()]


def shown(local: TestClient, source: str, page: str) -> str:
    with local.websocket_connect("/api/live") as socket:
        socket.send_json({"type": "watch", "block": "b1", "connector": "shelf", "source": source, "page": page})
        update = socket.receive_json()
    return update["panel"]["views"][0]["text"] if update["panel"] else update["problem"]["message"]


def test_a_folder_moves_with_everything_in_it_and_comes_back_from_the_trash_with_it(tmp_path: Path):
    content = tmp_path / "content"
    pages = {
        "index.md": "# Home\n\n```shelf\nfolder: learning/papers\n```\n",  # a block naming the folder from elsewhere
        "learning/papers/index.md": "# Papers\n\n```shelf\n```\n",  # one showing the pages inside its own page
        "learning/papers/attention.md": "# Attention\n\nSee [the plan](../plan).\n",
        "learning/drafts/one.md": "# One\n",  # `learning` and `learning/drafts` have no page of their own
        "learning/plan.md": "# Plan\n",
    }
    for name, text in pages.items():
        (content / name).parent.mkdir(parents=True, exist_ok=True)
        (content / name).write_text(text)
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<div id=root></div>")
    app = create_app(content, dist, connectors={"shelf": shelf}, agents_config=AgentsConfig(None, logs=tmp_path / "runs"))

    with TestClient(app) as local:
        local.post("/api/comments", params={"page": "learning/index"}, json={"body": "What goes in here?"})
        local.post("/api/comments", params={"page": "learning/drafts/index"}, json={"body": "Finish these"})
        weekly = {"name": "Tidy", "prompt": "Tidy the plan.", "page": "learning/plan", "cron": "0 9 * * 1"}
        task = local.post("/api/schedules", json=weekly).json()
        local.put("/api/shares", params={"kind": "folder", "path": "learning"}, json={"people": ["ada@example.com"]})
        local.put("/api/starred/learning/plan")

        assert local.patch("/api/folders/learning", json={"to": "hobbies/learning"}).status_code == 204

        assert threads(local, "hobbies/learning/index") == ["What goes in here?"]
        assert threads(local, "hobbies/learning/drafts/index") == ["Finish these"]
        assert [(t["id"], t["page"]) for t in local.get("/api/schedules").json()] == [(task["id"], "hobbies/learning/plan")]
        assert [(s["path"], s["gone"]) for s in local.get("/api/shares").json()] == [("hobbies/learning", False)]
        assert [p["path"] for p in local.get("/api/starred").json()] == ["hobbies/learning/plan"]
        assert local.get("/api/pages/learning/papers/attention").json()["path"] == "hobbies/learning/papers/attention"  # old addresses
        assert local.get("/api/pages/index").json()["content"] == "# Home\n\n```shelf\nfolder: hobbies/learning/papers\n```\n"
        assert shown(local, "folder: hobbies/learning/papers", "index").startswith("hobbies/learning/papers|")
        assert shown(local, "", "hobbies/learning/papers/index").startswith("hobbies/learning/papers|")
        assert shown(local, "folder: learning/papers", "elsewhere").startswith("hobbies/learning/papers|")  # an old one in a block

        item = local.delete("/api/folders/hobbies/learning").json()
        assert (item["tasks"], local.get("/api/schedules").json()) == (1, [])
        assert local.post(f"/api/trash/{item['id']}/restore").json() == {"path": "hobbies/learning/index"}
        assert threads(local, "hobbies/learning/index") == ["What goes in here?"]
        assert threads(local, "hobbies/learning/drafts/index") == ["Finish these"]
        assert [t["page"] for t in local.get("/api/schedules").json()] == ["hobbies/learning/plan"]
        assert shown(local, "", "hobbies/learning/papers/index").startswith("hobbies/learning/papers|")
