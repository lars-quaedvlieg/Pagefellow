"""What a running @agent's unit is running now: what its shell commands run, with how long, how much
CPU and memory.

A shell command's output reaches the run's log only when it ends, so this is the one live view into
a long one: 0% CPU for minutes is waiting (the network, a lock), 100% is computing. The processes are
those of the run's systemd unit (`pagefellow-agent-<run>`), from its control group, shown as what they are
to the agent:

- each program a shell command started, with everything it started in turn (one row: six Chromium
  processes are one browser), its CPU and memory added up;
- a program left running by a command that has ended (`left`): it outlived its shell, so it's no
  longer the child of anything in the unit (a server started with `&`, say). One like that started
  while a command runs is that command's (Chromium detaches its helpers on purpose, say);
- not the agent itself, its MCP servers or the shells it runs commands in (`AgentProgram.is_shell`):
  always there.

And for a job the agent left running in the background: the end of the file its output goes to.
"""

import subprocess
import time
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

import psutil

CGROUPS = Path("/sys/fs/cgroup")
SAMPLE_SECONDS = 0.5  # CPU is measured over this long
SYSTEMD_SECONDS = 10  # for systemd to say where a unit's processes are
TAIL_LINES = 12
TAIL_BYTES = 16_000

Shell = Callable[[Sequence[str]], bool]  # whether a process (its command line) is a shell the agent runs a command in


@dataclass(frozen=True)
class Seen:
    """One process, as sampled."""

    pid: int
    parent: int
    args: list[str]
    started: float  # Unix time, s
    cpu: float  # % of one core, now
    memory: int  # resident, bytes


@dataclass(frozen=True)
class Process:
    """A program a command runs, with everything it started."""

    pid: int
    command: str  # its command line, shortened
    seconds: float  # how long it has been running
    cpu: float  # % of one core, now, added up over its processes
    memory: int  # resident, bytes, added up
    count: int = 1  # its processes: it and those it started
    left: bool = False  # left running by a command that has ended


def unit_state(unit: str) -> tuple[Path | None, int | None]:
    """The unit's control group and its main process (the agent), while it runs (the person's systemd)."""
    try:
        found = subprocess.run(
            ["systemctl", "--user", "show", "--property=ControlGroup", "--property=MainPID", unit],
            check=False,
            capture_output=True,
            text=True,
            timeout=SYSTEMD_SECONDS,
        )
    except (OSError, subprocess.TimeoutExpired):  # no systemd here (a hub that only notes asks), or it's too busy now
        return None, None
    values = dict(line.split("=", 1) for line in found.stdout.splitlines() if "=" in line)
    group, main = values.get("ControlGroup", "").strip(), values.get("MainPID", "").strip()
    return (CGROUPS / group.lstrip("/") if group else None), (int(main) if main.isdigit() and main != "0" else None)


def pids_in(group: Path) -> list[int]:
    pids: set[int] = set()
    for procs in [group / "cgroup.procs", *group.rglob("*/cgroup.procs")]:
        try:
            pids.update(int(line) for line in procs.read_text().split())
        except OSError:
            continue
    return sorted(pids)


def _command(args: list[str], limit: int = 160) -> str:
    if not args:
        return "?"
    line = " ".join([Path(args[0]).name, *args[1:]])
    return line if len(line) <= limit else line[: limit - 1] + "…"


def sample(pids: list[int], seconds: float = SAMPLE_SECONDS) -> list[Seen]:
    """The processes, with CPU measured over `seconds` (those gone meanwhile left out)."""
    alive = []
    for pid in pids:
        try:
            process = psutil.Process(pid)
            process.cpu_percent(None)  # starts the measurement
            alive.append(process)
        except psutil.Error:
            continue
    time.sleep(seconds)
    found = []
    for process in alive:
        try:
            with process.oneshot():
                found.append(
                    Seen(
                        process.pid,
                        process.ppid(),
                        process.cmdline(),
                        process.create_time(),
                        process.cpu_percent(None),
                        process.memory_info().rss,
                    )
                )
        except psutil.Error:
            continue
    return found


def programs(seen: list[Seen], main: int | None, now: float | None = None, *, is_shell: Shell) -> list[Process]:
    """What the agent's commands run (`main` is the agent's own process; `is_shell`: whether a process is
    one of the shells it runs them in): the newest first, then those left running by commands that have ended."""
    now = now or time.time()
    by_pid = {p.pid: p for p in seen}
    children: dict[int, list[int]] = defaultdict(list)
    for p in seen:
        children[p.parent].append(p.pid)
    if main not in by_pid:  # not told: the oldest one nothing in the unit started
        roots = [p for p in seen if p.parent not in by_pid]
        main = min(roots, key=lambda p: p.started).pid if roots else None
    shell = lambda pid: is_shell(by_pid[pid].args)

    found: list[tuple[int, bool]] = []  # (a program's first process, left running)
    joined: dict[int, list[int]] = defaultdict(list)  # a program: processes detached from it while it ran

    def runs(pid: int) -> list[int]:  # a shell: the programs it runs
        return [program for child in children[pid] for program in (runs(child) if shell(child) else [child])]

    commands = [(by_pid[c].started, runs(c)) for c in (children[main] if main is not None else []) if shell(c)]
    found.extend((program, False) for _, programs in commands for program in programs)
    for p in seen:  # MCP servers (the agent's other children) aren't its commands: not shown
        if p.parent in by_pid or p.pid == main:
            continue
        during = [programs for started, programs in commands if programs and started <= p.started + 0.5]
        if during:  # detached from a command still going on
            joined[max(during, key=lambda programs: by_pid[programs[0]].started)[0]].append(p.pid)
        else:  # outlived the command that started it
            found.extend((program, True) for program in (runs(p.pid) if shell(p.pid) else [p.pid]))

    def tree(pid: int) -> list[Seen]:
        return [by_pid[pid], *(q for child in [*children[pid], *joined[pid]] for q in tree(child))]

    shown = []
    for pid, left in found:
        every = tree(pid)
        first = by_pid[pid]
        shown.append(
            Process(
                pid,
                _command(first.args),
                max(0.0, now - first.started),
                sum(p.cpu for p in every),
                sum(p.memory for p in every),
                len(every),
                left,
            )
        )
    return sorted(shown, key=lambda p: (p.left, p.seconds))


def of_unit(unit: str, is_shell: Shell) -> list[Process]:
    group, main = unit_state(unit)
    return programs(sample(pids_in(group)), main, is_shell=is_shell) if group and group.exists() else []


def tail(file: Path) -> str | None:
    """The end of a background job's output file (one the program says is its own: `AgentProgram.job_output`)."""
    try:
        with file.open("rb") as f:
            size = f.seek(0, 2)
            f.seek(max(0, size - TAIL_BYTES))
            text = f.read().decode("utf-8", "replace")
    except OSError:  # gone since
        return None
    return "\n".join(text.splitlines()[-TAIL_LINES:])
