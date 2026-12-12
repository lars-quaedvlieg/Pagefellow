"""What a notification says, and what a tap on it opens: the thread, in the inbox."""

import re
from dataclasses import dataclass
from urllib.parse import quote

from pagefellow.agents import AgentRun
from pagefellow.comments import Comment

TITLE_LIMIT = 80
BODY_LIMIT = 240  # a phone shows two lines or so, and more when it's opened; a message may be 4 KB in all


@dataclass(frozen=True)
class Message:
    title: str
    body: str
    url: str  # what a tap opens
    tag: str  # one notification per thread: a newer one takes the older one's place
    always: bool = False  # shown even while the app is on screen there (a test from Settings)


def plain(markdown: str, limit: int) -> str:
    """Markdown as one short line of plain text, as the inbox shows it (`excerpt` in `web/src/inbox/inbox.ts`)."""
    text = re.sub(r"```[\s\S]*?(```|$)", " ", markdown)
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"(^#+\s+|^>\s?|^[-*]\s+|^\d+\.\s+)", "", text, flags=re.MULTILINE)
    text = re.sub(r"\*|__|`", "", text)  # emphasis and code marks (math stays as written)
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def inbox_url(page: str, thread: str) -> str:
    """The thread open in the inbox (`inboxPath` in `web/src/inbox/inbox.ts`)."""
    return "/" + quote(f".inbox/{thread}/{page}")


def _about(title: str, page: str, thread: str, body: str) -> Message:
    return Message(plain(title, TITLE_LIMIT), plain(body, BODY_LIMIT), inbox_url(page, thread), f"{page}#{thread}")


def of_comment(title: str, page: str, thread: str, comment: Comment) -> Message:
    """An agent's or a guest's comment, under the page's title: who, and the start of what they wrote."""
    return _about(title, page, thread, f"{comment.author.name}: {comment.body}")


def of_waiting(title: str, page: str, thread: str, ask: Comment) -> Message:
    """An ask of @agent made for the person (heard in a recording), waiting for their OK: what it asks."""
    return _about(title, page, thread, "Waiting for your OK: " + re.sub(r"@agent\b[,:]?\s*", "", ask.body, count=1))


def of_failed(title: str, page: str, thread: str, run: AgentRun) -> Message:
    """An ask of @agent that failed, and why."""
    return _about(title, page, thread, f"The agent couldn't answer: {run.activity}" if run.activity else "The agent couldn't answer")
