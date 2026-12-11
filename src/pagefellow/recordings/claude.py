"""Claude Code as what writes a recording up (`PAGEFELLOW_WRITE_UP`: the model): one question at a time, through
the `claude` program on this machine (the person's login), with nothing of theirs around it: no tools, no
instructions or servers of theirs, no session kept, in an empty folder."""

import asyncio
import json
import logging
import os
import tempfile
from collections.abc import Sequence
from pathlib import Path

from pydantic import BaseModel, ValidationError

from pagefellow.recordings.program import kill_all
from pagefellow.recordings.write_up import WriteUpFailed

log = logging.getLogger(__name__)

AT_ONCE = 2  # Claudes side by side (each takes some 300 MB of memory)
TIMEOUT = 300.0  # seconds for an answer
USER_BIN = Path.home() / ".local" / "bin"  # where `claude` is installed: a service's PATH may lack it


class ClaudeCode:
    """Claude Code, as it answers one question: with a model, what to do, and the shape of the answer."""

    name = "Claude"

    def __init__(self, command: Sequence[str], model: str):
        self.command: tuple[str, ...] = (*command, "-p", "--safe-mode", "--strict-mcp-config", "--tools", "", "--no-session-persistence")
        self.model = model
        self._free = asyncio.Semaphore(AT_ONCE)

    async def ask[Answer: BaseModel](self, instructions: str, prompt: str, shape: type[Answer]) -> Answer:
        async with self._free:
            with tempfile.TemporaryDirectory(prefix="pagefellow-write-up-") as nowhere:  # nothing of the person's around it
                said = await self._run(instructions, prompt, shape, nowhere)
        try:
            return shape.model_validate(json.loads(said)["structured_output"])
        except (ValueError, KeyError, TypeError, ValidationError):
            raise WriteUpFailed("Claude's answer wasn't what was asked for") from None

    async def _run(self, instructions: str, prompt: str, shape: type[BaseModel], where: str) -> bytes:
        schema = {**shape.model_json_schema(), "additionalProperties": False}
        try:
            process = await asyncio.create_subprocess_exec(
                *("nice", "-n", "10", *self.command, "--model", self.model, "--system-prompt", instructions),
                *("--output-format", "json", "--json-schema", json.dumps(schema)),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=where,
                env={**os.environ, "PATH": f"{USER_BIN}:{os.environ.get('PATH', '/usr/bin:/bin')}"},
                start_new_session=True,
            )
        except OSError as error:
            raise WriteUpFailed(f"Claude can't be started: {error}") from None
        try:
            async with asyncio.timeout(TIMEOUT):
                out, errors = await process.communicate(prompt.encode())
        except TimeoutError:
            raise WriteUpFailed("Claude took too long") from None
        finally:
            kill_all(process)
        if process.returncode:
            log.warning("claude stopped (%s): %s", process.returncode, (errors or out).decode(errors="replace")[-1000:])
            raise WriteUpFailed(problem_in(out) or f"Claude stopped ({process.returncode})")
        return out


def problem_in(out: bytes) -> str | None:
    """What Claude Code says went wrong ("You've hit your limit · resets 7pm"), if it's a line to read."""
    try:
        said = json.loads(out).get("result")
    except (ValueError, AttributeError):
        return None
    return said.strip() if isinstance(said, str) and said.strip() and len(said) < 200 and "\n" not in said.strip() else None
