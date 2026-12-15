import asyncio
from collections import namedtuple
from pathlib import Path

import pytest
from conftest import retrying

from pagefellow.connectors import ConfigError, ConnectorError
from pagefellow.connectors import machine_chart as pc
from pagefellow.connectors import metrics as m
from pagefellow.connectors.live import LiveRuns
from pagefellow.views import Chart, Note, Panel

# --- metrics: the file as it grows


def grow(path: Path, text: str) -> None:
    with path.open("a") as file:
        file.write(text)


def test_reads_json_lines_as_they_are_written(tmp_path: Path):
    path = tmp_path / "run.jsonl"
    path.write_text('{"step": 1, "loss": 0.9}\n{"step": 2, "lo')  # the second line is still being written
    source = m.MetricsFile(path, keep=100)
    assert source.read()
    assert list(source.rows) == [(1, {"step": 1, "loss": 0.9})]
    assert not source.read()  # nothing new
    grow(path, 'ss": 0.7}\n')
    assert source.read()
    assert list(source.rows) == [(1, {"step": 1, "loss": 0.9}), (2, {"step": 2, "loss": 0.7})]


def test_reads_csv_with_a_header(tmp_path: Path):
    path = tmp_path / "run.csv"
    path.write_text("step,loss,phase\n1,0.9,warmup\n2,7e-1,train\n")
    source = m.MetricsFile(path, keep=100)
    source.read()
    assert [row for _, row in source.rows] == [{"step": 1, "loss": 0.9, "phase": "warmup"}, {"step": 2, "loss": 0.7, "phase": "train"}]


def test_keeps_the_last_rows_and_counts_unreadable_lines(tmp_path: Path):
    path = tmp_path / "run.jsonl"
    path.write_text("".join(f'{{"step": {n}}}\n' for n in range(10)) + "not json\n[1, 2]\n")
    source = m.MetricsFile(path, keep=3)
    source.read()
    assert [row["step"] for _, row in source.rows] == [7, 8, 9]
    assert source.skipped == 2


def test_a_file_that_starts_over_is_read_from_the_top(tmp_path: Path):
    path = tmp_path / "run.jsonl"
    path.write_text('{"step": 1}\n{"step": 2}\n')
    source = m.MetricsFile(path, keep=100)
    source.read()
    path.write_text('{"step": 1}\n')  # a new run
    assert source.read()
    assert [row["step"] for _, row in source.rows] == [1]


def rows(*fields: dict) -> list[tuple[int, m.Row]]:
    return [(n + 1, row) for n, row in enumerate(fields)]


def test_charts_numbers_against_step_by_default():
    config = m.MetricsConfig(file="x.jsonl")
    chart = m.chart(rows({"step": 10, "loss": 0.9, "tag": "a"}, {"step": 20, "loss": 0.7, "acc": 0.5}), config)
    assert chart and chart.x == [10, 20] and chart.x_label == "step"
    assert [(s.name, s.values) for s in chart.series] == [("loss", [0.9, 0.7]), ("acc", [None, 0.5])]


def test_charts_against_time_or_the_line_number_or_what_the_config_says():
    timed = m.chart(rows({"time": "2026-10-03T10:00:00+00:00", "v": 1}), m.MetricsConfig(file="x.jsonl"))
    assert timed and timed.x[0].isoformat() == "2026-10-03T10:00:00+00:00"
    plain = m.chart(rows({"v": 1}, {"v": 2}), m.MetricsConfig(file="x.jsonl"))
    assert plain and plain.x == [1, 2] and plain.x_label == "line"
    chosen = m.chart(rows({"a": 1, "b": 5, "c": 9}), m.MetricsConfig(file="x.jsonl", x="b", y=["c"]))
    assert chosen and chosen.x == [5] and [s.name for s in chosen.series] == ["c"]


@pytest.fixture
def projects(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("PAGEFELLOW_PROJECTS", str(tmp_path))
    (tmp_path / "runs").mkdir()
    return tmp_path


def first_chart(panel: Panel) -> Chart:
    chart = panel.views[0]
    assert isinstance(chart, Chart), panel
    return chart


def test_follows_the_file_live(projects: Path):
    path = projects / "runs" / "metrics.jsonl"

    async def scenario():
        live = LiveRuns({"metrics": m.metrics})
        updates = live.follow("metrics", "file: runs/metrics.jsonl")
        waiting = (await asyncio.wait_for(anext(updates), 5)).panel
        assert waiting and isinstance(waiting.views[0], Note) and "Waiting for metrics.jsonl" in waiting.views[0].text
        # Written again until it's heard: the watcher doesn't say when it's up.
        first = (await retrying(lambda: path.write_text('{"step": 1, "loss": 0.9}\n'), anext(updates))).panel
        assert first and first_chart(first).series[0].values == [0.9]
        grow(path, '{"step": 2, "loss": 0.7}\n')
        second = (await asyncio.wait_for(anext(updates), 5)).panel
        assert second and first_chart(second).series[0].values == [0.9, 0.7]
        await live.stop()

    asyncio.run(scenario())


def test_metrics_files_must_be_under_projects_and_of_a_known_kind(projects: Path):
    with pytest.raises(ConfigError):
        asyncio.run(m.metrics.first("file: ../outside.jsonl"))
    with pytest.raises(ConfigError):
        asyncio.run(m.metrics.first("file: runs/data.parquet"))
    with pytest.raises(ConnectorError):
        asyncio.run(m.metrics.first("file: nowhere/metrics.jsonl"))


# --- machine-chart


def test_cpu_use_from_two_readings():
    Times = namedtuple("Times", "user system idle iowait")
    assert pc.busy(Times(10, 10, 80, 0), Times(40, 20, 120, 20)) == 40.0  # 40 of 100 ticks working
    assert pc.busy(Times(1, 1, 1, 1), Times(1, 1, 1, 1)) == 0.0


def test_pi_chart_samples_into_charts(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(pc, "temperature", lambda: 51.234)

    async def scenario():
        live = LiveRuns({"machine-chart": pc.machine_chart})
        updates = live.follow("machine-chart", "every: 0.5")
        first = (await asyncio.wait_for(anext(updates), 5)).panel
        second = (await asyncio.wait_for(anext(updates), 5)).panel
        await live.stop()
        return first, second

    first, second = asyncio.run(scenario())
    assert first and second
    use, temperature = second.views
    assert isinstance(use, Chart) and isinstance(temperature, Chart)
    assert [s.name for s in use.series] == ["CPU", "Memory"] and (use.y_min, use.y_max, use.unit) == (0, 100, "%")
    assert len(use.x) == 2 and temperature.series[0].values == [51.2, 51.2]
    assert all(0 <= v <= 100 for s in use.series for v in s.values if v is not None)


def test_pi_chart_shows_only_what_is_asked():
    async def scenario():
        live = LiveRuns({"machine-chart": pc.machine_chart})
        update = await asyncio.wait_for(anext(live.follow("machine-chart", "show: [temperature]")), 5)
        await live.stop()
        return update.panel

    panel = asyncio.run(scenario())
    assert panel and [v.title for v in panel.views if isinstance(v, Chart)] == ["Temperature"]
