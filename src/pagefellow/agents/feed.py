"""Feeds an agent its input as it grows: what Pagefellow appends to a run's input file goes on to the agent,
until an empty line ends it. For a program that takes messages while it works (`AgentProgram.takes_messages`).

Run in the agent's systemd unit as `python -I -S feed.py <input file> -- <command…>`: it becomes the agent
(`exec`), so the unit's main process is the agent as before (`pagefellow.agents.processes`), with a child that
feeds it. The file is followed, not a pipe Pagefellow holds: a run outlives Pagefellow (a deploy restarts it),
and goes on taking messages after.

Only the standard library, and nothing of Pagefellow's: it's run by its path, apart from the package.
"""

import os
import sys
import time

POLL_SECONDS = 0.3  # how often to look for more in the file


def feed(file: str, into: int, agent: int) -> None:
    """Passes on the file's whole lines, as they come, to `into` (the agent's input), until an empty line, or
    until the agent is gone (`agent`: its process, this one's parent)."""
    offset = 0
    with open(file, "rb") as source:  # noqa: PTH123 (kept to the standard library's basics)
        while True:
            source.seek(offset)
            chunk = source.read()
            whole = chunk[: chunk.rfind(b"\n") + 1]
            for line in whole.splitlines(keepends=True):
                if not line.strip():  # the end of its input
                    return
                os.write(into, line)
            offset += len(whole)
            if not whole:
                if os.getppid() != agent:  # it has ended: nothing will read this
                    return
                time.sleep(POLL_SECONDS)


def main(argv: list[str]) -> None:
    if len(argv) < 4 or argv[2] != "--":
        sys.exit("usage: feed.py <input file> -- <command…>")
    file, command = argv[1], argv[3:]
    read, write = os.pipe()
    agent = os.getpid()
    if os.fork() == 0:
        os.close(read)
        try:
            feed(file, write, agent)
        except (BrokenPipeError, OSError):
            pass  # the agent stopped reading: it has ended
        finally:
            os.close(write)  # the agent's input ends here
            os._exit(0)
    os.close(write)
    os.dup2(read, 0)
    os.close(read)
    os.execvp(command[0], command)  # noqa: S606 (the agent's own command line, as Pagefellow made it: no shell)


if __name__ == "__main__":
    main(sys.argv)
