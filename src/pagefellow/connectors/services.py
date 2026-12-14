"""Services: whether systemd services are running, and since when."""

import subprocess
from datetime import UTC, datetime
from typing import Annotated

from pydantic import StringConstraints

from pagefellow.connectors import ConnectorConfig, ConnectorError, connector
from pagefellow.views import Badge, Column, Panel, Status, Table, Time

UnitName = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9@._:-]+$")]


class ServicesConfig(ConnectorConfig):
    user: list[UnitName] = []
    """Your user services, e.g. pagefellow."""
    system: list[UnitName] = []
    """System services, e.g. nginx."""


PROPERTIES = "LoadState,ActiveState,SubState,ActiveEnterTimestamp,Description"

STATES: dict[str, Status] = {
    "active": "good",
    "reloading": "warning",
    "activating": "warning",
    "deactivating": "warning",
    "inactive": "serious",
    "failed": "critical",
}


def systemctl_show(unit: str, user: bool) -> dict[str, str]:
    """`systemctl show` as a dict (timestamps as `@<unix seconds>`)."""
    args = ["systemctl", *(["--user"] if user else []), "show", unit, f"--property={PROPERTIES}", "--timestamp=unix"]
    try:
        out = subprocess.run(args, capture_output=True, text=True, timeout=5, check=True).stdout
    except (OSError, subprocess.SubprocessError) as error:
        raise ConnectorError(f"systemctl failed for {unit}: {error}") from error
    return dict(line.split("=", 1) for line in out.splitlines() if "=" in line)


def since(timestamp: str) -> Time | None:
    return Time(at=datetime.fromtimestamp(int(timestamp[1:]), UTC)) if timestamp.startswith("@") else None


@connector("services", title="Services", refresh=15)
def services(config: ServicesConfig) -> Panel:
    """Shows whether the listed systemd services are running."""
    rows = []
    for scope, units in (("user", config.user), ("system", config.system)):
        for unit in units:
            name = unit if "." in unit else f"{unit}.service"
            info = systemctl_show(name, user=scope == "user")
            if info.get("LoadState") == "not-found":
                state = Badge(text="not found", status="unknown")
            else:
                active = info.get("ActiveState", "unknown")
                state = Badge(text=active, status=STATES.get(active, "unknown"))
            rows.append(
                {
                    "service": unit,
                    "scope": scope,
                    "state": state,
                    "since": since(info.get("ActiveEnterTimestamp", "")) if state.status == "good" else None,
                    "description": info.get("Description") or None,
                }
            )
    columns = [
        Column(key="service", label="Service"),
        Column(key="state", label="State"),
        Column(key="since", label="Since"),
        Column(key="scope", label="Scope"),
        Column(key="description", label="Description"),
    ]
    return Panel(views=[Table(columns=columns, rows=rows, empty="No services listed: add `user:` or `system:` names")])
