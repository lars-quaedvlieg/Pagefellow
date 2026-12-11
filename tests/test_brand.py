"""The hub's name is in two places, for the two languages it's written in: they say the same."""

import re
from pathlib import Path

from pagefellow import brand

APP = Path(__file__).parents[1] / "web" / "src" / "brand.ts"


def test_the_app_goes_by_the_same_name():
    named = dict(re.findall(r'^export const (\w+) = "(.*)";$', APP.read_text(encoding="utf-8"), re.MULTILINE))
    assert named == {"NAME": brand.NAME, "SHORT_NAME": brand.SHORT_NAME}


def test_the_short_name_fits_where_it_is_used():
    # A folder, a systemd unit, an MCP server (Claude Code splits `mcp__<server>__<tool>` there), a header, an address.
    assert re.fullmatch(r"[a-z][a-z0-9]*", brand.SHORT_NAME)
