"""What this hub is called, and what it names the things it keeps and runs: a fork with a name of its own
changes it here and in `web/src/brand.ts`, and nowhere else (CONTRIBUTING.md, "Your own version").

Choose before the first run: what's kept is found by `SHORT_NAME`, so a hub that changes it later starts
with no stars, shares or runs of @agent, and its devices without their settings and unsent edits.
"""

NAME = "Pagefellow"  # for people: in the app's title and beside its pages, and on the agents' conversations

# In the names of what it keeps and runs: its state beside the pages (`.pagefellow/`), the agents' systemd units
# and logs, its MCP server (so its tools: `mcp__pagefellow__read_page`) and the header that names an agent, and
# the address on the changes agents make. `deploy/` goes by it too, for its units and folders.
SHORT_NAME = "pagefellow"
AGENT_HEADER = f"X-{SHORT_NAME.title()}-Agent"
RUN_HEADER = f"X-{SHORT_NAME.title()}-Run"  # an @agent run's own key to the MCP server: what it writes is known to be its
