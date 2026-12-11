"""What Pagefellow keeps that isn't content: the pages the person starred and the ones they opened
lately, what they shared with whom (`pagefellow.sharing` keeps those tables), what agents were asked in
comments (`pagefellow.agents`), up to when the person read each comment thread (the inbox), the devices
that get notifications (`pagefellow.notifications`), and where
pages that moved went (`forward`: an old address still opens the page).

In `<content>/.pagefellow/state.sqlite`, beside the pages but not in their history (a page view isn't a
version): every copy of the pages has its own, and dev and prod share one, as they share the
pages. So the schema only ever grows — a migration adds tables or columns, never changes or drops
them — and code that finds a newer schema than it knows just uses the parts it knows.

A page observer, like comments: starred and visited pages follow their page when it moves, and go
when it's deleted; a move is remembered, so the page's old address leads to it.
"""

import sqlite3
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from pagefellow.brand import SHORT_NAME

FOLDER = f".{SHORT_NAME}"
RECENT = 50  # visits kept
# Rows about a page: they follow it, and go with it.
PAGE_TABLES = ("starred", "visits", "guest_visits", "agent_runs", "thread_reads", "schedules")

# Append only: each entry is one migration, run once, in order (PRAGMA user_version counts them).
MIGRATIONS: list[list[str]] = [
    [
        "CREATE TABLE starred (path TEXT PRIMARY KEY, at TEXT NOT NULL)",
        "CREATE TABLE visits (path TEXT PRIMARY KEY, at TEXT NOT NULL)",
    ],
    # 2 and 3 made `samples` and `leases` for recording the machine's load all the time, taken out again
    # (2026-10-03): kept as empty steps so the numbers still match databases that ran them.
    [],
    [],
    [
        "DROP TABLE IF EXISTS samples",
        "DROP TABLE IF EXISTS leases",
    ],
    [
        # A space, folder ("" is the top) or page shared with people, and what guests may do there.
        "CREATE TABLE shares (kind TEXT NOT NULL, path TEXT NOT NULL, comments INTEGER NOT NULL, live TEXT,"
        " see_comments INTEGER NOT NULL, see_editors INTEGER NOT NULL, created TEXT NOT NULL, PRIMARY KEY (kind, path))",
        "CREATE TABLE share_people (kind TEXT NOT NULL, path TEXT NOT NULL, email TEXT NOT NULL, added TEXT NOT NULL,"
        " PRIMARY KEY (kind, path, email))",
        "CREATE TABLE guest_visits (email TEXT NOT NULL, path TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (email, path))",
    ],
    [
        # Guests may change the text (2026-10-21).
        "ALTER TABLE shares ADD COLUMN edit INTEGER NOT NULL DEFAULT 0",
    ],
    [
        # Where a page that was at `path` is now: its old address still opens it (2026-10-21).
        "CREATE TABLE moves (path TEXT PRIMARY KEY, now TEXT NOT NULL, at TEXT NOT NULL)",
    ],
    [
        # @agent in a comment (2026-12-06): each ask, run by an agent that answers in the thread
        # (`pagefellow.agents`); whether guests may ask, per share ('off', 'approve' or 'run').
        "CREATE TABLE agent_runs (id TEXT PRIMARY KEY, path TEXT NOT NULL, thread TEXT NOT NULL, comment TEXT NOT NULL,"
        " asker TEXT NOT NULL, guest INTEGER NOT NULL, status TEXT NOT NULL, activity TEXT NOT NULL DEFAULT '',"
        " session TEXT, created TEXT NOT NULL, started TEXT, finished TEXT)",
        "ALTER TABLE shares ADD COLUMN agent TEXT NOT NULL DEFAULT 'off'",
    ],
    [
        # Guests may add pages, and resolve the threads they started (2026-12-07).
        "ALTER TABLE shares ADD COLUMN add_pages INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE shares ADD COLUMN resolve INTEGER NOT NULL DEFAULT 0",
    ],
    [
        # An @agent follow-up whose conversation had gone cold, answered in a new one (2026-12-07).
        "ALTER TABLE agent_runs ADD COLUMN fresh INTEGER NOT NULL DEFAULT 0",
    ],
    [
        # What each @agent ask runs with (`claude --model`, `--effort`), and the person's defaults: for
        # their own asks and for guests' (`pagefellow.agents`, 2026-12-08).
        "ALTER TABLE agent_runs ADD COLUMN model TEXT",
        "ALTER TABLE agent_runs ADD COLUMN effort TEXT",
        "CREATE TABLE agent_defaults (who TEXT PRIMARY KEY, model TEXT NOT NULL, effort TEXT NOT NULL)",
    ],
    [
        # The inbox (2026-12-08): up to when the person read each comment thread (the newest comment
        # or run they saw), so what came after shows as new.
        "CREATE TABLE thread_reads (path TEXT NOT NULL, thread TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (path, thread))",
    ],
    [
        # Notifications (2026-12-11): the devices that get them, each a browser's subscription at its push
        # service (`pagefellow.notifications`).
        "CREATE TABLE push_devices (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, origin TEXT NOT NULL,"
        " added TEXT NOT NULL)",
    ],
    [
        # Scheduled tasks (2026-12-11): an ask of @agent that comes by itself, once or again and again, on a
        # page of its own (`pagefellow.agents.schedules`); and which task an ask was.
        "CREATE TABLE schedules (id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, path TEXT NOT NULL,"
        " cron TEXT, at TEXT, timezone TEXT NOT NULL, model TEXT, effort TEXT, paused INTEGER NOT NULL DEFAULT 0,"
        " created TEXT NOT NULL, made_by TEXT NOT NULL, next TEXT, last TEXT, last_run TEXT, note TEXT NOT NULL DEFAULT '')",
        "ALTER TABLE agent_runs ADD COLUMN schedule TEXT",
    ],
    [
        # A reply asking @agent while an ask on its branch is at work (2026-12-11): a message to that ask's
        # run (`pagefellow.agents.run.Steer`), passed on to its agent (`sent`), which takes it in at its next
        # step (`taken`) and may say what it'll do with it (`reply`: that comment).
        "CREATE TABLE agent_steers (comment TEXT PRIMARY KEY, run TEXT NOT NULL, created TEXT NOT NULL, sent TEXT, taken TEXT, reply TEXT)",
        "CREATE INDEX agent_steers_run ON agent_steers (run)",
    ],
    [
        # Agent teams (2026-12-11): in a folder the person made a team, an agent at work may ask helpers
        # (`lead`: the run that asked; `told`: when what came of it was passed on to that run, a message
        # on its input: `agent_steers.helper`). Each run has a key of its own to Pagefellow's MCP server
        # (`key`: its SHA-256), so a comment it writes is known to be its. A run the plan's usage limit
        # stopped waits for it to reset (`resumes`), then goes on from its own conversation (`carry_on`),
        # unless the person turned that off (`agent_options`).
        "ALTER TABLE agent_runs ADD COLUMN lead TEXT",
        "ALTER TABLE agent_runs ADD COLUMN told TEXT",
        "ALTER TABLE agent_runs ADD COLUMN key TEXT",
        "ALTER TABLE agent_runs ADD COLUMN resumes TEXT",
        "ALTER TABLE agent_runs ADD COLUMN carry_on INTEGER NOT NULL DEFAULT 0",
        "CREATE INDEX agent_runs_lead ON agent_runs (lead)",
        "ALTER TABLE agent_steers ADD COLUMN helper TEXT",
        "CREATE TABLE agent_teams (path TEXT PRIMARY KEY, created TEXT NOT NULL)",
        "CREATE TABLE agent_options (name TEXT PRIMARY KEY, value TEXT NOT NULL)",
    ],
]


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


