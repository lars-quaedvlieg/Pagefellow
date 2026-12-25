"""What every test can ask for: a folder of pages, a hub on it with a sign-in; and what keeps tests off the real things."""

import asyncio
import json
import time
from collections import Counter
from collections.abc import Awaitable, Callable
from concurrent.futures import Future, ThreadPoolExecutor, wait
from pathlib import Path

import jwt.algorithms
import pygit2
import pytest
from fastapi.testclient import TestClient
from people import KEY, signed_in

from pagefellow.agents import worker
from pagefellow.agents.claude import servers as claude_servers
from pagefellow.app import create_app
from pagefellow.brand import SHORT_NAME
from pagefellow.pages import PageStore


@pytest.fixture(autouse=True)
def no_cloudflare(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests never reach the real guest group at Cloudflare (`pagefellow.sharing.guest_list`), whatever the environment has."""
    monkeypatch.delenv("PAGEFELLOW_CLOUDFLARE_TOKEN", raising=False)


@pytest.fixture(autouse=True)
def no_agents(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests never start real agents (`pagefellow.agents`): only with a fake launcher they pass in."""
    monkeypatch.delenv("PAGEFELLOW_AGENTS", raising=False)


@pytest.fixture(autouse=True)
def own_state(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each test's hub keeps its state beside its pages, never in a folder the environment names (`pagefellow.state`)."""
    monkeypatch.delenv("PAGEFELLOW_STATE", raising=False)


@pytest.fixture(autouse=True)
def no_recordings(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests never load the speech models (`pagefellow.recordings`): only a stand-in they pass in."""
    monkeypatch.delenv("PAGEFELLOW_SPEECH", raising=False)


@pytest.fixture(autouse=True)
def no_mcp_status(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests never start the real Claude Code to ask which MCP servers the person has (`pagefellow.agents.claude.servers`):
    it knows of none, unless a test says otherwise."""
    monkeypatch.setattr(claude_servers, "ask", lambda home=None: [])


STATUS = [  # what Claude Code says of the person's MCP servers (`mcp_status`): Pagefellow's own among them, and settings
    {
        "name": "garmin",
        "scope": "user",
        "status": "connected",
        "config": {"env": {"GARMIN_TOKEN": "secret-token"}},
        "tools": [{"name": "get_sleep", "annotations": {"readOnly": True}}, {"name": "set_name", "annotations": {"destructive": True}}],
    },
    {
        "name": "claude.ai Gmail",
        "scope": "claudeai",
        "status": "needs-auth",
        "tools": [{"name": "search threads", "annotations": {"readOnly": True}}, {"name": "send_message"}],  # it doesn't say: not known to
    },
    {"name": SHORT_NAME, "scope": "user", "status": "connected"},
]


@pytest.fixture
def mcp_status(monkeypatch: pytest.MonkeyPatch) -> None:
    """Claude Code knows of two of the person's servers, besides Pagefellow's: one of theirs, one of claude.ai's."""
    monkeypatch.setattr(claude_servers, "ask", lambda home=None: STATUS)


@pytest.fixture(autouse=True)
def quick(monkeypatch: pytest.MonkeyPatch) -> None:
    """Pagefellow follows its agents' runs closely, so tests don't wait for it."""
    monkeypatch.setattr(worker, "FOLLOW_SECONDS", 0.01)
    monkeypatch.setattr(worker, "POLL_SECONDS", 0.05)
    monkeypatch.setattr(worker, "LINGER_SECONDS", 0.02)


def wait_for(check: Callable[[], object], seconds: float = 15.0):
    """Waits for `check` to give something (returned): as soon as it does, so the time only matters if it never does.
    The timeout is generous, for a machine under load: a test never waits for a fixed time, but for what it expects."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if result := check():
            return result
        time.sleep(0.02)
    raise AssertionError("waited in vain")


async def eventually(check: Callable[[], object], seconds: float = 15.0):
    """`wait_for`, for a test that runs in an event loop (it doesn't block the loop)."""
    async with asyncio.timeout(seconds):
        while not (result := check()):
            await asyncio.sleep(0.02)
    return result


async def retrying(change: Callable[[], object], waiting: Awaitable, every: float = 0.2, seconds: float = 15.0):
    """Makes `change` (again) until `waiting` is done, and gives what it gave. For a file watcher, which doesn't say when
    it's watching: a change made before it is missed, so a change that can be made again is made until it's heard."""
    task = asyncio.ensure_future(waiting)
    try:
        async with asyncio.timeout(seconds):
            while True:
                change()
                done, _ = await asyncio.wait({task}, timeout=every)
                if done:
                    return task.result()
    finally:
        task.cancel()


class Looks:
    """Counts the rounds the agents' worker has made, so a test can prove "nothing happened" by the worker having looked
    again and again after it (`looked`), never by waiting a time and hoping the worker was quick enough."""

    def __init__(self) -> None:
        self.rounds: Counter[str] = Counter()

    def looked(self, runs, rounds: int = 3, follows: bool = False) -> None:
        """Waits until the worker has begun to look for asks `rounds` more times, so `rounds - 1` whole looks began
        after this (the first may have begun before), and until nothing is followed any more if `follows` (every
        run it carried out is over)."""
        start = self.rounds["poll"]
        wait_for(lambda: self.rounds["poll"] >= start + rounds)
        if follows:
            wait_for(lambda: not runs.worker._carrying_out)

    def follow_looked(self, rounds: int = 3) -> None:
        """Waits until the worker has read some run's log `rounds` more times."""
        start = self.rounds["follow"]
        wait_for(lambda: self.rounds["follow"] >= start + rounds)


@pytest.fixture
def looks(monkeypatch: pytest.MonkeyPatch) -> Looks:
    counting = Looks()
    come_due, catch_up = worker.Worker._come_due, worker.Worker._catch_up

    def counted_come_due(self):
        counting.rounds["poll"] += 1
        return come_due(self)

    async def counted_catch_up(self, *args):
        counting.rounds["follow"] += 1
        return await catch_up(self, *args)

    monkeypatch.setattr(worker.Worker, "_come_due", counted_come_due)
    monkeypatch.setattr(worker.Worker, "_catch_up", counted_catch_up)
    return counting


@pytest.fixture
def certs(tmp_path: Path) -> str:
    """The team's signing keys, as Access publishes them (here: a file)."""
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(KEY.public_key()))
    file = tmp_path / "certs.json"
    file.write_text(json.dumps({"keys": [{**jwk, "kid": "k1", "alg": "RS256", "use": "sig"}]}))
    return str(file)


@pytest.fixture
def content(tmp_path: Path) -> Path:
    root = tmp_path / "content"
    (root / "notes" / "deep").mkdir(parents=True)
    (root / "private").mkdir()
    (root / "index.md").write_text("# Home\n")
    (root / "notes" / "index.md").write_text("# Notes\n")
    (root / "notes" / "fourier.md").write_text(
        "# Fourier\n\n![A plot](/.files/plot-0a1b2c3d.png)\n\n![A figure](/.files/waves-0a1b2c3d.plotly.json)\n\n"
        "```machine-status\nshow: [load]\n```\n\nSee [the secret](../private/secret).\n"
    )
    (root / "notes" / "deep" / "laplace.md").write_text("# Laplace\n")
    (root / "private" / "secret.md").write_text(
        "# Secret\n\n![Hidden](/.files/hidden-11223344.png)\n\n![Hidden too](/.files/hidden-11223344.plotly.json)\n"
    )
    (root / "loose.md").write_text("# Loose\n")
    (root / ".files").mkdir()
    for name in ("plot-0a1b2c3d.png", "hidden-11223344.png"):
        (root / ".files" / name).write_bytes(b"\x89PNG\r\n\x1a\n" + bytes(16))
    for name in ("waves-0a1b2c3d.plotly.json", "hidden-11223344.plotly.json"):
        (root / ".files" / name).write_text('{"data": []}')
    pygit2.init_repository(str(root), initial_head="main")
    return root


@pytest.fixture
def hub(content: Path, certs: str, tmp_path: Path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<div id=root></div>")
    app = create_app(content, dist, signin=signed_in(certs))
    with TestClient(app) as local:  # runs startup (the index, the watcher)
        yield app, local


def meanwhile(store: PageStore, act: Callable[[], object], monkeypatch: pytest.MonkeyPatch) -> list[Future]:
    """What `act` gives in another thread, begun halfway through each move from now on: when the file has gone from
    its old address, and `forward` doesn't know yet. It has a moment to go wrong before the move goes on."""
    pool, begun = ThreadPoolExecutor(1), []
    update_links = store._update_links

    def halfway(pages: list[str], moved: Callable[[str], str]) -> list[Path]:
        begun.append(pool.submit(act))
        wait(begun, timeout=0.1)
        return update_links(pages, moved)

    monkeypatch.setattr(store, "_update_links", halfway)
    return begun
