"""Pagefellow — a knowledge base you host yourself: Markdown pages edited in the browser, comments, live data
blocks, and an MCP server for AI agents. `pagefellow` starts it; `docs/SETTINGS.md` says how to set it up."""

import argparse
import sys
from pathlib import Path
from typing import TypedDict

SETTINGS = "docs/SETTINGS.md"  # in Pagefellow's repository: every setting, its default and what it does
DEFAULT_PORT = 8790


class Listening(TypedDict):
    """How uvicorn serves Pagefellow, on each of its ports."""

    host: str
    proxy_headers: bool
    timeout_graceful_shutdown: int


def command(argv: list[str] | None = None) -> None:
    """`pagefellow`, the command: `--help` and `--version`, else it serves Pagefellow (`main`)."""
    parse_arguments(argv)
    main()


def main() -> None:
    """Serves Pagefellow on this machine (127.0.0.1), as its environment sets it up."""
    from pagefellow.environment import BadSetting
    from pagefellow.signin import NotSetUp

    try:
        serve()
    except (BadSetting, NotSetUp) as error:  # a setting that can't be used: say which, without a traceback
        raise SystemExit(f"pagefellow: {error}") from None


def parse_arguments(argv: list[str] | None) -> argparse.Namespace:
    """`--help` and `--version`; everything else is set by environment variables."""
    from importlib.metadata import version

    parser = argparse.ArgumentParser(
        prog="pagefellow",
        description="Serves Pagefellow on this machine (http://127.0.0.1:8790 unless PAGEFELLOW_PORT says otherwise).",
        epilog=(
            "It's set up by environment variables: PAGEFELLOW_CONTENT is the folder of pages (content/ in the current"
            " folder if not set; made, with a first page, if it's missing), PAGEFELLOW_PORT the port. Every setting, its"
            f" default and what it does: {SETTINGS} in Pagefellow's repository."
        ),
    )
    parser.add_argument("--version", action="version", version=f"pagefellow {version('pagefellow')}")
    return parser.parse_args(argv)


def serve() -> None:
    import os

    import uvicorn

    from pagefellow import content_folder
    from pagefellow.environment import port
    from pagefellow.front_door import names_from_environment

    # Only what's on this machine talks to Pagefellow (a tunnel or proxy, agents, tools); never listen on the network.
    options = Listening(
        host="127.0.0.1",
        proxy_headers=True,
        # Open pages hold an event stream; don't let them delay a restart (deploys, dev reloads).
        timeout_graceful_shutdown=3,
    )
    own = port("PAGEFELLOW_PORT", DEFAULT_PORT)
    public = port("PAGEFELLOW_PUBLIC_PORT")
    names_from_environment()  # read again where the app is made; here a bad PAGEFELLOW_HOSTS stops Pagefellow before anything starts
    reload = os.environ.get("PAGEFELLOW_RELOAD") == "1"
    if os.environ.get("PAGEFELLOW_SIGNIN") and not public and not reload:
        # A sign-in with no port of its own would check nobody: whatever reached Pagefellow would be the person.
        raise SystemExit(
            "PAGEFELLOW_SIGNIN needs PAGEFELLOW_PUBLIC_PORT: the port its traffic comes in on (Pagefellow's own port stays the person's)"
        )
    content = content_folder.locate()
    for line in content_folder.prepare(content):
        print(line, file=sys.stderr)
    print(f"Pages: {content}", file=sys.stderr, flush=True)
    if reload:
        # Dev: restarts when the Python code changes, so uvicorn makes the app itself (one port, the person's).
        here = str(Path(__file__).parent)
        uvicorn.run("pagefellow:own_port_app", factory=True, port=own, reload=True, reload_dirs=[here], **options)
        return
    from pagefellow.app import create_app

    app = create_app()  # here, not by uvicorn: a setting it can't use stops Pagefellow in one line (`main`)
    if not public:
        uvicorn.run(on_own_port(app), port=own, **options)  # no port for a sign-in: one port, the person's
        return
    serve_both(app, own, public, options)


def on_own_port(app):
    """Pagefellow as its own port serves it: answering only to this machine's names and those `PAGEFELLOW_HOSTS`
    adds (`pagefellow.front_door.OwnNames`), since whatever reaches that port is the person."""
    from pagefellow.front_door import OwnNames, names_from_environment

    return OwnNames(app, names_from_environment())


def own_port_app():
    """What uvicorn makes, and makes again after each change, when Pagefellow reloads (`PAGEFELLOW_RELOAD=1`)."""
    from pagefellow.app import create_app

    return on_own_port(create_app())


def serve_both(app, port: int, public: int, options: Listening) -> None:
    """Pagefellow on its local port (agents, tools on this machine: the person), and the sign-in's traffic on
    `public`, where every request is asked who it's from (`pagefellow.front_door.FrontDoor`). One process,
    one set of stores; the local server runs the app's startup and shutdown."""
    import asyncio

    import uvicorn

    if app.state.front_door is None:
        raise SystemExit('PAGEFELLOW_PUBLIC_PORT needs a sign-in to ask who\'s there: PAGEFELLOW_SIGNIN (README, "Sign-in")')
    # Only the own port is held to its names. On the sign-in's port the proxy's `Host` is the public name,
    # and every request needs a token the sign-in signed. A page that rebinds its own name to 127.0.0.1
    # (DNS rebinding) reaches that port too, but the browser sends it no cookie of Pagefellow's address, so the
    # only token it can send is its author's own: it gets no more than they have. Not so with a sign-in
    # that believes a plain header (a proxy's X-Forwarded-Email): the page can send that header too.
    servers = [
        uvicorn.Server(uvicorn.Config(on_own_port(app), port=port, **options)),
        uvicorn.Server(uvicorn.Config(app.state.front_door, port=public, lifespan="off", **options)),
    ]

    async def run() -> None:
        running = [asyncio.create_task(server.serve()) for server in servers]
        await asyncio.wait(running, return_when=asyncio.FIRST_COMPLETED)
        for server in servers:  # one stopped (a signal reaches one of them): stop the other too
            server.should_exit = True
        await asyncio.gather(*running)

    asyncio.run(run())
