import asyncio
import dataclasses
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from conftest import eventually
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from pagefellow.app import create_app
from pagefellow.connectors import ConnectorConfig, ConnectorError, connector
from pagefellow.connectors.live import LiveRuns, Update
from pagefellow.views import Note, Panel

runs: list[str] = []  # what the fake connectors did, in order
ended: list[str] = []


class CountConfig(ConnectorConfig):
    fail_after: int | None = None  # fails from this run on


@connector("count", title="Count", refresh=1)
def count(config: CountConfig) -> Panel:
    runs.append("count")
    n = runs.count("count")
    if config.fail_after is not None and n > config.fail_after:
        raise ConnectorError("the source is down")
    return Panel(views=[Note(text=f"run {n}")])


class TicksConfig(ConnectorConfig):
    upto: int = 1000
    every: float = 0.02


@connector("ticks", title="Ticks")
async def ticks(config: TicksConfig) -> AsyncIterator[Panel]:
    """Counts up by itself."""
    runs.append("ticks")
    try:
        for n in range(config.upto):
            yield Panel(views=[Note(text=str(n))])
            await asyncio.sleep(config.every)
    finally:
        ended.append("ticks")


fast_count = dataclasses.replace(count, refresh=0.05)  # type: ignore[arg-type]  # seconds, sped up for the tests


@pytest.fixture(autouse=True)
def fresh():
    runs.clear()
    ended.clear()


def text(update: Update) -> str:
    assert update.panel, update.problem
    view = update.panel.views[0]
    assert isinstance(view, Note)
    return view.text


async def take(updates: AsyncIterator[Update], n: int) -> list[Update]:
    return [await asyncio.wait_for(anext(updates), timeout=10) for _ in range(n)]


def test_a_live_connector_is_an_async_generator():
    assert ticks.live and not count.live


def test_viewers_of_one_block_share_one_run():
    async def scenario():
        live = LiveRuns({"count": count})
        first, second = live.follow("count", ""), live.follow("count", "")
        assert text((await take(first, 1))[0]) == "run 1"
        assert text((await take(second, 1))[0]) == "run 1"  # the latest, at once: not run again
        assert runs == ["count"]
        await live.stop()

    asyncio.run(scenario())


def test_the_same_connector_with_another_config_is_another_run():
    async def scenario():
        live = LiveRuns({"count": count})
        await take(live.follow("count", ""), 1)
        await take(live.follow("count", "fail_after: 5"), 1)
        assert runs == ["count", "count"]
        await live.stop()

    asyncio.run(scenario())


def test_a_live_connector_sends_each_new_panel():
    async def scenario():
        live = LiveRuns({"ticks": ticks})
        updates = await take(live.follow("ticks", "every: 0.05"), 3)
        assert [text(u) for u in updates] == ["0", "1", "2"]
        await live.stop()
        assert ended == ["ticks"]

    asyncio.run(scenario())


def test_others_run_again_every_refresh():
    async def scenario():
        live = LiveRuns({"count": fast_count})
        updates = await take(live.follow("count", ""), 3)
        assert [text(u) for u in updates] == ["run 1", "run 2", "run 3"]
        await live.stop()

    asyncio.run(scenario())


def test_a_failed_run_keeps_the_last_data_and_says_why():
    async def scenario():
        live = LiveRuns({"count": fast_count})
        good, failed = await take(live.follow("count", "fail_after: 1"), 2)
        assert text(good) == "run 1" and good.problem is None
        assert failed.problem and failed.problem.message == "the source is down"
        assert failed.panel == good.panel
        await live.stop()

    asyncio.run(scenario())


def test_a_config_mistake_is_reported_and_not_retried():
    async def scenario():
        live = LiveRuns({"count": fast_count})
        [update] = await take(live.follow("count", "fail_after: soon"), 1)
        assert update.panel is None and update.problem
        assert update.problem.problems == ["fail_after: Input should be a valid integer, unable to parse string as an integer"]
        await asyncio.wait_for(live._runs[("count", "fail_after: soon")]._task, 5)  # its run is over: it doesn't try again
        assert runs == []
        await live.stop()

    asyncio.run(scenario())


def test_a_run_lingers_after_its_last_viewer_then_ends():
    async def scenario():
        live = LiveRuns({"ticks": ticks}, linger=60)  # long: coming back is within it, however slow the machine
        updates = live.follow("ticks", "")
        await take(updates, 5)
        await updates.aclose()  # the page closed
        back = live.follow("ticks", "")
        async for update in back:
            if int(text(update)) > 4:
                break  # the same run, still counting: back within the linger
        assert ended == []
        live.linger = 0.05  # (the next to leave)
        await back.aclose()
        await eventually(lambda: ended == ["ticks"])  # it ended after the linger
        assert runs == ["ticks"]
        await live.stop()

    asyncio.run(scenario())


def test_rerun_starts_a_live_connector_over():
    async def scenario():
        live = LiveRuns({"ticks": ticks})
        updates = live.follow("ticks", "every: 0.05")
        await take(updates, 3)
        await live.refresh("ticks", "every: 0.05")
        later = [text(u) for u in await take(updates, 2)]
        assert "0" in later
        assert runs == ["ticks", "ticks"]
        await live.stop()

    asyncio.run(scenario())


# --- over the WebSocket


@pytest.fixture
def client(tmp_path: Path):
    with TestClient(create_app(tmp_path, tmp_path / "dist", connectors={"ticks": ticks, "count": count})) as client:
        yield client


def test_lists_whether_a_connector_is_live(client: TestClient):
    listed = {c["name"]: c["live"] for c in client.get("/api/connectors").json()}
    assert listed == {"ticks": True, "count": False}


def test_running_a_live_connector_once_gives_its_first_panel(client: TestClient):
    assert client.post("/api/connectors/ticks", json={"source": ""}).json()["views"][0]["text"] == "0"


def test_a_page_watches_blocks_and_gets_their_updates(client: TestClient):
    with client.websocket_connect("/api/live") as socket:
        socket.send_json({"type": "watch", "block": "b1", "connector": "ticks", "source": "every: 0.01"})
        seen = [socket.receive_json() for _ in range(3)]
        assert {u["block"] for u in seen} == {"b1"}
        numbers = [int(u["panel"]["views"][0]["text"]) for u in seen]
        assert numbers == sorted(numbers) and len(set(numbers)) == 3
        socket.send_json({"type": "watch", "block": "b2", "connector": "count", "source": ""})
        while (update := socket.receive_json())["block"] != "b2":
            pass
        assert update["panel"]["views"][0]["text"] == "run 1"


def test_unknown_connectors_and_requests_are_answered_or_ignored(client: TestClient):
    with client.websocket_connect("/api/live") as socket:
        socket.send_text('{"type": "dance"}')  # ignored
        socket.send_json({"type": "watch", "block": "b1", "connector": "nope", "source": ""})
        update = socket.receive_json()
        assert update["block"] == "b1" and update["problem"]["message"] == "No connector 'nope'"


def test_a_page_on_another_site_cant_open_the_live_connection(client: TestClient):
    with pytest.raises(WebSocketDisconnect) as refused, client.websocket_connect("/api/live", headers={"origin": "https://evil.example"}):
        pass
    assert refused.value.code == 1008
    with client.websocket_connect("/api/live", headers={"origin": "http://testserver"}) as socket:
        socket.send_json({"type": "watch", "block": "b1", "connector": "ticks", "source": ""})
        assert socket.receive_json()["block"] == "b1"
