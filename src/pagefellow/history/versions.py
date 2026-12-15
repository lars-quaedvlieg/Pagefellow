"""A page's versions: what the content folder's history (`pagefellow.history`) has of it, newest first,
with what each change did — and going back to one, as a new change, so nothing is lost."""

from dataclasses import dataclass

from pagefellow.history import Author, History, Version
from pagefellow.pages import Page, PageStore


class VersionNotFound(LookupError):
    def __init__(self, page: str, version: str):
        super().__init__(f"'{page}' has no version '{version}'")


NOW = "now"  # the page as it is, while its latest changes wait to be recorded


@dataclass(frozen=True)
class Versions:
    versions: list[Version]
    pending: bool  # changed since the newest version: the history records after a minute of quiet


@dataclass(frozen=True)
class VersionText:
    content: str
    previous: str | None  # the version before it; None where the page began


def index_of(page: str, versions: list[Version], version: str) -> int:
    """Where `version` (a commit id, or its start) is in a page's versions."""
    at = next((i for i, v in enumerate(versions) if v.id.startswith(version) and version), None)
    if at is None:
        raise VersionNotFound(page, version)
    return at


class PageVersions:
    def __init__(self, store: PageStore):
        self.store = store

    @property
    def _history(self) -> History | None:
        return self.store.history

    def _of(self, page: str) -> tuple[Page, list[Version]]:
        current = self.store.get(page)
        return current, self._history.versions(f"{current.path}.md") if self._history else []

    def _text(self, version: Version) -> str:
        assert self._history
        return self._history.text_at(version.id, version.path) or ""

    def list(self, page: str) -> Versions:
        current, versions = self._of(page)
        recorded = self._text(versions[0]) if versions else None  # None: not in the history at all yet
        return Versions(versions, self._history is not None and recorded != current.content)

    def text(self, page: str, version: str, against: str | None = None) -> VersionText:
        """A version's text, and the one before it (to show what that change did) — or, with
        `against`, that version's text instead (to compare any two). `now`: the page as it is."""
        current, versions = self._of(page)

        def text_of(version: str) -> str:
            return current.content if version == NOW else self._text(versions[index_of(page, versions, version)])

        if against is not None:
            return VersionText(text_of(version), text_of(against))
        if version == NOW:
            return VersionText(current.content, self._text(versions[0]) if versions else None)
        at = index_of(page, versions, version)
        before = versions[at + 1] if at + 1 < len(versions) else None
        return VersionText(self._text(versions[at]), self._text(before) if before else None)

    def restore(self, page: str, version: str, *, by: Author | None = None) -> Page:
        """The page goes back to that version's text — a new change on top, so this is undoable too."""
        current, versions = self._of(page)
        chosen = next((v for v in versions if v.id.startswith(version) and version), None)
        if chosen is None:
            raise VersionNotFound(page, version)
        text = self._text(chosen)
        when = chosen.at.strftime("%-d %b %Y, %H:%M UTC")
        return self.store.update(current.path, lambda _: text, by=by, summary=f"Restore {current.path} to its version of {when}")
