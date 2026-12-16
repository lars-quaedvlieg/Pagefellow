"""What the connector routes and the live blocks' WebSocket send and take (`pagefellow.connectors.routes`).
What a connector itself returns is in `pagefellow.views`."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field

from pagefellow.views import Panel


class ConnectorInfo(BaseModel):
    name: str  # the fence language that embeds it
    title: str
    description: str
    refresh: int | None  # seconds between runs; None: only on load (or live)
    live: bool  # it sends new data by itself, as it comes
    config: dict[str, Any]  # JSON Schema of the block's config


class ConnectorRun(BaseModel):
    source: str  # the block's config text (YAML)
    page: str | None = None  # the page it's on: where `.` in it is (`PagePath`)


class ConnectorProblem(BaseModel):
    """Why a block couldn't show its data: a config to fix, or a failure while fetching."""

    message: str
    problems: list[str] = []  # one line per config mistake


class ConnectorFailure(BaseModel):
    detail: ConnectorProblem


# Messages over the /api/live WebSocket. Not routes, so `pagefellow.openapi` adds them to the schema the frontend's
# types come from.


class Watch(BaseModel):
    """Start sending a block's updates. `block` is the browser's name for it, echoed in updates."""

    type: Literal["watch"] = "watch"
    block: str
    connector: str
    source: str  # the block's config text
    page: str | None = None  # the page it's on (a guest may only start blocks of pages shared with them)


class Unwatch(BaseModel):
    type: Literal["unwatch"] = "unwatch"
    block: str


class Rerun(BaseModel):
    """Run the block again now (a live one starts over)."""

    type: Literal["rerun"] = "rerun"
    block: str


LiveRequest = Annotated[Watch | Unwatch | Rerun, Field(discriminator="type")]


class LiveUpdate(BaseModel):
    """What a watched block shows now: its latest data, and why it couldn't update, if it couldn't."""

    block: str
    panel: Panel | None
    problem: ConnectorProblem | None
    at: datetime
