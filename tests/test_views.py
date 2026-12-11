"""The view model connectors return: what each view accepts, and the helpers that make images."""

import base64
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from pagefellow.views import IMAGE_LIMIT, Code, Image, Markdown, Panel, Plotly, Vega

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")


def test_markdown_code_and_vega_views_take_what_they_say():
    panel = Panel.model_validate(
        {
            "views": [
                {"kind": "markdown", "text": "# Report\n\n$x^2$"},
                {"kind": "code", "text": "$ ls", "language": "bash", "title": "output"},
                {"kind": "vega", "spec": {"mark": "bar", "data": {"values": [{"a": 1}]}}},
            ]
        }
    )
    assert [type(view) for view in panel.views] == [Markdown, Code, Vega]


def test_an_image_is_its_own_bytes_or_one_in_pagefellow():
    made = Image.of_bytes(PNG, "image/png", alt="A dot", caption="One pixel", width=10)
    assert made.src.startswith("data:image/png;base64,") and base64.b64decode(made.src.split(",", 1)[1]) == PNG
    assert Image(src="/.files/chart-0a1b2c3d.png", alt="A chart").src == "/.files/chart-0a1b2c3d.png"


def test_images_from_files_and_figures(tmp_path: Path):
    (tmp_path / "dot.png").write_bytes(PNG)
    assert Image.of_file(tmp_path / "dot.png", alt="A dot").src.startswith("data:image/png;base64,")

    class Figure:  # what matters of a matplotlib figure: savefig
        def savefig(self, buffer, **options):
            assert options == {"format": "svg", "bbox_inches": "tight", "transparent": True}
            buffer.write(b"<svg/>")

    assert Image.of_figure(Figure(), alt="A plot").src == f"data:image/svg+xml;base64,{base64.b64encode(b'<svg/>').decode()}"


@pytest.mark.parametrize(
    "src",
    [
        "https://example.com/tracker.png",  # nothing is fetched from elsewhere
        "javascript:alert(1)",
        "data:text/html;base64,PGgxPg==",
        f"data:image/png;base64,{'A' * IMAGE_LIMIT}",
    ],
)
def test_anything_else_is_refused(src: str):
    with pytest.raises(ValidationError):
        Image(src=src, alt="x")


FIGURE = json.loads((Path(__file__).parent.parent / "testdata" / "figures" / "bar.plotly.json").read_text())


class FakeFigure:
    """What plotly.py's figures have: `to_json()`."""

    def to_json(self) -> str:
        return json.dumps(FIGURE)


def test_a_plotly_view_holds_a_figure_without_its_template():
    for made in (Plotly.of_figure(FakeFigure()), Plotly.of_figure(FIGURE)):
        assert made.figure["data"] == FIGURE["data"]
        assert "template" not in made.figure["layout"] and made.figure["layout"]["title"] == FIGURE["layout"]["title"]
    assert "template" in FIGURE["layout"]  # the figure it came from is left alone
    assert Panel.model_validate({"views": [{"kind": "plotly", "figure": {"data": []}}]}).views[0] == Plotly(figure={"data": []})
    with pytest.raises(ValidationError, match="list of traces"):
        Plotly(figure={"layout": {}})
