"""What a connector returns: data in a small set of views Pagefellow knows how to draw.

A connector never ships HTML or JavaScript; it fills these in and Pagefellow draws
them, so a connector is plain Python. Status is always shown with an icon and a
word next to the colour, never colour alone.
"""

import base64
import io
import json
import mimetypes
import re
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

Status = Literal["good", "warning", "serious", "critical", "unknown"]
Number = int | float


class Badge(BaseModel):
    """A short status word in a table cell or as a value, e.g. "active"."""

    kind: Literal["badge"] = "badge"
    text: str
    status: Status


class Time(BaseModel):
    """A moment, shown relative to now ("3 hours ago") with the exact time on hover."""

    kind: Literal["time"] = "time"
    at: datetime


class Link(BaseModel):
    """A link to another site (http/https only)."""

    kind: Literal["link"] = "link"
    text: str
    href: str


Cell = str | Number | None | Annotated[Badge | Time | Link, Field(discriminator="kind")]


class Stat(BaseModel):
    """One headline number."""

    label: str
    value: Number | str
    unit: str | None = None
    detail: str | None = None  # a short line under the value, e.g. "of 16 GB"
    status: Status | None = None


class Stats(BaseModel):
    """A row of stat tiles."""

    kind: Literal["stats"] = "stats"
    items: list[Stat]


class Meter(BaseModel):
    """A value against a limit, e.g. disk used of disk size."""

    kind: Literal["meter"] = "meter"
    label: str
    value: Number
    max: Number
    unit: str | None = None
    detail: str | None = None
    status: Status | None = None  # colours the fill; defaults to the accent


class Column(BaseModel):
    key: str
    label: str
    numeric: bool = False  # right-aligned, digits lined up


class Table(BaseModel):
    kind: Literal["table"] = "table"
    columns: list[Column]
    rows: list[dict[str, Cell]]
    empty: str = "Nothing to show"  # shown when there are no rows


class Facts(BaseModel):
    """Labelled values, e.g. a repository's branch and remote."""

    kind: Literal["facts"] = "facts"
    items: list[tuple[str, Cell]]


class Note(BaseModel):
    """A line of text, optionally with a status, e.g. a warning about the data."""

    kind: Literal["note"] = "note"
    text: str
    status: Status | None = None


class Series(BaseModel):
    """One line (or set of bars) in a chart: a value for each point on the x axis."""

    name: str
    values: list[Number | None]  # None: no value there (a gap)


class Chart(BaseModel):
    """Values over time or over steps, as lines, areas or bars. A live connector sends it again
    as data comes in, and it redraws. The latest value of each series also shows as text."""

    kind: Literal["chart"] = "chart"
    title: str | None = None
    type: Literal["line", "area", "bar"] = "line"
    x: list[datetime] | list[Number]  # times or numbers (steps), shared by every series
    x_label: str | None = None  # what the numbers on the x axis are, e.g. "step"
    series: list[Series]
    unit: str | None = None  # of the values, e.g. "°C"
    y_min: Number | None = None  # a fixed range (e.g. 0 to 100 %); by default it fits the data
    y_max: Number | None = None

    @model_validator(mode="after")
    def _a_value_per_point(self) -> "Chart":
        for series in self.series:
            if len(series.values) != len(self.x):
                raise ValueError(f"series {series.name!r} has {len(series.values)} values for {len(self.x)} points")
        return self


class Markdown(BaseModel):
    """Text in Markdown, drawn like a page: headings, lists, links, tables, math (`$…$`), code, and
    diagrams in ```mermaid fences (a job's DAG as a flowchart). For reports and explanations."""

    kind: Literal["markdown"] = "markdown"
    text: str


class Code(BaseModel):
    """Text shown as it is, in a monospaced font: a command's output, a log's last lines, a file.
    `language` highlights it (python, json, yaml, bash, …)."""

    kind: Literal["code"] = "code"
    text: str
    language: str | None = None
    title: str | None = None  # e.g. the file or command it's from


IMAGE_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"}
IMAGE_LIMIT = 8_000_000  # characters of `src`: ~6 MB of image


