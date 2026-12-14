"""Machine, live: CPU, memory and temperature over the last minutes, charted as they change."""

import asyncio
from collections import deque
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Literal

import psutil
from pydantic import Field

from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.connectors.machine_status import temperature
from pagefellow.views import Chart, Panel, Series

Part = Literal["cpu", "memory", "temperature"]


class MachineChartConfig(ConnectorConfig):
    show: list[Part] = ["cpu", "memory", "temperature"]
    """The charts, in this order."""
    every: float = Field(2, ge=0.5, le=60)
    """Seconds between samples."""
    minutes: float = Field(10, gt=0, le=180)
    """How far back the charts go."""


def busy(before, after) -> float:
    """The share of CPU time spent working between two readings, in %. Each run keeps its own
    readings (psutil.cpu_percent keeps one for the whole process, which runs would share)."""
    idle = (after.idle + getattr(after, "iowait", 0)) - (before.idle + getattr(before, "iowait", 0))
    total = sum(after) - sum(before)
    return 0.0 if total <= 0 else round(100 * (1 - idle / total), 1)


def memory_used() -> float:
    memory = psutil.virtual_memory()
    return round(100 * (memory.total - memory.available) / memory.total, 1)


@connector("machine-chart", title="Machine, live")
async def machine_chart(config: MachineChartConfig) -> AsyncIterator[Panel]:
    """CPU, memory and temperature over the last minutes, as they change."""
    keep = max(2, round(config.minutes * 60 / config.every))
    times: deque[datetime] = deque(maxlen=keep)
    samples: dict[Part, deque[float | None]] = {part: deque(maxlen=keep) for part in config.show}
    readings = psutil.cpu_times()
    pause = min(config.every, 0.5)  # the first sample soon: CPU use needs two readings
    while True:
        await asyncio.sleep(pause)
        pause = config.every
        now = psutil.cpu_times()
        times.append(datetime.now(UTC))
        for part, values in samples.items():
            if part == "cpu":
                values.append(busy(readings, now))
            elif part == "memory":
                values.append(memory_used())
            else:
                celsius = temperature()
                values.append(None if celsius is None else round(celsius, 1))
        readings = now
        yield Panel(views=charts(list(times), samples))


NAMES: dict[Part, str] = {"cpu": "CPU", "memory": "Memory", "temperature": "Temperature"}


def charts(times: list[datetime], samples: dict[Part, deque[float | None]]) -> list[Chart]:
    """Shares (CPU, memory) on one chart from 0 to 100 %; temperature on its own, in °C."""
    shares = [Series(name=NAMES[part], values=list(samples[part])) for part in samples if part != "temperature"]
    out = [Chart(title="CPU and memory", x=times, series=shares, unit="%", y_min=0, y_max=100)] if shares else []
    if "temperature" in samples:
        out.append(Chart(title="Temperature", x=times, series=[Series(name="CPU", values=list(samples["temperature"]))], unit="°C"))
    return out
