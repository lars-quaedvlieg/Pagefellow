"""The person's MCP servers as Claude Code knows them: what an ask can be given besides Pagefellow's
(`ClaudeCode.servers`), and how an ask is started with only some of them (`switched_off`).

**Listing them**: Claude Code says without a conversation or a model. Started headless in the home folder
(where asks run) and asked for its MCP status (`mcp_status`, the control request Claude's Agent SDK uses), it
lists every server a session there would get, with its state: the person's own (`claude mcp add`) and the
connectors of their claude.ai account. That takes some seconds and starts each server once, so Pagefellow
asks every few hours and keeps the answer (`pagefellow.agents.worker`). Only a server's name, where it's set
up, its state, its tools' names and the machine it runs on are kept: never its settings, which can hold keys.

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

**Only reading** (`Choice.read_only`): of the servers it gets, an ask may use only the tools their server says read
(MCP's `readOnlyHint`, in the same status). The others are denied by name, which takes them out of what the model
is told; and a hook refuses every MCP tool but the known reading ones and Pagefellow's own (`only_reading`), so a
tool a server added since the last listing, or a server whose tools aren't known, is refused too. Both hold for the
helpers Claude Code starts itself (tested on 2.1.358, with permission checks off, as asks run). What it doesn't do is
lock the agent in: it still has a shell on the person's machine. It keeps it from sending or deleting with those
servers by mistake, or because a mail it read told it to.
**Alternative:** only deny the others by name. **Why not:** a tool added since the last listing would be allowed.

**On another machine**: a server that needs what's only there (a program with a window, a graphics card) is added with
SSH as its command (`claude mcp add clo3d -- ssh laptop …`), and Claude Code talks to it through that. The command
says which machine (`machine_of`), the one thing kept of a server's settings. With that machine off the server can't
connect: its state is then "offline", and the person and the agent are told where it runs. How to add one: the main
`README.md`, "Agents in comments".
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
from urllib.parse import urlsplit

from pagefellow.agents.program import Server

CLAUDE_AI = "claude.ai"  # where claude.ai's connectors are set up (`Server.where`)
ASK_SECONDS = 60  # for Claude Code to start and say where every server stands
WHERE = {"claudeai": CLAUDE_AI, "user": "this machine", "local": "this machine", "project": "this machine", "dynamic": "Claude Code"}
NOT_CLAUDE_AI = {"env": {"ENABLE_CLAUDEAI_MCP_SERVERS": "false"}}  # its setting that leaves claude.ai's connectors out
ONLY_READS = "Refused: this ask may only read with MCP servers, and this tool is not known to only read."  # no quotes: it goes in a command


def tools_of(server: str) -> str:
    """The rule that names all of a server's tools, as Claude Code names them: `mcp__claude_ai_Gmail` for
    "claude.ai Gmail" (each tool is `mcp__<server>__<tool>`)."""
    return "mcp__" + re.sub(r"[^A-Za-z0-9_-]", "_", server)


def tool_of(server: str, tool: str) -> str:
    return f"{tools_of(server)}__" + re.sub(r"[^A-Za-z0-9_-]", "_", tool)


def switched_off(chosen: Sequence[str], offered: Sequence[Server], own: Sequence[str], read_only: bool = False) -> list[str]:
    """What leaves out the person's servers an ask wasn't given: `chosen`, those it gets; `offered`, all of them as
    Claude Code last listed them; `own`, Pagefellow's, which it always gets (on the command line). With none
    chosen, every server not on the command line is left out; with some, those listed and not chosen (none
    listed yet: nothing is left out). `read_only`: of those it gets, also every tool not known to read (none
    listed yet: nothing is known to, so every server is left out)."""
    if not chosen or (read_only and not offered):
        return ["--strict-mcp-config"]
    if not offered:
        return []
    given = [s for s in offered if s.name in chosen and s.name not in own]
    denied = [tools_of(s.name) for s in offered if s.name not in chosen and s.name not in own]
    settings: dict[str, dict] = {}
    if not any(s.where == CLAUDE_AI for s in given):
        settings |= NOT_CLAUDE_AI
    if read_only:
        denied += [tool_of(s.name, tool) for s in given for tool in s.others]
        settings |= only_reading([tool_of(s.name, tool) for s in given for tool in s.reads], own)
    parts = ["--disallowedTools", ",".join(denied)] if denied else []
    return [*parts, "--settings", json.dumps(settings)] if settings else parts


def only_reading(reads: Sequence[str], own: Sequence[str]) -> dict[str, dict]:
    """The setting that refuses every MCP tool but `reads` and those of Pagefellow's own servers: a hook before each
    call, whose matcher (a regular expression on the tool's name) leaves those out."""
    allowed = "|".join(name.removeprefix("mcp__") for name in [*(tool_of(server, "") + ".*" for server in own), *reads])
    refuse = {"type": "command", "command": f"echo '{ONLY_READS}' >&2; exit 2"}  # 2: refused, with this said to the agent
    return {"hooks": {"PreToolUse": [{"matcher": f"^mcp__(?!(?:{allowed})$)", "hooks": [refuse]}]}}


OFFLINE = "offline"  # the state of a server whose machine doesn't answer (`Server.status`)
REACH_SECONDS = 5  # for that machine to answer
SSH_WITH_VALUE = frozenset("BbcDEeFIiJLlmOoPpQRSWw")  # ssh's options that take a value (its manual page, OpenSSH 10)


def way_to(config: dict) -> list[str]:
    """The SSH command that starts a server, as far as the machine: `ssh -T me@laptop` of `ssh -T me@laptop mcp` ([]: it
    isn't started over SSH)."""
    command = [str(word) for word in (config.get("command") or "", *(config.get("args") or []))]
    if Path(command[0]).name not in ("ssh", "ssh.exe"):
        return []
    at = 1
    while at < len(command) and command[at].startswith("-"):
        # Options may be joined, and the last one's value be a word of its own: `-Tp 2222`, `-p2222`, `-oBatchMode=yes`.
        word = command[at]
        first = next((n for n, letter in enumerate(word[1:], 1) if letter in SSH_WITH_VALUE), None)
        at += 2 if first == len(word) - 1 else 1
    return command[: at + 1] if at < len(command) else []


def machine_of(config: dict) -> str:
    """The machine a server's command runs it on, if it's started over SSH: "laptop" for `ssh -T me@laptop mcp` ("": it isn't)."""
    host = (way_to(config) or [""])[-1]
    return (urlsplit(host).hostname or "") if host.startswith("ssh://") else host.rpartition("@")[2]


def reached(way: Sequence[str]) -> bool:
    """Whether the machine at the end of an SSH command (`way_to`) answers."""
    ssh, *rest = way
    command = [ssh, "-oBatchMode=yes", f"-oConnectTimeout={REACH_SECONDS}", *rest, "exit"]
    try:
        done = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=2 * REACH_SECONDS, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return done.returncode != 255  # ssh's own: it couldn't connect


def servers_of(status: list[dict]) -> list[Server]:
    """The servers in Claude Code's MCP status, as Pagefellow keeps them (no settings). To Claude Code one on a machine that's
    off just "failed", as one that's broken: whether its machine answers is asked here (`OFFLINE`)."""
    found = []
    answers: dict[tuple[str, ...], bool] = {}  # each way to a machine is tried once
    for server in status:
        name = str(server.get("name") or "")
        if not name:
            continue
        where = WHERE.get(str(server.get("scope") or ""), str(server.get("scope") or ""))
        label = name.removeprefix("claude.ai ") if where == CLAUDE_AI else name
        tools = [tool for tool in server.get("tools") or [] if isinstance(tool, dict) and tool.get("name")]
        reads = tuple(str(tool["name"]) for tool in tools if (tool.get("annotations") or {}).get("readOnly") is True)
        others = tuple(str(tool["name"]) for tool in tools if str(tool["name"]) not in reads)
        state, way = str(server.get("status") or ""), tuple(way_to(server.get("config") or {}))
        if way and state == "failed":
            if way not in answers:
                answers[way] = reached(way)
            state = state if answers[way] else OFFLINE
        found.append(Server(name, label, where, state, reads, others, machine_of(server.get("config") or {})))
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
