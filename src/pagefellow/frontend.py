"""Serves the built frontend (`PAGEFELLOW_WEB_DIST`, else web/dist in the checkout). Every path that isn't a file in it
gets index.html: the frontend reads the URL and fetches the page itself.

Checked per request, not at startup, so a rebuild (or a first build after
the server started) is picked up without a restart.

/cdn-cgi/ is Cloudflare's (signing in and out happens there): Cloudflare answers it before
Pagefellow sees it, so if a request for it ever gets here, it isn't a page: 404, not the app.

Every file says how long it may be kept. Without that, a cache on the way decides: Cloudflare's kept
the kit and the service worker for hours, so a deploy reached the person hours later (an explainer
on the new kit stayed blank). A file whose name has its hash in it (`index-BEDFxNAB.js`) never changes:
kept for good. Every other one (index.html, the service worker, the kit) is asked for again each time,
and is a short 304 while it's the same."""

import re
from os import fspath, stat_result
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from starlette.responses import Response
from starlette.staticfiles import PathLike
from starlette.types import Scope

# What a hub whose app isn't built shows (the API works without it). Not the folder it looked in: guests see this too.
NOT_BUILT = (
    "<p>Pagefellow's app isn't built yet. In Pagefellow's folder, build it once with"
    " <code>cd web &amp;&amp; npm install &amp;&amp; npm run build</code> (Pagefellow picks it up by itself),"
    " or set <code>PAGEFELLOW_WEB_DIST</code> to a folder where it's built.</p>"
)


HASHED = re.compile(r"-[A-Za-z0-9_-]{8}\.[a-z0-9]+$")  # as Vite and Workbox name what they build


def keeping(path: PathLike) -> dict[str, str]:
    """How long a browser, or a cache on the way, may keep the file at `path` without asking again."""
    return {"Cache-Control": "max-age=31536000, immutable" if HASHED.search(fspath(path)) else "no-cache"}


class Files(StaticFiles):
    def file_response(self, full_path: PathLike, stat_result: stat_result, scope: Scope, status_code: int = 200) -> Response:
        answer = super().file_response(full_path, stat_result, scope, status_code)
        answer.headers.update(keeping(full_path))
        return answer


def mount(app: FastAPI, dist: Path) -> None:
    app.mount("/assets", Files(directory=dist / "assets", check_dir=False), name="assets")

    @app.get("/{rest:path}", include_in_schema=False)
    def frontend(rest: str):
        if rest.startswith("cdn-cgi/"):
            return HTMLResponse("<p>Cloudflare's address, not Pagefellow's.</p>", 404)
        file = (dist / rest).resolve()
        if rest and file.is_relative_to(dist.resolve()) and file.is_file():
            return FileResponse(file, headers=keeping(file))
        if (dist / "index.html").is_file():
            return FileResponse(dist / "index.html", headers=keeping("index.html"))
        return HTMLResponse(NOT_BUILT, 503)
