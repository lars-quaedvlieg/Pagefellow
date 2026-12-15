"""The /api routes for a page's versions (`pagefellow.history.versions`); the page is a query parameter, as for
comments."""

from fastapi import APIRouter

from pagefellow.context import Context
from pagefellow.history import schemas
from pagefellow.schemas import Author, Page


def router(hub: Context) -> APIRouter:
    api = APIRouter()

    @api.get("/history", response_model=schemas.PageHistory)
    def page_history(page: str):
        listed = hub.versions.list(page)
        restore = f"Restore {page.removesuffix('/index')}"
        return schemas.PageHistory(
            versions=[
                schemas.Version(
                    id=v.id,
                    at=v.at,
                    author=Author(name=v.author.name, agent=v.author.agent, guest=v.author.guest),
                    change=v.change,
                    moved_from=v.moved_from and v.moved_from.removesuffix(".md"),
                    restored=any(line.startswith(restore) for line in v.message.splitlines()),
                )
                for v in listed.versions
            ],
            pending=listed.pending,
        )

    @api.get("/history/{version}", response_model=schemas.VersionText)
    def version_text(page: str, version: str, against: str | None = None):
        """A version's text and the one before it, or `against` another version (to compare any two)."""
        return hub.versions.text(page, version, against)

    @api.post("/history/{version}/restore", response_model=Page)
    def restore_version(page: str, version: str):
        return hub.versions.restore(page, version)

    return api
