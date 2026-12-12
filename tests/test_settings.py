"""Every setting Pagefellow reads is in docs/SETTINGS.md, and every one there is still read."""

import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SETTING = re.compile(r"\bPAGEFELLOW_[A-Z0-9_]*[A-Z0-9]\b")


def in_code() -> dict[str, list[str]]:
    """Each PAGEFELLOW_ variable named in Pagefellow's code, and the files naming it."""
    found: dict[str, list[str]] = {}
    for file in sorted((REPO / "src").rglob("*.py")):
        for name in set(SETTING.findall(file.read_text(encoding="utf-8"))):
            found.setdefault(name, []).append(str(file.relative_to(REPO)))
    return found


def documented() -> set[str]:
    return set(SETTING.findall((REPO / "docs" / "SETTINGS.md").read_text(encoding="utf-8")))


def test_every_setting_the_code_reads_is_documented():
    missing = {name: files for name, files in in_code().items() if name not in documented()}
    assert not missing, f"Say what these do in docs/SETTINGS.md: {missing}"


def test_every_documented_setting_is_still_read():
    assert documented() - set(in_code()) == set()
    assert "`UV`" in (REPO / "docs" / "SETTINGS.md").read_text(encoding="utf-8")  # not a PAGEFELLOW_ one, but a setting all the same
