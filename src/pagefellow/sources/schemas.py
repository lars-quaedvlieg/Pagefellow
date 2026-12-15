"""Sources as the routes send and take them (`pagefellow.sources.routes`), in CSL-JSON's own names."""

from typing import Literal

from pydantic import BaseModel, Field

SourceType = Literal[
    "article-journal",
    "paper-conference",
    "article",
    "book",
    "chapter",
    "report",
    "thesis",
    "webpage",
    "post-weblog",
    "software",
    "dataset",
    "motion_picture",
]


class Name(BaseModel):
    family: str | None = None
    given: str | None = None
    literal: str | None = None  # an organisation's name, or a name that doesn't split


class Issued(BaseModel):
    date_parts: list[list[int]] | None = Field(None, alias="date-parts")  # [[year, month?, day?]]
    literal: str | None = None

    model_config = {"populate_by_name": True, "serialize_by_alias": True}


class Source(BaseModel):
    """A paper, book or web page, as CSL-JSON writes it (Pandoc and Zotero read the library as it is)."""

    id: str = ""  # its key: pages cite it as [@id]; made when it's added
    type: SourceType = "article"
    title: str
    author: list[Name] = []
    issued: Issued | None = None
    container_title: str | None = Field(None, alias="container-title")  # the journal, conference or site
    publisher: str | None = None
    volume: str | None = None
    issue: str | None = None
    page: str | None = None
    DOI: str | None = None
    URL: str | None = None
    abstract: str | None = None
    note: str | None = None

    model_config = {"populate_by_name": True, "serialize_by_alias": True}


class Library(BaseModel):
    sources: list[Source]  # by key
    cited: dict[str, list[str]]  # key → the pages citing it, in tree order (keys no source has too)


class SourceLookup(BaseModel):
    identifier: str  # a DOI, an arXiv link or id, or a web address


class FoundSource(BaseModel):
    source: Source  # not in the library yet
    existing: str | None = None  # the key it's in the library as already, if it is
