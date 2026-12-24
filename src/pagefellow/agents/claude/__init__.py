"""Claude Code as the program an @agent ask runs (`PAGEFELLOW_AGENT_PROGRAM=claude`, the default): what it can
run with, how it's started, what its log says (`pagefellow.agents.claude.log`), what going on with one of its
conversations costs, and where it keeps what.

All Pagefellow knows of Claude Code is here: the rest of `pagefellow.agents` knows it as an `AgentProgram`.
It runs as the person's Claude Code does in a terminal (their login, their `~/.claude`), headless.
"""

import json
import os
import re
import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import get_args

from pagefellow.agents.claude import servers as mcp
from pagefellow.agents.claude.log import ClaudeLog
from pagefellow.agents.program import AgentProgram, Asker, Choice, Server
from pagefellow.agents.schemas import Effort

# ---- What it runs with (`--model`, `--effort`) ------------------------------------------------------

MODELS = {  # most capable first
    "claude-fable-5-2": "Fable 5.2",
    "claude-opus-5-6": "Opus 5.6",
    "claude-sonnet-5-5": "Sonnet 5.5",
    "claude-haiku-5-5": "Haiku 5.5",
}
EFFORTS: tuple[Effort, ...] = get_args(Effort)
# What asks run with unless the asker chooses, until the person sets their own (Settings → Agents): none of the
# person's MCP servers but Pagefellow's (the person's call, 2026-12-16: each costs tokens at every step of every
# ask, ~10k for all of theirs; they're switched on for an ask in its menu, or for all in Settings).
DEFAULTS: dict[Asker, Choice] = {
    "person": Choice("claude-opus-5-6", "xhigh", ()),
    "guest": Choice("claude-sonnet-5-5", "low", ()),
    "helper": Choice("claude-sonnet-5-5", "medium", ()),  # helpers: the agents an agent asks with @agent in its comments
}

# ---- A conversation's cache ----------------------------------------------------------------------------
# Claude Code keeps a conversation in Anthropic's prompt cache for an hour after its last use; going on
# after that writes all of it to the cache again.

COLD_AFTER = 58 * 60  # s: the hour, a little less to be safe
COLD_TOKENS = 50_000  # smaller conversations are cheap to cache again: they go on without asking
INPUT_PRICES = {  # $ per million input tokens; models no longer offered too, for conversations that ran on them
    "claude-fable-5-2": 8.0,
    "claude-opus-5-6": 4.0,
    "claude-opus-5-5": 4.0,
    "claude-sonnet-5-6": 2.0,
    "claude-sonnet-5-5": 2.0,
}
PROJECTS = Path.home() / ".claude/projects"  # its transcripts, <project>/<session>.jsonl

# ---- Where it keeps what ------------------------------------------------------------------------------

SHELLS = "/.claude/shell-snapshots/"  # in the command line of each shell it runs a command in
OUTPUTS = Path("/tmp")  # noqa: S108  # only read: where background jobs' output goes (/tmp/claude-<uid>/…/tasks/<id>.output)


