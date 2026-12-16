"""The /api routes for the trash (`pagefellow.trash`): what's in it, putting it back, deleting it for good.
Deleting a page or a folder, into the trash, is the pages' own route (`pagefellow.api`)."""

from fastapi import APIRouter

from pagefellow.context import Context
from pagefellow.trash import schemas


def router(hub: Context) -> APIRouter:
    api = APIRouter()

    @api.get("/trash", response_model=list[schemas.Trashed])
    def trash():
        """What's in the trash, newest first."""
        tasks = hub.state.tasks_in_trash()
        return [schemas.Trashed.of(item, tasks) for item in hub.store.trash.items()]

    @api.post("/trash/{id_}/restore", response_model=schemas.Restored)
    def restore(id_: str):
        return schemas.Restored(path=hub.store.restore(id_, by=hub.me))

    @api.delete("/trash/{id_}", status_code=204)
    def delete_for_good(id_: str):
        hub.store.trash.purge(id_, by=hub.me)

    @api.delete("/trash", status_code=204)
    def empty_trash():
        hub.store.trash.empty(by=hub.me)

    return api
