"""Files in pages (`pagefellow.files`): the /api route that adds one, and /.files/<name>, where pages show them,
each sent with the headers that keep it what it is: an image, an explainer in its sandbox, text or a download."""

import asyncio
import re

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, Response

from pagefellow.api import body_within
from pagefellow.context import Context
from pagefellow.files import MAX_BYTES, OTHER, TEXT, schemas

# An SVG opened by itself is a document that could run scripts: here it can't.
SVG_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"


FILE_POLICY = "default-src 'none'; sandbox"  # text, or a file to download: nothing in it runs, whatever it is


_HOST = re.compile(r"[A-Za-z0-9.-]+(:[0-9]+)?")


def explainer_policy(host: str | None) -> str:
    """An explainer (an agent's HTML page, `explainers.md`) runs its scripts sandboxed: in an origin of
    its own, so it can't read Pagefellow's cookies, storage or pages, or call the API as the person; and it
    fetches nothing, so all it knows is what's in it. It loads Pagefellow's kit and files, nothing else."""
    own = f"{host}/assets/kit/", f"{host}/.files/"  # host sources take the page's scheme
    kit, files = own if host and _HOST.fullmatch(host) else ("", "")
    return "; ".join(
        (
            "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",  # links open in a tab of their own
            "default-src 'none'",
            f"script-src 'unsafe-inline' {kit}",
            f"style-src 'unsafe-inline' {kit}",
            f"font-src data: {kit}",
            f"img-src data: blob: {kit} {files}",
            f"media-src data: blob: {files}",
            "worker-src blob:",
            "form-action 'none'",
            "base-uri 'none'",
            "frame-ancestors 'self'",  # in Pagefellow's pages only
        )
    )


def files_router(hub: Context) -> APIRouter:
    """The images pages show, at /.files/<name> (outside /api: pages link to them)."""
    files = APIRouter()

    @files.api_route("/.files/{name}", methods=["GET", "HEAD"], include_in_schema=False)  # HEAD: a file's size and type
    def file(name: str, request: Request):
        return files_response(hub, name, request.headers.get("host"))

    return files


def files_response(hub: Context, name: str, host: str | None) -> Response:
    """A file the pages show (`/.files/<name>`), with the headers that keep it just an image, an
    explainer in its sandbox (`host`: Pagefellow's, as the browser asked for it), text, or a download."""
    stored, found = hub.files.read(name)  # a deleted one from the history (an undo may bring its link back)
    # Kept for good, but only by the browser: a cache in between (Cloudflare's) would give it to anyone signed in.
    headers = {"Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"}
    if stored.media_type == "image/svg+xml":
        headers["Content-Security-Policy"] = SVG_POLICY
    if stored.media_type == "text/html":
        headers["Content-Security-Policy"] = explainer_policy(host)
    if stored.media_type in (TEXT, OTHER):
        headers["Content-Security-Policy"] = FILE_POLICY
    if stored.media_type == OTHER:
        headers["Content-Disposition"] = f'attachment; filename="{stored.name}"'  # a name Pagefellow made: no quotes in it
    if isinstance(found, bytes):
        return Response(found, media_type=stored.media_type, headers=headers)
    return FileResponse(found, media_type=stored.media_type, headers=headers)


def router(hub: Context) -> APIRouter:
    api = APIRouter()

    @api.post("/files", response_model=schemas.StoredFile, status_code=201)
    async def add_file(request: Request, name: str, any_file: bool = False):
        """An image for a page — or with `any_file`, any file (`/file`) — (the request's body is the
        file; `name` is what it was called)."""
        data = await body_within(request, MAX_BYTES)
        stored = await asyncio.to_thread(hub.files.add, data, name, any_file=any_file)
        return schemas.StoredFile(name=stored.name, url=stored.url)

    return api
