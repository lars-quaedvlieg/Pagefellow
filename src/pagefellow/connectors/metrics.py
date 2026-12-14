"""Metrics: a file of numbers that grows — a training run's log, a job's progress — charted as it grows.

The file has one JSON object per line (`.jsonl`, `.ndjson`) or is CSV with a header row
(`.csv`); a script appends to it, e.g.

    {"step": 120, "loss": 0.31, "accuracy": 0.82}

and the chart takes each new line as it's written. Lines still being written wait until
they're complete; a file that's started over (shorter than before) is read again from the top.
"""

import csv
import json
from collections import deque
from collections.abc import AsyncIterator
from datetime import datetime
from pathlib import Path
from typing import Literal

from pydantic import Field
from watchfiles import awatch

from pagefellow.connectors import ConfigError, ConnectorConfig, ConnectorError, connector, project_path
from pagefellow.views import Chart, Note, Number, Panel, Series, View

FORMATS = {".jsonl": "json", ".ndjson": "json", ".csv": "csv"}
X_FIELDS = ("step", "epoch", "time", "timestamp")  # the x axis, when not chosen: the first of these a line has


class MetricsConfig(ConnectorConfig):
    file: str
    """In the projects folder (`projects_root`), e.g. my-model/runs/7/metrics.jsonl."""
    x: str | None = None
    """The field along the x axis; by default step, epoch, time or timestamp, else the line number."""
    y: list[str] | None = None
    """The fields to chart; by default every other one with numbers."""
    type: Literal["line", "area", "bar"] = "line"
    last: int = Field(1000, ge=2, le=10_000)
    """How many points the chart keeps."""
    title: str | None = None
    """By default the file's name."""
    unit: str | None = None


Row = dict[str, Number | str]


class MetricsFile:
    """Reads a metrics file as it grows: only what's new each time, keeping the last rows."""

    def __init__(self, path: Path, keep: int):
        self.path = path
        self.format = FORMATS[path.suffix]
        self.rows: deque[tuple[int, Row]] = deque(maxlen=keep)  # (line number, fields)
        self.skipped = 0  # lines that couldn't be read
        self._reset()

    def _reset(self) -> None:
        self.rows.clear()
        self.skipped = 0
        self._offset = 0
        self._line = 0
        self._partial = b""
        self._header: list[str] | None = None

    def read(self) -> bool:
        """Takes in the lines written since the last read; whether there were any (or the file started over)."""
        try:
            size = self.path.stat().st_size
        except FileNotFoundError:
            return False
        started_over = size < self._offset
        if started_over:
            self._reset()
        if size == self._offset:
            return started_over
        with self.path.open("rb") as file:
            file.seek(self._offset)
            chunk = self._partial + file.read()
            self._offset = file.tell()
        *lines, self._partial = chunk.split(b"\n")  # the last piece isn't a whole line yet
        for line in lines:
            self._take(line.decode("utf-8", errors="replace").strip())
        return bool(lines) or started_over

    def _take(self, line: str) -> None:
        if not line:
            return
        self._line += 1
        row = self._parse(line)
        if row is None:
            self.skipped += 1
        elif row:
            self.rows.append((self._line, row))

    def _parse(self, line: str) -> Row | None:
        """The line's fields ({} for a CSV header), or None if it can't be read."""
        if self.format == "json":
            try:
                value = json.loads(line)
            except json.JSONDecodeError:
                return None
            return {k: v for k, v in value.items() if is_value(v)} if isinstance(value, dict) else None
        cells = next(csv.reader([line]))
        if self._header is None:
            self._header = cells
            return {}
        if len(cells) != len(self._header):
            return None
        return {name: number(cell) for name, cell in zip(self._header, cells, strict=True)}


def is_value(value: object) -> bool:
    return isinstance(value, (int, float, str)) and not isinstance(value, bool)


def number(cell: str) -> Number | str:
    try:
        return float(cell) if any(c in cell for c in ".eE") or cell.lower() in ("nan", "inf", "-inf") else int(cell)
    except ValueError:
        return cell


def as_time(value: Number | str) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def x_of(line: int, row: Row, field: str | None) -> datetime | Number | None:
    """Where a row sits on the x axis: its field's number or time, or its line number without one."""
    x = line if field is None else row.get(field)
    return as_time(x) if isinstance(x, str) else x


def numeric_fields(rows: list[Row], leave_out: str | None) -> list[str]:
    """Every field with a number in some row, in the order they first appear."""
    found = (f for row in rows for f, v in row.items() if f != leave_out and isinstance(v, int | float))
    return list(dict.fromkeys(found))


def chart(rows: list[tuple[int, Row]], config: MetricsConfig) -> Chart | None:
    """The rows as a chart, or None when there's nothing to draw yet."""
    x_field = config.x or next((f for f in X_FIELDS if any(f in row for _, row in rows)), None)
    points = [(x, row) for line, row in rows if (x := x_of(line, row, x_field)) is not None]
    if not points:
        return None
    # The x axis is all times or all numbers: whichever the first point has.
    times = isinstance(points[0][0], datetime)
    points = [(x, row) for x, row in points if isinstance(x, datetime) == times]
    y_fields = config.y or numeric_fields([row for _, row in points], x_field)
    series = [Series(name=f, values=[v if isinstance(v := row.get(f), int | float) else None for _, row in points]) for f in y_fields]
    xs = [x for x, _ in points]
    return Chart(type=config.type, x=xs, x_label=x_field or "line", series=series, unit=config.unit)  # type: ignore[arg-type]


def panel(source: MetricsFile, config: MetricsConfig) -> Panel:
    views: list[View] = []
    if not source.path.exists():
        views.append(Note(text=f"Waiting for {source.path.name}: it doesn't exist yet", status="unknown"))
    elif (drawn := chart(list(source.rows), config)) is not None:
        views.append(drawn)
    else:
        views.append(Note(text="Nothing to chart yet"))
    if source.skipped:
        views.append(Note(text=f"{source.skipped} lines couldn't be read and were left out", status="warning"))
    return Panel(title=config.title or source.path.name, views=views)


@connector("metrics", title="Metrics")
async def metrics(config: MetricsConfig) -> AsyncIterator[Panel]:
    """Charts a file of numbers as it grows (one JSON object per line, or CSV)."""
    path = project_path(config.file, "file")
    if path.suffix not in FORMATS:
        raise ConfigError("`file` should end in .jsonl, .ndjson or .csv")
    if not path.parent.is_dir():
        raise ConnectorError(f"No folder {path.parent}")
    source = MetricsFile(path, keep=config.last)
    source.read()
    yield panel(source, config)
    # Only this file, in only its folder; at most two updates a second while it's being written.
    async for _ in awatch(path.parent, watch_filter=lambda _, changed: Path(changed) == path, recursive=False, debounce=500):
        if source.read() or not path.exists():
            yield panel(source, config)
