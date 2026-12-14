"""Machine status: temperature, fan, load, memory, disk, uptime — and power warnings on a Raspberry Pi."""

import shutil
import subprocess
import time
from pathlib import Path
from typing import Literal

import psutil

from pagefellow.connectors import ConfigError, ConnectorConfig, connector
from pagefellow.views import Meter, Note, Panel, Stat, Stats, Status, View

Part = Literal["temperature", "fan", "load", "uptime", "memory", "disk", "power"]

GB = 1024**3
HWMON = Path("/sys/class/hwmon")  # where Linux keeps its sensors, a folder per chip


class MachineStatusConfig(ConnectorConfig):
    show: list[Part] = ["temperature", "fan", "load", "uptime", "memory", "disk", "power"]
    """What to show, in this order."""
    disk: str = "/"
    """The filesystem whose usage `disk` shows."""


def level(value: float, warning: float, critical: float) -> Status:
    return "critical" if value >= critical else "warning" if value >= warning else "good"


def temperature() -> float | None:
    """The CPU's temperature in °C; None where there's no sensor this knows (psutil reads them on Linux and
    FreeBSD only: elsewhere it has no `sensors_temperatures`)."""
    read = getattr(psutil, "sensors_temperatures", None)
    sensors = read() if read else {}
    for name in ("cpu_thermal", "coretemp", "k10temp"):  # Pi, Intel, AMD
        if sensors.get(name):
            return sensors[name][0].current
    return None


def sensor(path: Path) -> int | None:
    try:
        return int(path.read_text())
    except (OSError, ValueError):
        return None


def fan() -> Stat:
    """The first fan's speed, and the power it's given. Standing still is fine while it's given none
    (a cool Pi turns its fan off); with power it means the fan is stuck or unplugged."""
    for found in sorted(HWMON.glob("hwmon*/fan1_input")):
        if (rpm := sensor(found)) is None:
            continue
        power = sensor(found.with_name("pwm1"))  # 0 to 255; psutil has only the speed
        if rpm == 0 and power:
            return Stat(label="Fan", value=0, unit="rpm", detail="has power but stands still", status="critical")
        detail = None if power is None else f"{power / 255:.0%} power" if power else "off"
        return Stat(label="Fan", value=rpm, unit="rpm", detail=detail, status="good")
    return Stat(label="Fan", value="—", detail="no sensor", status="unknown")


def duration(seconds: float) -> str:
    days, rest = divmod(int(seconds), 86400)
    hours, rest = divmod(rest, 3600)
    if days:
        return f"{days} d {hours} h"
    return f"{hours} h {rest // 60} min" if hours else f"{rest // 60} min"


# `vcgencmd get_throttled` bits: now (0-3) and since boot (16-19).
THROTTLE_FLAGS = {
    0: "Under-voltage now: the power supply can't keep up",
    1: "CPU speed capped now",
    2: "Throttled now",
    3: "At the soft temperature limit now",
    16: "Under-voltage happened since boot",
    17: "CPU speed was capped since boot",
    18: "Was throttled since boot",
    19: "Hit the soft temperature limit since boot",
}


def power_notes() -> list[Note] | None:
    """Raspberry Pi firmware's power and throttling flags; None when this isn't a Pi."""
    if not shutil.which("vcgencmd"):
        return None
    try:
        out = subprocess.run(["vcgencmd", "get_throttled"], capture_output=True, text=True, timeout=5, check=True).stdout
        flags = int(out.strip().split("=")[1], 16)
    except (OSError, subprocess.SubprocessError, IndexError, ValueError):
        return [Note(text="Couldn't read the power status (vcgencmd)", status="unknown")]
    notes = [Note(text=text, status="critical" if bit < 16 else "warning") for bit, text in THROTTLE_FLAGS.items() if flags & (1 << bit)]
    return notes or [Note(text="Power and temperature fine since boot: no under-voltage or throttling", status="good")]


@connector("machine-status", title="Machine status", refresh=10)
def machine_status(config: MachineStatusConfig) -> Panel:
    """How this machine is doing right now."""
    tiles: list[Stat] = []
    meters: list[View] = []
    notes: list[View] = []
    for part in config.show:
        if part == "temperature":
            celsius = temperature()
            tiles.append(
                Stat(label="Temperature", value=round(celsius, 1), unit="°C", status=level(celsius, 70, 80))
                if celsius is not None
                else Stat(label="Temperature", value="—", detail="no sensor", status="unknown")
            )
        elif part == "fan":
            tiles.append(fan())
        elif part == "load":
            one, five, _ = psutil.getloadavg()
            cores = psutil.cpu_count() or 1
            tiles.append(
                Stat(label="Load", value=round(one, 2), detail=f"{cores} cores · 5 min avg {five:.2f}", status=level(one / cores, 0.8, 1.5))
            )
        elif part == "uptime":
            tiles.append(Stat(label="Uptime", value=duration(time.time() - psutil.boot_time())))
        elif part == "memory":
            memory = psutil.virtual_memory()
            used = memory.total - memory.available
            meters.append(
                Meter(
                    label="Memory",
                    value=round(used / GB, 1),
                    max=round(memory.total / GB, 1),
                    unit="GB",
                    status=level(used / memory.total, 0.8, 0.9),
                )
            )
        elif part == "disk":
            try:
                disk = psutil.disk_usage(config.disk)
            except OSError:
                raise ConfigError(f"`disk`: there's no {config.disk} on this machine") from None
            meters.append(
                Meter(
                    label=f"Disk ({config.disk})",
                    value=round(disk.used / GB, 1),
                    max=round(disk.total / GB, 1),
                    unit="GB",
                    status=level(disk.used / disk.total, 0.8, 0.9),
                )
            )
        elif part == "power":
            notes.extend(power_notes() or [])
    views: list[View] = [Stats(items=tiles)] if tiles else []
    return Panel(views=[*views, *meters, *notes])