class Image(BaseModel):
    """A picture: a plot from matplotlib, a graph from graphviz, a photo. `src` is a data URL
    (`Image.of_file`, `Image.of_bytes` and `Image.of_figure` make one) or an image already in
    Pagefellow (`/.files/…`). Draw plots on a transparent background; `Chart`, `Vega` and `Plotly` follow
    Pagefellow's light and dark themes by themselves, a picture can't."""

    kind: Literal["image"] = "image"
    src: str
    alt: str  # what it shows: read out by screen readers, shown if it can't load
    caption: str | None = None
    width: int | None = None  # at most this many pixels wide; by default the block's width

    @field_validator("src")
    @classmethod
    def _an_image(cls, src: str) -> str:
        if src.startswith("/.files/"):
            return src
        match = re.match(r"data:([a-z/+.-]+);base64,", src)
        if not match or match[1] not in IMAGE_TYPES:
            raise ValueError("must be a data: URL of a PNG, JPEG, GIF, WebP or SVG image (Image.of_file), or /.files/…")
        if len(src) > IMAGE_LIMIT:
            raise ValueError(f"is {len(src):,} characters; images go up to {IMAGE_LIMIT:,}")
        return src

    @classmethod
    def of_bytes(cls, data: bytes, type: str, alt: str, **rest: Any) -> "Image":  # noqa: A002  # connectors pass it by this name
        """An image from its bytes; `type` is its media type, e.g. "image/png"."""
        return cls(src=f"data:{type};base64,{base64.b64encode(data).decode()}", alt=alt, **rest)

    @classmethod
    def of_file(cls, path: str | Path, alt: str, **rest: Any) -> "Image":
        """An image from a file (its type from the name: .png, .jpg, .gif, .webp, .svg)."""
        media_type = mimetypes.guess_type(str(path))[0] or ""
        return cls.of_bytes(Path(path).read_bytes(), media_type, alt, **rest)

    @classmethod
    def of_figure(cls, figure: Any, alt: str, **rest: Any) -> "Image":
        """A matplotlib figure, as SVG on a transparent background."""
        buffer = io.BytesIO()
        figure.savefig(buffer, format="svg", bbox_inches="tight", transparent=True)
        return cls.of_bytes(buffer.getvalue(), "image/svg+xml", alt, **rest)


class Vega(BaseModel):
    """Any chart Vega-Lite draws (https://vega.github.io/vega-lite/): scatter plots, histograms,
    heatmaps, box plots, layered and faceted charts, maps. `spec` is a Vega-Lite spec with its data
    in it (`"data": {"values": [...]}`; URLs aren't fetched). Leave out colours, fonts, size and
    background: they come from Pagefellow, light or dark. For values over time, `Chart` is simpler."""

    kind: Literal["vega"] = "vega"
    spec: dict[str, Any]


class Plotly(BaseModel):
    """Any Plotly figure (https://plotly.com/python/), interactive: hover, zoom, legend toggles,
    animations, maps, 3D. `Plotly.of_figure(fig)` makes one from a plotly.py figure (Plotly Express
    too). Pagefellow restyles it to its light or dark theme: Plotly's template is replaced, Plotly's
    default colours become Pagefellow's series colours, and colours you set yourself stay. It fills
    the block's width; `layout.height` sets its height (450 px by default)."""

    kind: Literal["plotly"] = "plotly"
    figure: dict[str, Any]  # as `fig.to_json()` writes it: `data` (the traces), `layout`, maybe `frames`

    @field_validator("figure")
    @classmethod
    def _a_figure(cls, figure: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(figure.get("data"), list):
            raise ValueError("must have `data`, a list of traces (Plotly.of_figure(fig) makes one)")
        return figure

    @classmethod
    def of_figure(cls, figure: Any) -> "Plotly":
        """A plotly.py figure (anything with `to_json()`), or a figure's dict. Its template is left
        out: Pagefellow's takes its place anyway."""
        figure = json.loads(figure.to_json()) if hasattr(figure, "to_json") else dict(figure)
        if isinstance(figure.get("layout"), dict):
            figure["layout"] = {key: value for key, value in figure["layout"].items() if key != "template"}
        return cls(figure=figure)


class Section(BaseModel):
    """A titled group of views."""

    kind: Literal["section"] = "section"
    title: str
    views: list["View"]


View = Annotated[
    Stats | Meter | Table | Facts | Note | Chart | Markdown | Code | Image | Vega | Plotly | Section,
    Field(discriminator="kind"),
]


class Panel(BaseModel):
    """Everything a connector block shows."""

    title: str | None = None
    views: list[View]