class State:
    def __init__(self, root: Path):
        folder = root / FOLDER
        folder.mkdir(parents=True, exist_ok=True)
        ignore = folder / ".gitignore"
        if not ignore.exists():
            ignore.write_text("# Pagefellow's own state: not part of the pages' history.\n*\n")
        # Routes run in threads: one connection, used under the lock; dev and prod each have one.
        self._db = sqlite3.connect(folder / "state.sqlite", timeout=10, check_same_thread=False, isolation_level=None)
        self._db.execute("PRAGMA journal_mode = WAL")  # dev and prod read while the other writes
        self._lock = threading.Lock()
        self._migrate()

    def _migrate(self) -> None:
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")  # the other hub may be starting too
            try:
                (version,) = self._db.execute("PRAGMA user_version").fetchone()
                for number, statements in enumerate(MIGRATIONS[version:], version + 1):
                    for statement in statements:
                        self._db.execute(statement)
                    self._db.execute(f"PRAGMA user_version = {number}")
                self._db.execute("COMMIT")
            except BaseException:
                self._db.execute("ROLLBACK")
                raise

    def run(self, *statements: tuple[str, tuple]) -> None:
        """Runs statements in one transaction (for `pagefellow.sharing`, which keeps its tables here)."""
        self._run(*statements)

    def rows(self, sql: str, parameters: tuple = ()) -> list[tuple]:
        with self._lock:
            return self._db.execute(sql, parameters).fetchall()

    def _run(self, *statements: tuple[str, tuple]) -> None:
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                for sql, parameters in statements:
                    self._db.execute(sql, parameters)
                self._db.execute("COMMIT")
            except BaseException:
                self._db.execute("ROLLBACK")
                raise

    def _paths(self, sql: str) -> list[str]:
        with self._lock:
            return [path for (path,) in self._db.execute(sql)]

    # ---- Starred pages ----------------------------------------------------------------------

    def starred(self) -> list[str]:
        """Starred pages, in the order they were starred."""
        return self._paths("SELECT path FROM starred ORDER BY rowid")

    def star(self, page: str, starred: bool = True) -> None:
        if starred:
            self._run(("INSERT INTO starred (path, at) VALUES (?, ?) ON CONFLICT DO NOTHING", (page, _now())))
        else:
            self._run(("DELETE FROM starred WHERE path = ?", (page,)))

    # ---- Pages visited lately ---------------------------------------------------------------

    def recent(self) -> list[str]:
        """Pages opened lately, the latest first (a visit replaces the page's last one: a new row,
        so rows are in visiting order even within one clock tick)."""
        return self._paths("SELECT path FROM visits ORDER BY rowid DESC")

    def visited(self, page: str) -> None:
        self._run(
            ("INSERT OR REPLACE INTO visits (path, at) VALUES (?, ?)", (page, _now())),
            ("DELETE FROM visits WHERE path NOT IN (SELECT path FROM visits ORDER BY rowid DESC LIMIT ?)", (RECENT,)),
        )

    # ---- Threads read (the inbox) ---------------------------------------------------------------

    def reads(self) -> dict[tuple[str, str], str]:
        """(page, thread) → the time of the newest comment or run the person saw in it."""
        return {(path, thread): at for path, thread, at in self.rows("SELECT path, thread, at FROM thread_reads")}

    def read(self, page: str, thread: str, up_to: str | None) -> None:
        """The person read the thread up to `up_to` (an ISO 8601 time it showed); None: unread again."""
        if up_to is None:
            self._run(("DELETE FROM thread_reads WHERE path = ? AND thread = ?", (page, thread)))
        else:
            self._run(("INSERT OR REPLACE INTO thread_reads (path, thread, at) VALUES (?, ?, ?)", (page, thread, up_to)))

    # ---- Where pages went ---------------------------------------------------------------------

    def forward(self, path: str) -> str | None:
        """Where the page that was at `path` is now, if it moved (`PageStore` asks when nothing's there)."""
        found = self.rows("SELECT now FROM moves WHERE path = ?", (path,))
        return found[0][0] if found else None

    # ---- Following the pages (PageStore calls these as changes happen) ----------------------

    def saved(self, page: str, before: str, after: str) -> list[Path]:
        return []

    def moved(self, pages: list[str], moved: Callable[[str], str]) -> list[Path]:
        renames = [(after, before) for before in pages if (after := moved(before)) != before]
        # A page that got pages inside (`pages._make_room`): shared, it's shared with what's inside, as
        # sharing a page with pages inside is — the same share, of its folder.
        grown = [(before,) for after, before in renames if after == f"{before}/index"]
        page_tables = PAGE_TABLES
        self._run(
            *((f"UPDATE OR REPLACE {table} SET path = ? WHERE path = ?", rename) for rename in renames for table in page_tables),
            *(
                (f"UPDATE OR REPLACE {table} SET path = ? WHERE kind = 'page' AND path = ?", rename)
                for rename in renames
                if (rename[1],) not in grown
                for table in ("shares", "share_people")
            ),
            *(
                (f"UPDATE OR REPLACE {table} SET kind = 'folder' WHERE kind = 'page' AND path = ?", page)
                for page in grown
                for table in ("shares", "share_people")
            ),
            *self._folders_moved(moved),
            # Old addresses lead on: to where it is now, also from where it was before that.
            *(("UPDATE moves SET now = ? WHERE now = ?", rename) for rename in renames),
            *(
                ("INSERT OR REPLACE INTO moves (path, now, at) VALUES (?, ?, ?)", (before, after, _now()))
                for after, before in renames
                if after != f"{before}/index"  # got pages inside: the same address
            ),
            *(("DELETE FROM moves WHERE path = ?", (after,)) for after, _ in renames),  # a page is there now
            ("DELETE FROM moves WHERE path = now", ()),
        )
        return []  # not in the history

    def _folders_moved(self, moved: Callable[[str], str]) -> list[tuple[str, tuple]]:
        """Folder shares and agent teams follow their folder when it (or a folder it's in) moves: where would a path in it go?"""
        statements = []
        for (folder,) in self.rows("SELECT DISTINCT path FROM shares WHERE kind = 'folder' AND path != ''"):
            probe = f"{folder}/\0"
            if (after := moved(probe)) != probe and after.endswith("/\0"):
                statements += [
                    (f"UPDATE OR REPLACE {table} SET path = ? WHERE kind = 'folder' AND path = ?", (after[:-2], folder))
                    for table in ("shares", "share_people")
                ]
        for (folder,) in self.rows("SELECT path FROM agent_teams"):  # agent teams too (`pagefellow.agents.runs`)
            probe = f"{folder}/\0"
            if (after := moved(probe)) != probe and after.endswith("/\0"):
                statements.append(("UPDATE OR REPLACE agent_teams SET path = ? WHERE path = ?", (after[:-2], folder)))
        return statements

    def deleted(self, pages: list[str]) -> list[Path]:
        self._run(
            *((f"DELETE FROM {table} WHERE path = ?", (page,)) for page in pages for table in PAGE_TABLES),
            *((f"DELETE FROM {table} WHERE kind = 'page' AND path = ?", (page,)) for page in pages for table in ("shares", "share_people")),
            *(("DELETE FROM moves WHERE now = ?", (page,)) for page in pages),  # nowhere to lead to
        )
        return []
