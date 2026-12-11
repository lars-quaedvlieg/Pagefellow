"""What Pagefellow learns from where it runs: which hub this is (dev or prod) and the commit it serves,
where its built app is, and the error a setting with a value it can't use raises.

Settings are environment variables, each read where its part is set up; `docs/SETTINGS.md` lists them all.
"""

import os
from pathlib import Path
from typing import overload

import pygit2

from pagefellow import schemas

REPO = Path(__file__).resolve().parents[2]  # the checkout, when Pagefellow runs from one


class BadSetting(ValueError):
    """A setting's value can't be used. The message names the setting and says what it should be: `pagefellow`
    stops with it, in one line."""


@overload
def port(name: str, default: int) -> int: ...
@overload
def port(name: str, default: None = None) -> int | None: ...
def port(name: str, default: int | None = None) -> int | None:
    """The port a setting names (`default` when it isn't set); BadSetting if it isn't a port."""
    value = os.environ.get(name, "").strip()
    if not value:
        return default
    if not value.isdigit() or not 0 < int(value) < 65536:
        raise BadSetting(f"{name} is '{value}': it should be a port, a number from 1 to 65535")
    return int(value)


def web_dist() -> Path:
    """Where the built app (the frontend) is: `PAGEFELLOW_WEB_DIST`, else `web/dist` in the checkout."""
    return Path(os.environ.get("PAGEFELLOW_WEB_DIST") or REPO / "web" / "dist").expanduser()


def serving_commit() -> str | None:
    """The commit this checkout is on (prod: what was deployed); None when Pagefellow isn't run from one.
    Only the checkout itself: an installed hub mustn't report the commit of a repository it happens to sit in."""
    try:
        return str(pygit2.Repository(str(REPO), pygit2.enums.RepositoryOpenFlag.NO_SEARCH).head.target)[:7]
    except (pygit2.GitError, KeyError):
        return None


def current() -> schemas.Info:
    return schemas.Info(env="dev" if os.environ.get("PAGEFELLOW_ENV") == "dev" else "prod", commit=serving_commit())
