"""How a hub works with agents, from its environment. Not at all, unless it's told to:

- `PAGEFELLOW_AGENTS` — not set: no agents. `run`: comments can ask `@agent`, and this hub runs what they ask
  (as the person, with everything they can do on this machine; each in a systemd user service, so on
  Linux with systemd). `note`: comments can ask, and another hub on the same state runs it
  (`PAGEFELLOW_STATE`: a hub beside the one that runs agents, keeping its state in the same place).
- `PAGEFELLOW_AGENT_PROGRAM` — the program an ask runs, by its name among the installed ones: `claude` (Claude
  Code, `pagefellow.agents.claude`) if not set. A package adds another under
  `[project.entry-points."pagefellow.agent_programs"]`: a name for something that gives an `AgentProgram`
  (`pagefellow.agents.program`).
- `PAGEFELLOW_AGENT_LOGS` — where the prompts and logs go (~/.local/state/pagefellow/agent-runs).
"""

import os
from dataclasses import dataclass, field
from importlib.metadata import entry_points
from pathlib import Path

from pagefellow.agents.launcher import Launcher, SystemdLauncher
from pagefellow.agents.program import AgentProgram
from pagefellow.brand import SHORT_NAME
from pagefellow.environment import BadSetting

LOGS = Path.home() / ".local/state" / SHORT_NAME / "agent-runs"
ENTRY_POINT_GROUP = "pagefellow.agent_programs"
PROGRAM = "claude"  # the one a hub runs unless it's told otherwise


def program_named(name: str) -> AgentProgram:
    """The agent program installed by that name (entry points `pagefellow.agent_programs`)."""
    known = {entry.name: entry for entry in entry_points(group=ENTRY_POINT_GROUP)}
    if name not in known:
        raise BadSetting(
            f"PAGEFELLOW_AGENT_PROGRAM is '{name}'; the agent programs installed here are: {', '.join(sorted(known)) or 'none'}"
        )
    program = known[name].load()()
    if not isinstance(program, AgentProgram) or not program.name or not program.models or not program.efforts:
        raise TypeError(f"entry point {name!r} ({known[name].value}) didn't give an AgentProgram with a name, models and efforts")
    return program


@dataclass(frozen=True)
class AgentsConfig:
    launcher: Launcher | None = None  # what starts them (None: this hub notes asks, another one runs them)
    logs: Path = LOGS
    hub_url: str = "http://127.0.0.1:8790/api/mcp"  # this hub's MCP server: how they change pages
    program: AgentProgram = field(default_factory=lambda: program_named(PROGRAM))  # what an ask runs

    @classmethod
    def from_environment(cls) -> "AgentsConfig | None":
        mode = os.environ.get("PAGEFELLOW_AGENTS", "")
        if not mode:
            return None
        if mode not in ("run", "note"):
            raise BadSetting(
                f"PAGEFELLOW_AGENTS is '{mode}'; it can be 'run' (this hub runs agents), 'note' (another one does) or not set (none)"
            )
        launcher = SystemdLauncher() if mode == "run" else None
        if launcher and (why := launcher.unavailable()):  # say so now, not at the first ask
            raise BadSetting(f"PAGEFELLOW_AGENTS=run starts each agent as a systemd user service, and {why}")
        return cls(
            launcher=launcher,
            logs=Path(os.environ.get("PAGEFELLOW_AGENT_LOGS") or LOGS),
            hub_url=f"http://127.0.0.1:{os.environ.get('PAGEFELLOW_PORT', '8790')}/api/mcp",
            program=program_named(os.environ.get("PAGEFELLOW_AGENT_PROGRAM", "").strip() or PROGRAM),
        )
