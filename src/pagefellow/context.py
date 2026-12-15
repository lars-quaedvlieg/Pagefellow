"""What the /api routes work with: Pagefellow's stores and parts, made once by `app.create_app`."""

from dataclasses import dataclass

from pagefellow import schemas
from pagefellow.agents import Agents
from pagefellow.comments import CommentStore
from pagefellow.connectors import Connector
from pagefellow.connectors.live import LiveRuns
from pagefellow.events import ContentWatcher
from pagefellow.files import FileStore
from pagefellow.history import Author
from pagefellow.history.versions import PageVersions
from pagefellow.link_titles import LinkTitles
from pagefellow.notifications import Notifications
from pagefellow.pages import PageStore
from pagefellow.recordings import Recordings
from pagefellow.signin import SignIn
from pagefellow.sources import SourceLookup, SourceStore
from pagefellow.state import State


@dataclass(frozen=True)
class Context:
    """What the routes work with."""

    store: PageStore
    comments: CommentStore
    files: FileStore
    state: State
    versions: PageVersions
    me: Author  # who writes from the browser
    connectors: dict[str, Connector]
    live: LiveRuns
    watcher: ContentWatcher
    info: schemas.Info
    link_titles: LinkTitles
    signin: SignIn
    agents: Agents
    recordings: Recordings
    notifications: Notifications
    sources: SourceStore
    lookup: SourceLookup
