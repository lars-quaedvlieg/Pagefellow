"""Git: a repository's branch, sync state and latest commits.

Reads the repository with libgit2 (pygit2): no git commands run, so nothing in
a repository's config or hooks can execute.
"""

import re
from datetime import UTC, datetime

import pygit2
from pydantic import Field

from pagefellow.connectors import ConnectorConfig, ConnectorError, connector, project_path
from pagefellow.views import Badge, Cell, Column, Facts, Link, Panel, Table, Time


class GitConfig(ConnectorConfig):
    repo: str
    """A folder in the projects folder (`projects_root`), e.g. pagefellow."""
    commits: int = Field(5, ge=0, le=50)
    """How many of the latest commits to list."""


def open_repo(folder: str) -> pygit2.Repository:
    path = project_path(folder, "repo")
    try:
        return pygit2.Repository(str(path))
    except pygit2.GitError as error:
        raise ConnectorError(f"No git repository at {path}") from error


def web_url(repo: pygit2.Repository) -> str | None:
    """https://github.com/<owner>/<name> for a GitHub `origin`, so commits can link there."""
    try:
        url = repo.remotes["origin"].url or ""
    except KeyError:
        return None
    match = re.match(r"^(?:https://github\.com/|git@github\.com:)([\w.-]+/[\w.-]+?)(?:\.git)?/?$", url)
    return f"https://github.com/{match.group(1)}" if match else None


def sync_state(repo: pygit2.Repository) -> Cell:
    if repo.head_is_detached:
        return Badge(text="detached HEAD", status="warning")
    branch = repo.branches.local[repo.head.shorthand]
    upstream = branch.upstream
    if upstream is None:
        return Badge(text="no upstream", status="unknown")
    ahead, behind = repo.ahead_behind(branch.target, upstream.target)
    if not ahead and not behind:
        return Badge(text=f"in sync with {upstream.shorthand}", status="good")
    parts = [f"{ahead} to push" if ahead else "", f"{behind} to pull" if behind else ""]
    return Badge(text=f"{', '.join(p for p in parts if p)} ({upstream.shorthand})", status="warning")


def changes(repo: pygit2.Repository) -> Cell:
    changed = [path for path, flags in repo.status().items() if not flags & pygit2.enums.FileStatus.IGNORED]
    if not changed:
        return Badge(text="clean", status="good")
    return Badge(text=f"{len(changed)} changed file{'s' if len(changed) != 1 else ''}", status="warning")


@connector("git", title="Git repository", refresh=30)
def git(config: GitConfig) -> Panel:
    """A repository's branch, whether it's pushed, and its latest commits."""
    repo = open_repo(config.repo)
    if repo.head_is_unborn:
        return Panel(title=config.repo, views=[Facts(items=[("Branch", "no commits yet")])])

    branch = repo.head.shorthand if not repo.head_is_detached else str(repo.head.target)[:7]
    facts = Facts(items=[("Branch", branch), ("Remote", sync_state(repo)), ("Working tree", changes(repo))])

    web = web_url(repo)
    rows = []
    for commit in repo.walk(repo.head.target):
        if len(rows) >= config.commits:
            break
        short = str(commit.id)[:7]
        rows.append(
            {
                "commit": Link(text=short, href=f"{web}/commit/{commit.id}") if web else short,
                "message": commit.message.split("\n", 1)[0],
                "author": commit.author.name,
                "when": Time(at=datetime.fromtimestamp(commit.commit_time, UTC)),
            }
        )
    commits = Table(
        columns=[
            Column(key="commit", label="Commit"),
            Column(key="message", label="Message"),
            Column(key="author", label="Author"),
            Column(key="when", label="When"),
        ],
        rows=rows,
    )
    return Panel(title=config.repo, views=[facts, commits] if config.commits else [facts])
