import asyncio
from collections import namedtuple
from pathlib import Path

import pygit2
import pytest
from fastapi.testclient import TestClient

from pagefellow.app import create_app
from pagefellow.connectors import ConfigError, ConnectorConfig, ConnectorError, connector, discover
from pagefellow.connectors import git as git_connector
from pagefellow.connectors import machine_chart as pc
from pagefellow.connectors import machine_status as machine
from pagefellow.connectors import services as services_connector
from pagefellow.connectors.machine_status import power_notes  # itself: `fake_pi` replaces the one machine-status calls
from pagefellow.views import Note, Panel


class EchoConfig(ConnectorConfig):
    text: str = "hello"
    times: int = 1


@connector("echo", title="Echo", refresh=5)
def echo(config: EchoConfig) -> Panel:
    """Repeats its text."""
    if config.text == "fail":
        raise ConnectorError("the source is down")
    return Panel(views=[Note(text=config.text * config.times)])


# --- the framework


def test_decorator_takes_the_config_type_and_docstring():
    assert echo.config is EchoConfig
    assert echo.description == "Repeats its text."
    assert echo.refresh == 5


def test_decorator_refuses_functions_without_a_config_parameter():
    with pytest.raises(TypeError):

        @connector("bad", title="Bad")
        def bad(config: dict) -> Panel:  # not a ConnectorConfig
            return Panel(views=[])


def test_empty_config_means_defaults():
    assert echo("").views == [Note(text="hello")]
    assert echo("# just a comment\n").views == [Note(text="hello")]


@pytest.mark.parametrize(
    ("source", "problem"),
    [
        ("txt: hi", "txt"),  # a typo is an error, not ignored
        ("times: many", "times"),
        ("- a list", None),
        ("text: [unclosed", None),
    ],
)
def test_bad_config_explains_itself(source: str, problem: str | None):
    with pytest.raises(ConfigError) as caught:
        echo(source)
    if problem:
        assert any(problem in line for line in caught.value.problems)


def test_installed_connectors_are_discovered():
    assert {"machine-status", "services", "git"} <= set(discover())


def test_a_config_fields_docstring_is_its_description():
    """The editor shows it beside the key while a block is written."""
    config = discover()["machine-status"].schema
    assert config["properties"]["disk"]["description"] == "The filesystem whose usage `disk` shows."


# --- the API


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    return TestClient(create_app(tmp_path, tmp_path / "dist", connectors={"echo": echo}))


def test_lists_connectors_with_their_config_schema(client: TestClient):
    [info] = client.get("/api/connectors").json()
    assert info["name"] == "echo"
    assert info["refresh"] == 5
    assert set(info["config"]["properties"]) == {"text", "times"}


def test_runs_a_connector(client: TestClient):
    panel = client.post("/api/connectors/echo", json={"source": "text: ab\ntimes: 2"}).json()
    assert panel["views"] == [{"kind": "note", "text": "abab", "status": None}]


def test_connector_errors_have_a_message(client: TestClient):
    assert client.post("/api/connectors/nope", json={"source": ""}).status_code == 404
    config = client.post("/api/connectors/echo", json={"source": "txt: x"})
    assert config.status_code == 422
    assert config.json()["detail"]["problems"]
    failed = client.post("/api/connectors/echo", json={"source": "text: fail"})
    assert failed.status_code == 502
    assert failed.json()["detail"]["message"] == "the source is down"


# --- machine-status


@pytest.fixture
def fake_pi(monkeypatch: pytest.MonkeyPatch):
    Sensor = namedtuple("Sensor", "current")
    Memory = namedtuple("Memory", "total available")
    Disk = namedtuple("Disk", "total used")
    monkeypatch.setattr(machine.psutil, "sensors_temperatures", lambda: {"cpu_thermal": [Sensor(75.0)]})
    monkeypatch.setattr(machine.psutil, "getloadavg", lambda: (0.4, 0.5, 0.6))
    monkeypatch.setattr(machine.psutil, "cpu_count", lambda: 4)
    monkeypatch.setattr(machine.psutil, "virtual_memory", lambda: Memory(16 * machine.GB, 1 * machine.GB))
    monkeypatch.setattr(machine.psutil, "disk_usage", lambda _: Disk(100 * machine.GB, 10 * machine.GB))
    monkeypatch.setattr(machine, "power_notes", lambda: None)


def test_pi_status_levels(fake_pi):
    stats, memory, disk = machine.machine_status.run(machine.MachineStatusConfig(show=["temperature", "load", "memory", "disk"])).views
    temperature, load = stats.items
    assert (temperature.value, temperature.status) == (75.0, "warning")  # 70 °C and up
    assert load.status == "good"
    assert (memory.value, memory.max, memory.status) == (15.0, 16.0, "critical")  # 94% used
    assert disk.status == "good"


@pytest.mark.parametrize(
    ("sensors", "value", "detail", "status"),
    [
        ({"fan1_input": "2713\n", "pwm1": "125\n"}, 2713, "49% power", "good"),
        ({"fan1_input": "0\n", "pwm1": "0\n"}, 0, "off", "good"),  # cool enough without
        ({"fan1_input": "0\n", "pwm1": "255\n"}, 0, "has power but stands still", "critical"),  # a loose plug
        ({"fan1_input": "900\n"}, 900, None, "good"),  # a speed only
        ({}, "—", "no sensor", "unknown"),
    ],
)
def test_pi_status_fan(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sensors, value, detail, status):
    monkeypatch.setattr(machine, "HWMON", tmp_path)
    (tmp_path / "hwmon0").mkdir()  # another chip, without a fan
    (tmp_path / "hwmon2").mkdir()
    for name, text in sensors.items():
        (tmp_path / "hwmon2" / name).write_text(text)
    [stats] = machine.machine_status.run(machine.MachineStatusConfig(show=["fan"])).views
    [fan] = stats.items
    assert (fan.value, fan.detail, fan.status) == (value, detail, status)


