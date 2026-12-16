"""Pages named in a block's config (`PagePath` fields): found from the page the block is on, and kept right
when pages move.

- **Before a block runs** (`placed`): each such field, written or left to its default, becomes the address
  of the page as it is now: `.` and `..` from the block's page, anything else from the top, and an address
  a page moved away from leads to where it went (`PageStore.where_now`). The connector gets the config text
  with those addresses in it, so a block of "the pages inside this page" shows the same wherever its page
  goes, and a block that names another page still finds it after a move. A block with no such field runs
  exactly as written.
- **When pages move** (`relocated`): a block in any page that names a moved page from the top is written
  with its new address, as links are (`pagefellow.links`); `.` and `..` are left as they are: they mean
  "from where this page is", wherever that is. Only a `key: address` line at the top of the block (quoted or
  not, a comment after it): a page named in a list, inline (`{folder: x}`) or with spaces stays as written,
  and still works, as `placed` follows old addresses.
"""

import posixpath
import re
from collections.abc import Callable, Collection
from typing import Any

import yaml

from pagefellow.connectors import PAGE, ConfigError, Connector, config_data


def page_fields(schema: dict[str, Any]) -> dict[str, Any]:
    """The fields of a config's JSON Schema that hold a page's address (`PagePath`), with their defaults."""
    found = {}
    for key, field in schema.get("properties", {}).items():
        if any(option.get("format") == PAGE for option in [field, *field.get("anyOf", [])]):
            found[key] = field.get("default")
    return found


def is_relative(value: str) -> bool:
    return value in (".", "..") or value.startswith(("./", "../"))


def place(key: str, value: str, page: str | None, where: Callable[[str], str]) -> str:
    """The address `value` names, from the top and as it is now (`""` is the top itself)."""
    value = value.strip()
    if is_relative(value):
        if page is None:
            raise ConfigError(f"`{key}: {value}` is from the page the block is on, and this block isn't on one")
        here = "" if page == "index" else page.removesuffix("/index")
        address = posixpath.normpath(posixpath.join(here, value) if here else value)
        if address == ".":
            return ""
        if address.startswith(".."):
            raise ConfigError(f"`{key}: {value}` leads above the top of the pages")
    else:
        address = value.strip("/")
    return where(address) if address else ""


def placed(source: str, schema: dict[str, Any], page: str | None, where: Callable[[str], str]) -> str:
    """A block's config text with every page it names (`page_fields`) as an address from the top, as it is now.
    The text as written if there's nothing to change. Raises ConfigError for an address that can't be."""
    fields = page_fields(schema)
    if not fields:
        return source
    data = config_data(source)
    changes = {}
    for key, default in fields.items():
        value = data.get(key, default)
        if isinstance(value, str) and (address := place(key, value, page, where)) != data.get(key):
            changes[key] = address
    if not changes:
        return source
    return yaml.safe_dump({**data, **changes}, sort_keys=False, allow_unicode=True)


_FENCE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([\w.+-]*)")
# A top-level `key: value` line, the value one word, quoted or not, and maybe a comment after it.
_SETTING = re.compile(
    r"""^(?P<key>[A-Za-z_][\w-]*)(?P<colon>[ \t]*:[ \t]*)(?P<quote>["']?)(?P<value>[^\s"'#]+)(?P=quote)(?P<rest>[ \t]*(?:#.*)?)$"""
)


def moved_address(address: str, moved: Callable[[str], str]) -> str:
    """Where a page's address (a page's or a folder's, without `/index`) went in a move (`moved`: page paths)."""
    for path in (address, f"{address}/index"):
        if (after := moved(path)) != path:
            return "" if after == "index" else after.removesuffix("/index")
    return address


def relocated(markdown: str, fields: Callable[[str], Collection[str]], moved: Callable[[str], str]) -> str:
    """`markdown` with each block naming a moved page from the top (`fields`: which keys of a connector's config
    hold pages) written with its new address; everything else, `.` and `..` too, as it was."""
    out = []
    fence: str | None = None
    keys: Collection[str] = ()
    for line in markdown.splitlines(keepends=True):
        out.append(line)
        opening = _FENCE.match(line)
        if fence is None:
            if opening:
                fence, keys = opening.group(1), fields(opening.group(2)) if opening.group(2) else ()
            continue
        if opening and opening.group(1)[0] == fence[0] and len(opening.group(1)) >= len(fence) and not opening.group(2):
            fence, keys = None, ()
            continue
        body = line.rstrip("\r\n")
        setting = _SETTING.match(body) if keys else None
        if setting and setting["key"] in keys and setting["value"].strip("/") and not is_relative(setting["value"]):
            value = setting["value"]
            address = moved_address(value.strip("/"), moved)
            if address != value.strip("/"):
                new = ("/" if value.startswith("/") else "") + address + ("/" if value.endswith("/") else "")
                q = setting["quote"]
                out[-1] = f"{setting['key']}{setting['colon']}{q}{new}{q}{setting['rest']}" + line[len(body) :]
    return "".join(out)


def relocating(connectors: dict[str, Connector]) -> Callable[[str, Callable[[str], str]], str]:
    """`relocated` for the connectors there are (`PageStore.relocate`): a fence named after one is its block."""

    def fields(name: str) -> Collection[str]:
        connector = connectors.get(name)
        return page_fields(connector.schema) if connector else ()

    return lambda markdown, moved: relocated(markdown, fields, moved)
