"""What every test can ask for: a folder of pages, a hub on it with a sign-in; and what keeps tests off the real things."""

import json
from pathlib import Path

import jwt.algorithms
import pygit2
import pytest
from fastapi.testclient import TestClient
from people import KEY, signed_in

from pagefellow.agents import worker
from pagefellow.app import create_app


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
def quick(monkeypatch: pytest.MonkeyPatch) -> None:
    """Pagefellow follows its agents' runs closely, so tests don't wait for it."""
    monkeypatch.setattr(worker, "FOLLOW_SECONDS", 0.01)
    monkeypatch.setattr(worker, "POLL_SECONDS", 0.05)
    monkeypatch.setattr(worker, "LINGER_SECONDS", 0.02)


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
