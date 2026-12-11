"""Serves the built frontend (`PAGEFELLOW_WEB_DIST`, else web/dist in the checkout). Every path that isn't a file in it
gets index.html: the frontend reads the URL and fetches the page itself.

Checked per request, not at startup, so a rebuild (or a first build after
the server started) is picked up without a restart.

/cdn-cgi/ is Cloudflare's (signing in and out happens there): Cloudflare answers it before
Pagefellow sees it, so if a request for it ever gets here, it isn't a page: 404, not the app."""

from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

# What a hub whose app isn't built shows (the API works without it). Not the folder it looked in: guests see this too.
NOT_BUILT = (
    "<p>Pagefellow's app isn't built yet. In Pagefellow's folder, build it once with"
    " <code>cd web &amp;&amp; npm install &amp;&amp; npm run build</code> (Pagefellow picks it up by itself),"
    " or set <code>PAGEFELLOW_WEB_DIST</code> to a folder where it's built.</p>"
)


def mount(app: FastAPI, dist: Path) -> None:
    app.mount("/assets", StaticFiles(directory=dist / "assets", check_dir=False), name="assets")

    @app.get("/{rest:path}", include_in_schema=False)
    def frontend(rest: str):
        if rest.startswith("cdn-cgi/"):
            return HTMLResponse("<p>Cloudflare's address, not Pagefellow's.</p>", 404)
        file = (dist / rest).resolve()
        if rest and file.is_relative_to(dist.resolve()) and file.is_file():
            return FileResponse(file)
        if (dist / "index.html").is_file():
            return FileResponse(dist / "index.html")
        return HTMLResponse(NOT_BUILT, 503)
