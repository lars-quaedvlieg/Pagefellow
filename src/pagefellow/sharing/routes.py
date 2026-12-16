"""The /api routes for sharing (`pagefellow.sharing`): folders ("" is the top) and pages shared with guests, and
what guests may do there. The person's alone; what guests themselves reach is `pagefellow.sharing.guests`."""

import asyncio
from typing import Literal

from fastapi import APIRouter

from pagefellow.context import Context
from pagefellow.pages import PageNotFound
from pagefellow.sharing import Settings, Share, Shares, blocks_of, schemas
from pagefellow.sharing.guest_list import GuestList


def router(hub: Context, shares: Shares, guest_list: GuestList) -> APIRouter:
    api = APIRouter()

    def page_titles() -> dict[str, str]:
        return {page.path: page.title for page in hub.store.index.pages()}

    def shared(share: Share, titles: dict[str, str] | None = None) -> schemas.Shared:
        """How a share shows; `titles`: the pages', when they've been read already (all the shares)."""
        titles = page_titles() if titles is None else titles
        title = titles.get(share.path) if share.kind == "page" else titles.get(f"{share.path}/index" if share.path else "index")
        if share.kind == "page":
            gone = share.path not in titles
        else:
            gone = bool(share.path) and not any(page.startswith(f"{share.path}/") for page in titles)
        settings = share.settings
        return schemas.Shared(
            kind=share.kind,
            path=share.path,
            title=title or share.path.rpartition("/")[2] or "Everything",
            people=list(share.people),
            visits=share.visits,
            waiting=guest_list.waiting(share.people),
            created=share.created,
            gone=gone,
            comments=settings.comments,
            live=list(settings.live) if settings.live is not None else None,
            see_comments=settings.see_comments,
            see_editors=settings.see_editors,
            edit=settings.edit,
            agent=settings.agent,
            add_pages=settings.add_pages,
            resolve=settings.resolve,
        )

    def target(kind: Literal["folder", "page"], path: str) -> str:
        """The folder or page to share, as it's called (refused if it isn't there)."""
        if kind == "page":
            return hub.store.get(path).path
        if path and not any(page.path.startswith(f"{path}/") for page in hub.store.index.pages()):
            raise PageNotFound(path)
        return path

    @api.get("/shares", response_model=list[schemas.Shared])
    def all_shares():
        titles = page_titles()  # once, not again for each share
        return [shared(share, titles) for share in shares.all()]

    @api.put("/shares", response_model=schemas.Shared)
    async def share(kind: Literal["folder", "page"], path: str, change: schemas.ShareChange):
        settings = Settings(
            comments=change.comments,
            live=tuple(change.live) if change.live is not None else None,
            see_comments=change.see_comments,
            see_editors=change.see_editors,
            edit=change.edit,
            agent=change.agent,
            add_pages=change.add_pages,
            resolve=change.resolve,
        )
        made = await asyncio.to_thread(lambda: shares.share(kind, target(kind, path), change.people, settings))
        await guest_list.changed()  # the sign-in lets them in (or `waiting` says it doesn't yet)
        return await asyncio.to_thread(shared, made)

    @api.delete("/shares", status_code=204)
    async def unshare(kind: Literal["folder", "page"], path: str):
        await asyncio.to_thread(shares.unshare, kind, path)
        await guest_list.changed()

    @api.get("/shares/blocks", response_model=list[str])
    def live_blocks(kind: Literal["folder", "page"], path: str):
        """The connectors the pages of a folder (or a page) use: what guests would see live."""
        pages = [p.path for p in hub.store.index.pages() if Share(kind, path, Settings(), (), "").covers(p.path)]
        return sorted({lang for page in pages for lang, _ in blocks_of(hub.store.get(page).content) if lang in hub.connectors})

    return api
