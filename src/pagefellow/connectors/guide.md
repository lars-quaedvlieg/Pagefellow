# Writing a connector

A connector puts data into a page: a fenced block named after it, with its config (YAML) inside,
shows what it returns, kept up to date while the page is open.

````markdown
```weather
city: Lausanne
```
````

It's one Python file, saved with `write_connector`. It can read anything Pagefellow's machine can
reach (files, commands, databases, web APIs) with any Python package. It never ships HTML or
JavaScript: it returns a `Panel` of views (below) and Pagefellow draws them, in Pagefellow's style, light
and dark, on the laptop and the phone.

## The file

```python
# /// script
# dependencies = ["httpx"]
# ///
"""The weather where you are."""

import httpx

from pagefellow.connectors import ConfigError, ConnectorConfig, ConnectorError, connector
from pagefellow.views import Facts, Panel, Stat, Stats


class WeatherConfig(ConnectorConfig):
    city: str = "Lausanne"
    days: int = 3
    """How many days ahead."""


@connector("weather", title="Weather", refresh=600)
def weather(config: WeatherConfig) -> Panel:
    """Today's weather and the next days, from Open-Meteo."""
    try:
        data = httpx.get("https://…", params={"city": config.city}, timeout=10).json()
    except httpx.HTTPError as error:
        raise ConnectorError(f"Open-Meteo didn't answer: {error}") from error
    return Panel(views=[Stats(items=[Stat(label=config.city, value=data["temperature"], unit="°C")])])
```

- **One `@connector` per file**, and its name is the file's: `write_connector(name="weather", …)`
  saves `.connectors/weather.py`. Names: lowercase letters, digits, dashes.
- **The header** (PEP 723) lists the packages it needs; they're installed in an environment of its
  own (the first time takes a while). pydantic and PyYAML are always there. Leave the header out if
  it needs nothing beyond the standard library.
- **The config** is a `ConnectorConfig` model: its fields are the YAML keys a block can set, with
  defaults. Unknown keys are refused, so a typo in a page explains itself. The function's one
  parameter is typed as this model. A docstring under a field (`"""…"""` on the next line) says what
  it's for: the editor shows it beside the key while a block is written.
- **The docstring** (or `description=`) says what it shows; `title=` names it in Pagefellow.
- **`refresh=`**: seconds between runs while a page shows it. Leave it out to run once per view.
- **Errors**: raise `ConnectorError("…")` when the data can't be had (a missing file, a service
  down), `ConfigError("…")` when the block's config makes no sense beyond its types. The message
  shows on the block. Anything else is a bug: it shows too, with the error, and the run is retried.
- **Printing** goes to Pagefellow's log, not the page.
- It runs in a process of its own, as the person, from the home folder. Files a page names: take
  them through `project_path(config.file, "file")` (from `pagefellow.connectors`), which refuses paths
  outside the projects folder (`PAGEFELLOW_PROJECTS`, `~/projects` unless set).
- **Pages a block names** (a connector over the pages themselves: "the pages inside this one"): type the
  field `PagePath` (from `pagefellow.connectors`), and default it to `"."`, the page the block is on
  (`".."`: the page that one's inside). Pagefellow gives the connector the page's address from the top
  of the content folder (`PAGEFELLOW_CONTENT`), as it is now: `""` for the top, and never an old
  address. So the block keeps working when its page, or the page it names, moves: don't hard-code a
  folder's name as a default, and don't look for where it went yourself. The folder is
  `Path(os.environ["PAGEFELLOW_CONTENT"]) / config.folder`; a page is that with `.md`, or its
  `index.md` if it has pages inside. Try it with `try_connector`'s `page`.
  A block on a shared page shows its guests what it reads, `.` included: the pages inside it, shared
  with them or not.
- Returning a plain dict shaped like a `Panel` works too; it's checked the same way.

## Data that arrives by itself

Make the function an async generator: it yields a new `Panel` whenever there's something new (a
file grew, a job reported), and Pagefellow sends it to every open page at once. Each yield is the
whole panel again, never a part of it. If it ends, the last panel stays.

```python
import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime

from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.views import Chart, Panel, Series


class QueueConfig(ConnectorConfig):
    every: int = 5  # seconds


@connector("queue", title="Job queue")
async def queue(config: QueueConfig) -> AsyncIterator[Panel]:
    """Jobs waiting, as it changes."""
    times, waiting = [], []
    while True:
        times.append(datetime.now(UTC))
        waiting.append(count_jobs())
        yield Panel(views=[Chart(title="Waiting", x=times[-500:], series=[Series(name="jobs", values=waiting[-500:])])])
        await asyncio.sleep(config.every)
```

## Checking it

1. `write_connector` saves it and checks it loads: a syntax error, a missing `@connector` or a
   package that won't install comes back as the tool's error. Fix and write again.
2. `try_connector(name, config)` runs it once with a block's config, as a page would: what it
   would show, or what's wrong.
3. Put it in a page: a fenced block named after it, its YAML config inside. Pages already showing
   it start over with the new code whenever it changes.

`read_connector` shows any connector's code: the built-in ones (`machine-status`, `git`, `metrics`, …)
are good examples.

## The views

What a panel can hold, from Pagefellow's own code (`pagefellow/views.py`). Pick by what the data is:

- a few headline numbers: `Stats`; a value against a limit: `Meter`
- rows of things: `Table`; labelled values: `Facts`; a status line: `Note`
- values over time or steps (live ones too): `Chart`
- any other chart: a Plotly figure, `Plotly.of_figure(fig)` (plotly.py or Plotly Express: every
  chart type, interactive: treemaps, sankey, maps, 3D, animations), or `Vega`, a Vega-Lite spec
  with its data inline
- text with structure (a report, an explanation, math, a Mermaid diagram such as a DAG): `Markdown`
- output as it is (a log's tail, a command's output, a file): `Code`
- a picture Python drew (matplotlib, graphviz, PIL): `Image.of_figure` / `Image.of_bytes`
- several of these under a heading: `Section`

Status is always shown as an icon and a word, never colour alone. Charts take up to a few
thousand points; send the latest rather than everything. `Chart`, `Plotly`, `Vega` and the rest follow 
Pagefellow's light and dark themes; an `Image` can't, so draw it on a transparent background.
