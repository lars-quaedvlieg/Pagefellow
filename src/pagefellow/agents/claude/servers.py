"""The person's MCP servers as Claude Code knows them: what an ask can be given besides Pagefellow's
(`ClaudeCode.servers`), and how an ask is started with only some of them (`switched_off`).

**Listing them**: Claude Code says without a conversation or a model. Started headless in the home folder
(where asks run) and asked for its MCP status (`mcp_status`, the control request Claude's Agent SDK uses), it
lists every server a session there would get, with its state: the person's own (`claude mcp add`) and the
connectors of their claude.ai account. That takes some seconds and starts each server once, so Pagefellow
asks every few hours and keeps the answer (`pagefellow.agents.worker`). Only a server's name, where it's set
up and its state are kept: never its settings, which can hold keys.

**Leaving them out** (measured 2026-12-16, a one-line ask, Sonnet 5.5: 38.6k tokens of prompt with all of the
person's servers, 28.4k with Pagefellow's alone). An ask that gets none of them (the default) is started with
only the servers on its command line (`--strict-mcp-config`; Pagefellow's own is there, `--mcp-config`): that
needs no list, so a server added since the last one, or a listing that failed, gives it nothing more. An ask
that gets some has the others' tools denied (`--disallowedTools mcp__<server>`), which takes them out of what
the model is told, and claude.ai's connectors, when it gets none of them, not connected at all
(`ENABLE_CLAUDEAI_MCP_SERVERS=false`, through `--settings`), which also leaves out their instructions (~2k
tokens that denied tools leave behind; 28.7k with every one switched off this way). A conversation can go on
with another set (`--resume`): what changes is told to it as it goes, and its cache is kept (measured: adding
every server kept the 29.5k already cached and added 9.4k; taking one away, 0.2k).
**Alternative:** `--strict-mcp-config` with the chosen servers too. **Why not:** it drops every claude.ai
connector, chosen or not, and the person's own servers would have to be copied onto the command line, keys too.
"""

import contextlib
import json
import os
import queue
import re
import subprocess
import threading
import time
from collections.abc import Sequence
from pathlib import Path

from pagefellow.agents.program import Server

CLAUDE_AI = "claude.ai"  # where claude.ai's connectors are set up (`Server.where`)
ASK_SECONDS = 60  # for Claude Code to start and say where every server stands
WHERE = {"claudeai": CLAUDE_AI, "user": "this machine", "local": "this machine", "project": "this machine", "dynamic": "Claude Code"}
NOT_CLAUDE_AI = {"env": {"ENABLE_CLAUDEAI_MCP_SERVERS": "false"}}  # its setting that leaves claude.ai's connectors out


def tools_of(server: str) -> str:
    """The rule that names all of a server's tools, as Claude Code names them: `mcp__claude_ai_Gmail` for
    "claude.ai Gmail" (each tool is `mcp__<server>__<tool>`)."""
    return "mcp__" + re.sub(r"[^A-Za-z0-9_-]", "_", server)


def switched_off(chosen: Sequence[str], offered: Sequence[Server], own: Sequence[str]) -> list[str]:
    """What leaves out the person's servers an ask wasn't given: `chosen`, those it gets; `offered`, all of them as
    Claude Code last listed them; `own`, Pagefellow's, which it always gets (on the command line). With none
    chosen, every server not on the command line is left out; with some, those listed and not chosen (none
    listed yet: nothing is left out)."""
    if not chosen:
        return ["--strict-mcp-config"]
    if not offered:
        return []
    off = [s.name for s in offered if s.name not in chosen and s.name not in own]
    parts = ["--disallowedTools", ",".join(tools_of(name) for name in off)] if off else []
    if not any(s.where == CLAUDE_AI and s.name in chosen for s in offered):
        parts += ["--settings", json.dumps(NOT_CLAUDE_AI)]
    return parts


def servers_of(status: list[dict]) -> list[Server]:
    """The servers in Claude Code's MCP status, as Pagefellow keeps them (no settings)."""
    found = []
    for server in status:
        name = str(server.get("name") or "")
        if not name:
            continue
        where = WHERE.get(str(server.get("scope") or ""), str(server.get("scope") or ""))
        label = name.removeprefix("claude.ai ") if where == CLAUDE_AI else name
        found.append(Server(name=name, label=label, where=where, status=str(server.get("status") or "")))
    return found


def ask(home: Path | None = None) -> list[dict] | None:
    """Claude Code's MCP status, without a conversation: every server a session in the home folder gets, and its
    state; None if it couldn't say. Some seconds: it starts every server, and waits for those still connecting."""
    home = home or Path.home()
    # As an agent's: Pagefellow's own PATH may lack ~/.local/bin, where claude (and node, for stdio servers) are.
    path = ":".join(dict.fromkeys([str(home / ".local/bin"), *os.environ.get("PATH", "").split(":"), "/usr/local/bin", "/usr/bin", "/bin"]))
    command = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence"]
    try:
        process = subprocess.Popen(
            command,
            cwd=home,
            env={**os.environ, "PATH": path.strip(":")},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
    except OSError:
        return None
    stdin, stdout = process.stdin, process.stdout
    if stdin is None or stdout is None:  # never, with PIPE for both
        process.kill()
        return None
    lines: queue.Queue[str | None] = queue.Queue()

    def read() -> None:
        for line in stdout:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=read, daemon=True).start()
    deadline = time.monotonic() + ASK_SECONDS

    def send(request: str, subtype: str) -> None:
        stdin.write(json.dumps({"type": "control_request", "request_id": request, "request": {"subtype": subtype}}) + "\n")
        stdin.flush()

    def answer(request: str) -> dict | None:
        while (left := deadline - time.monotonic()) > 0:
            try:
                line = lines.get(timeout=left)
            except queue.Empty:
                return None
            if line is None:
                return None
            try:
                said = json.loads(line)
            except ValueError:
                continue
            if not isinstance(said, dict):
                continue
            response = said.get("response") or {}
            if said.get("type") == "control_response" and response.get("request_id") == request:
                return response.get("response") or {}
        return None

    servers: list[dict] | None = None
    try:
        send("init", "initialize")
        if answer("init") is None:
            return None
        for attempt in range(ASK_SECONDS):
            send(f"status-{attempt}", "mcp_status")
            found = answer(f"status-{attempt}")
            if found is None:
                break
            servers = [s for s in found.get("mcpServers") or [] if isinstance(s, dict)]
            if not any(s.get("status") == "pending" for s in servers):
                break
            time.sleep(1)
    except OSError:  # it ended meanwhile
        pass
    finally:
        with contextlib.suppress(OSError):
            stdin.close()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
    return servers