def test_pi_status_on_a_machine_that_isnt_a_pi_says_what_it_can_t_read(fake_pi, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """No temperature sensors (psutil has no `sensors_temperatures` on macOS or Windows), no fan, no vcgencmd."""
    monkeypatch.delattr(machine.psutil, "sensors_temperatures")
    monkeypatch.setattr(machine, "HWMON", tmp_path / "no-such-folder")
    monkeypatch.setattr(machine.shutil, "which", lambda _: None)
    [stats, *_] = machine.machine_status.run(machine.MachineStatusConfig()).views
    temperature, fan, *_ = stats.items
    assert (temperature.value, temperature.detail, temperature.status) == ("—", "no sensor", "unknown")
    assert (fan.value, fan.detail, fan.status) == ("—", "no sensor", "unknown")
    assert power_notes() is None  # nothing said about power: there's nothing to say it from


def test_pi_status_says_when_the_disk_it_is_told_to_show_isnt_there(fake_pi, monkeypatch: pytest.MonkeyPatch):
    def no_disk(path: str):
        raise FileNotFoundError(path)

    monkeypatch.setattr(machine.psutil, "disk_usage", no_disk)
    with pytest.raises(ConfigError, match="no /mnt/nothing on this machine"):
        machine.machine_status.run(machine.MachineStatusConfig(show=["disk"], disk="/mnt/nothing"))


def test_pi_chart_draws_temperature_as_gaps_where_there_is_no_sensor(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delattr(machine.psutil, "sensors_temperatures")

    async def first() -> Panel:
        updates = pc.machine_chart.run(pc.MachineChartConfig(show=["temperature"], every=0.5))
        try:
            return await anext(updates)
        finally:
            await updates.aclose()

    [chart] = asyncio.run(first()).views
    assert chart.series[0].values == [None]


def test_pi_status_reads_throttle_flags(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(machine.shutil, "which", lambda _: "/usr/bin/vcgencmd")
    Result = namedtuple("Result", "stdout")
    monkeypatch.setattr(machine.subprocess, "run", lambda *a, **k: Result("throttled=0x50005\n"))
    notes = machine.power_notes()
    assert [n.status for n in notes] == ["critical", "critical", "warning", "warning"]  # bits 0, 2, 16, 18


# --- services


def test_services_table(monkeypatch: pytest.MonkeyPatch):
    shown = {
        "pagefellow.service": {
            "LoadState": "loaded",
            "ActiveState": "active",
            "ActiveEnterTimestamp": "@1790000000",
            "Description": "Pagefellow",
        },
        "gone.service": {"LoadState": "not-found", "ActiveState": "inactive", "ActiveEnterTimestamp": ""},
        "ssh.service": {"LoadState": "loaded", "ActiveState": "failed", "ActiveEnterTimestamp": "@1790000000"},
    }
    monkeypatch.setattr(services_connector, "systemctl_show", lambda unit, user: shown[unit])
    [table] = services_connector.services("user: [pagefellow, gone]\nsystem: [ssh]").views
    states = {row["service"]: (row["state"].text, row["state"].status, row["since"] is not None) for row in table.rows}
    assert states == {"pagefellow": ("active", "good", True), "gone": ("not found", "unknown", False), "ssh": ("failed", "critical", False)}


def test_services_refuses_odd_unit_names():
    with pytest.raises(ConfigError):
        services_connector.services("user: ['pagefellow; rm -rf /']")


# --- git


@pytest.fixture
def projects(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("PAGEFELLOW_PROJECTS", str(tmp_path))
    repo = pygit2.init_repository(str(tmp_path / "demo"), initial_head="main")
    repo.remotes.create("origin", "git@github.com:someone/demo.git")
    author = pygit2.Signature("Ada", "ada@example.com")
    parents: list = []
    for n in range(3):
        (tmp_path / "demo" / "file.txt").write_text(f"version {n}")
        repo.index.add("file.txt")
        repo.index.write()
        commit = repo.create_commit("HEAD", author, author, f"Change {n}\n\nDetails", repo.index.write_tree(), parents)
        parents = [commit]
    return tmp_path


def test_git_shows_branch_state_and_commits(projects: Path):
    facts, commits = git_connector.git("repo: demo\ncommits: 2").views
    assert dict(facts.items)["Branch"] == "main"
    assert dict(facts.items)["Working tree"].text == "clean"
    assert [row["message"] for row in commits.rows] == ["Change 2", "Change 1"]
    assert commits.rows[0]["commit"].href.startswith("https://github.com/someone/demo/commit/")


def test_git_sees_uncommitted_changes(projects: Path):
    (projects / "demo" / "new.txt").write_text("new")
    facts, _ = git_connector.git("repo: demo").views
    assert dict(facts.items)["Working tree"].text == "1 changed file"


def test_git_stays_inside_the_projects_folder(projects: Path):
    with pytest.raises(ConfigError):
        git_connector.git("repo: ../../etc")
    with pytest.raises(ConnectorError):
        git_connector.git("repo: missing")
