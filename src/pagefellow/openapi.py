"""Writes the API's OpenAPI schema to a file; the frontend generates its types from it (`npm run gen:api`)."""

import json
import sys
import tempfile
from pathlib import Path

from pydantic.json_schema import models_json_schema

from pagefellow.agents.config import AgentsConfig
from pagefellow.app import create_app
from pagefellow.connectors import schemas
from pagefellow.notifications.config import NotificationsConfig
from pagefellow.recordings.config import RecordingsConfig
from pagefellow.recordings.schemas import MESSAGES as RECORDING_MESSAGES

# Messages over the WebSockets (/api/live, a recording's): not routes, so not in FastAPI's schema by themselves.
LIVE_MESSAGES = [schemas.Watch, schemas.Unwatch, schemas.Rerun, schemas.LiveUpdate, *RECORDING_MESSAGES]


def main() -> None:
    target = Path(sys.argv[1])
    with tempfile.TemporaryDirectory() as empty:
        schema = create_app(
            Path(empty),
            Path(empty),
            agents_config=AgentsConfig(),
            recordings_config=RecordingsConfig(listen=()),
            notifications_config=NotificationsConfig(Path(empty) / "push.pem"),
        ).openapi()  # with every part's routes
    _, live = models_json_schema([(m, "serialization") for m in LIVE_MESSAGES], ref_template="#/components/schemas/{model}")
    schema["components"]["schemas"] |= live["$defs"]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(schema, indent=2) + "\n")
