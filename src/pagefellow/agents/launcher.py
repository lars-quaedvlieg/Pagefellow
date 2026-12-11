"""Where agents run: each in a systemd unit of its own, which outlives Pagefellow.

They run side by side, all in one slice whose memory ceiling they share (deploy/pagefellow-agents.slice): past
it the kernel stops one of them, never Pagefellow, the tunnel or SSH. (Only once the kernel has its memory
controller: Raspberry Pi OS boots with `cgroup_disable=memory` unless cmdline.txt says otherwise.) The
slice's file is optional: systemd makes a slice that has none by itself, with no limits (systemd.slice(5);
`systemctl --user show <any>.slice` says `LoadState=loaded` without a file), so runs start all the same.
"""

import logging
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Protocol

from pagefellow.agents import feed
from pagefellow.agents.run import Run
from pagefellow.brand import SHORT_NAME

SLICE = f"{SHORT_NAME}-agents.slice"
USER_BIN = ".local/bin"  # in the home folder: where a person's own programs go (systemd's file-hierarchy(7)), `claude` and `uv` among them
SYSTEMD_SECONDS = 30  # for systemd to start a unit, or to say whether one runs (it may be slow when memory is short)


class Launcher(Protocol):
    """Starts agents somewhere that outlives Pagefellow, and says whether one is still going.

    An agent reads its input from `prompt`; with `follow`, as the file grows: Pagefellow appends a message to
    it while the agent works, and an empty line ends its input (`pagefellow.agents.feed`)."""

    def start(self, run: Run, command: list[str], cwd: Path, prompt: Path, log: Path, *, follow: bool = False) -> None: ...
    def stop(self, run: Run) -> None: ...
    def active(self, run: Run) -> bool: ...


class LaunchFailed(Exception):
    pass


class SystemdLauncher:
    """Each run a transient unit of the person's systemd (`systemd-run --user`) in the agents' slice: its
    own process tree, lower priority than Pagefellow; stdin from the prompt file (followed as it grows, by
    `feed.py` in front of the agent), stdout to the log."""

    def __init__(self, home: Path | None = None):
        self.home = home or Path.home()

    def unavailable(self) -> str | None:
        """Why runs can't start here, if they can't: no systemd, or no user manager to ask (said at start, not at the first ask)."""
        if missing := [name for name in ("systemd-run", "systemctl") if shutil.which(name) is None]:
            return f"this machine has no {' or '.join(missing)} (Linux with systemd has them)"
        try:
            manager = ["systemctl", "--user", "show", "--property=Version"]
            asked = subprocess.run(manager, check=False, capture_output=True, text=True, timeout=SYSTEMD_SECONDS)
        except subprocess.TimeoutExpired:
            return "the person's systemd (`systemctl --user`) didn't answer"
        if asked.returncode:
            said = (asked.stderr.strip().splitlines() or ["no answer"])[-1]
            return f"the person's systemd doesn't answer (`systemctl --user`: {said}): a login, or `loginctl enable-linger`, starts it"
        return None

    def environment(self) -> dict[str, str]:
        # The user manager's PATH lacks ~/.local/bin (claude, uv, …): what an agent's shell expects.
        own = os.environ.get("PATH", "")
        path = ":".join(dict.fromkeys([str(self.home / USER_BIN), *own.split(":"), "/usr/local/bin", "/usr/bin", "/bin"]))
        return {"PATH": path.strip(":"), "LANG": os.environ.get("LANG", "C.UTF-8"), "HOME": str(self.home)}

    def start(self, run: Run, command: list[str], cwd: Path, prompt: Path, log: Path, *, follow: bool = False) -> None:
        env = self.environment()
        program = shutil.which(command[0], path=env["PATH"]) or command[0]
        # Followed: the feeder becomes the agent (so the unit's main process is the agent), feeding it from a child.
        # By its path, with this Python and none of its packages (-I -S): it needs only the standard library.
        front = [sys.executable, "-I", "-S", feed.__file__, str(prompt), "--"] if follow else []
        stdin = "null" if follow else f"file:{prompt}"
        try:
            subprocess.run(
                [
                    "systemd-run",
                    "--user",
                    "--quiet",
                    "--collect",
                    f"--unit={run.unit}",
                    f"--slice={SLICE}",
                    f"--working-directory={cwd}",
                    "--property=Nice=10",
                    f"--property=StandardInput={stdin}",
                    f"--property=StandardOutput=file:{log}",
                    f"--property=StandardError=file:{log.with_suffix('.err')}",
                    *(f"--setenv={key}={value}" for key, value in env.items()),
                    "--",
                    *front,
                    program,
                    *command[1:],
                ],
                check=True,
                capture_output=True,
                text=True,
                timeout=SYSTEMD_SECONDS,
            )
        except subprocess.CalledProcessError as error:  # what systemd said, not the whole command line
            raise LaunchFailed(f"systemd-run: {(error.stderr.strip().splitlines() or [f'exit {error.returncode}'])[-1]}") from None
        except subprocess.TimeoutExpired:
            # It may have started all the same: the run is followed, and fails if its unit isn't there.
            logging.getLogger(__name__).warning("systemd-run took over %d s to start %s", SYSTEMD_SECONDS, run.unit)

    def stop(self, run: Run) -> None:
        # Not waiting for it to stop (systemd gives it 90 s before it kills it): the run's follower sees it end.
        try:
            subprocess.run(
                ["systemctl", "--user", "stop", "--no-block", run.unit], check=False, capture_output=True, timeout=SYSTEMD_SECONDS
            )
        except subprocess.TimeoutExpired:
            logging.getLogger(__name__).warning("systemd didn't take the stop of %s within %d s", run.unit, SYSTEMD_SECONDS)

    def active(self, run: Run) -> bool:
        try:
            state = subprocess.run(
                ["systemctl", "--user", "is-active", run.unit], check=False, capture_output=True, text=True, timeout=SYSTEMD_SECONDS
            )
        except subprocess.TimeoutExpired:
            return True  # systemd is too busy to say (memory short, say): asked again soon; taken for over, the run would fail
        return state.stdout.strip() in ("active", "activating", "deactivating", "reloading")