@dataclass(frozen=True)
class ClaudeCode(AgentProgram):
    """Claude Code, headless (`claude -p`), with permission checks off: nobody is there to answer them. It
    takes messages as JSON on stdin while it works (`--input-format stream-json`): one sent mid-turn reaches
    it after its current step (the calls it's making end), and it says back each it takes in
    (`--replay-user-messages`, with the message's `uuid`)."""

    name = "Claude Code"
    models = MODELS
    efforts = EFFORTS
    defaults = DEFAULTS
    terminal = "cd ~ && claude --resume {session}"  # ~: where Pagefellow starts it (Claude Code finds conversations by folder)
    takes_messages = True

    def command(
        self,
        *,
        name: str,
        session: str,
        fork: str | None,
        choice: Choice | None,
        servers: dict[str, dict],
        instructions: str,
        offered: Sequence[Server] = (),
    ) -> list[str]:
        """Its messages on stdin (`message`), its log (a JSON object a line) on stdout. With `fork`, it goes on
        from that conversation as it is now, as a new one (`--fork-session`): the old one stays as it is. The
        person's MCP servers the choice doesn't name are left out, and with `read_only` the others' tools that
        don't only read (`servers.switched_off`)."""
        parts = ["claude", "-p", "--input-format", "stream-json", "--replay-user-messages", "--output-format", "stream-json"]
        parts += ["--verbose", "--name", name, "--session-id", session]
        if fork:
            parts += ["--resume", fork, "--fork-session"]
        if choice:
            parts += ["--model", choice.model, "--effort", choice.effort]
        parts += ["--dangerously-skip-permissions", "--mcp-config", json.dumps({"mcpServers": servers})]
        if choice and choice.servers is not None:
            parts += mcp.switched_off(choice.servers, offered, list(servers), choice.read_only)
        return [*parts, "--append-system-prompt", instructions]

    def servers(self) -> list[Server]:
        """Asks Claude Code (some seconds: `servers.ask`)."""
        status = mcp.ask()
        if status is None:
            raise RuntimeError("Claude Code didn't say which MCP servers there are")
        return mcp.servers_of(status)

    def progress(self) -> ClaudeLog:
        return ClaudeLog()

    def message(self, text: str, uuid: str) -> str:
        return json.dumps({"type": "user", "uuid": uuid, "message": {"role": "user", "content": text}}, ensure_ascii=False)

    def gone_cold(self, session: str, now: float | None = None) -> str | None:
        """Idle past the cache's hour, and big enough to matter."""
        file = self.transcript(session)
        if file is None:
            return None
        idle = (now or time.time()) - file.stat().st_mtime  # its last step, Pagefellow's or a terminal's
        if idle < COLD_AFTER:
            return None
        tokens, model = context_of(file)
        if tokens < COLD_TOKENS:
            return None
        price = next((usd for key, usd in INPUT_PRICES.items() if model.startswith(key)), None)
        cost = f" (about ${tokens * price * 2 / 1e6:.2f} at API prices)" if price else ""  # 1-hour cache writes: twice the input price
        again = f"going on writes its {tokens / 1000:.0f}k tokens to the cache again{cost}"
        return f"Last used {_ago(idle)} ago, so its cache has expired: {again}"

    def transcript(self, session: str) -> Path | None:
        """Wherever it ran (Claude Code keeps a folder for each working directory)."""
        if not re.fullmatch(r"[0-9a-zA-Z-]+", session):
            return None
        return next(iter(sorted(PROJECTS.glob(f"*/{session}.jsonl"))), None)

    def is_shell(self, args: Sequence[str]) -> bool:
        return SHELLS in " ".join(args)

    def job_output(self, file: str) -> Path | None:
        try:
            resolved = Path(file).resolve()
        except OSError:
            return None
        if not resolved.is_relative_to(OUTPUTS) or resolved.suffix != ".output" or not resolved.is_file():
            return None
        return resolved


def context_of(file: Path) -> tuple[int, str]:
    """How big the conversation is now (the tokens its last step sent) and its model, from the
    transcript's end."""
    with file.open("rb") as f:
        f.seek(max(0, f.seek(0, os.SEEK_END) - 512 * 1024))
        lines = f.read().decode("utf-8", "replace").splitlines()
    for line in reversed(lines):
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict) or entry.get("type") != "assistant" or entry.get("isSidechain"):
            continue
        message = entry.get("message")
        usage = message.get("usage") if isinstance(message, dict) else None
        if isinstance(message, dict) and isinstance(usage, dict):
            parts = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")
            return sum(int(usage.get(part) or 0) for part in parts), str(message.get("model") or "")
    return 0, ""


def _ago(seconds: float) -> str:
    minutes = int(seconds // 60)
    if minutes < 120:
        return f"{minutes} min"
    if minutes < 48 * 60:
        return f"{minutes // 60} h"
    return f"{minutes // (24 * 60)} days"
