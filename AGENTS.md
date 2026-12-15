# Pagefellow — notes for coding agents

The notes for any coding agent working on this repository (Claude Code reads them through `CLAUDE.md`).
How the code fits together and why: `docs/ARCHITECTURE.md`, and each feature's `README.md` in its folder.
Read them before larger changes. Setting up and every check: `CONTRIBUTING.md`.

**The code is laid out by feature** (`docs/ARCHITECTURE.md`, "How the code is laid out"): a feature keeps
what it needs in a folder of its own, named the same on the server (`src/pagefellow/<feature>/`: `__init__.py`,
`routes.py`, `schemas.py`, `tools.py`, `README.md`) and in the app (`web/src/<feature>/`). Working on a feature,
start in its folder and its README; the core (pages, folders, the index, the app's frame) is at the top of both.

## Working

- **The content folder is someone's real pages.** Code that writes to it writes their pages, and so does
  editing in a hub that serves it. Try changes on a throwaway hub with a copy:
  `PAGEFELLOW_PORT=8797 PAGEFELLOW_CONTENT=<a copy of the content folder> uv run pagefellow`.
- **A checkout deployed the `deploy/` way** (two checkouts side by side, `deploy/README.md`) has a few
  more rules, in `CLAUDE.md`, "A checkout deployed the deploy/ way". Read them there if `git worktree list`
  shows a `prod` checkout beside this one.
- **Sharing** (`src/pagefellow/sharing/README.md`): guests reach only `src/pagefellow/sharing/guests.py`. A new route
  for the person goes in its feature's `routes.py` (or `api.py`) and guests don't get it; give guests one only on purpose, checking
  their shares (and test that they can't reach what they shouldn't, `tests/test_sharing.py`).
- **The sign-in can be swapped** (`src/pagefellow/signin/`, its README): the rest of Pagefellow
  asks `SignIn` (`signin/__init__.py`) who a request is from and nothing else, and knows no sign-in by name;
  Cloudflare Access is `signin/cloudflare.py`, found by its entry point (`PAGEFELLOW_SIGNIN=cloudflare`). The app
  says the sign-in's name from `useMe().signin`. A hub without one must keep working (`tests/test_signin.py`).
- **Agents in comments are optional** (`src/pagefellow/agents/`, `web/src/agents/`): the rest of Pagefellow talks to
  them only through `Agents` (`agents/__init__.py`), and the app offers them only where `useMe().agents`.
  A hub without them (`PAGEFELLOW_AGENTS` not set) must keep working: `tests/test_agents.py`, `e2e/no-agents.spec.ts`.
  `agents/instructions.md` says how being asked in a comment works, for anyone's agents; what a person wants
  of their own agents goes in their own `~/.claude/CLAUDE.md`, never in this repository.
- **Recordings are optional too** (`src/pagefellow/recordings/`, `web/src/recordings/`): behind `Recordings`, offered
  only where `useMe().recordings` (`PAGEFELLOW_SPEECH` set); written up by Claude only with `PAGEFELLOW_WRITE_UP`. Tests use
  stand-ins for the speech models and Claude (`tests/fake_speech.py`, `tests/fake_claude.py`). The real ones
  take 2.4 GB of memory: try them on one hub at a time.
- Change pages through Pagefellow's MCP tools when you can (attributed, merged with whoever's typing).
  Commit page changes you make in the content folder directly with an agent's address, so the version
  history shows them as an agent's: `--author "Claude <noreply@anthropic.com>"` for Claude, or any name
  with `agent@pagefellow.invalid` (`history/__init__.py`, `AGENT_EMAILS`). Changes made through Pagefellow are committed by 
  Pagefellow itself.

## Checks

`deploy/check.sh` is all of them (some seven minutes on a Raspberry Pi 5): run it when a change is done. It
remembers what passed by its content, so the same code isn't checked twice. While you work, the ones your
change touches; `CONTRIBUTING.md` says what each is for.

```sh
uv run ruff check && uv run ruff format --check && uv run ty check
uv run pytest -q
cd web && npm run format:check && npm run lint && npm test && npm run build && npm run e2e
```

Each checkout's browser tests have ports and a temp folder of their own (`web/playwright.config.ts`), so two
checkouts can run theirs side by side.

## Conventions

- **Prefer existing, maintained libraries** over hand-written equivalents when they keep enough
  generality; say why in the commit when you don't.
- **Step back regularly**: remove duplication, keep modules small and named for what they do.
- Backend: `app.py` only assembles; routes stay thin, in their feature's `routes.py` (the core's in `api.py`);
  response shapes beside them, in the feature's `schemas.py` (the core's in `schemas.py`); what connectors
  return in `views.py`. A new feature gets a folder of its own, copied from the one that fits it best
  (`trash/` small, `comments/` full, `agents/` optional), and a README with its decisions.
- Frontend: build UI from shadcn/ui (`npx shadcn@4 add <component>`, files in `src/components/ui/`)
  and Tailwind classes; page text uses `prose`, blocks use `not-prose`. Imports via `@/…`.
- The page editor (`web/src/editor/`): how a kind of Markdown shows is one rule in `render-rules.ts`
  (unit-test it there); block views are plain React (`blocks/`), drawn in by portals. Editor lines get
  padding, never margins (the editor measures heights). Links go through `safeHref`.
- After changing any `schemas.py` or `views.py`: `cd web && npm run gen:api` and commit `src/api.gen.ts`.
- **The person's app works offline** (`src/pagefellow/offline/README.md`): every API call goes through
  `web/src/api.ts`, which keeps what arrives on the device and falls back to it. A new read the app
  should have offline: keep it there (`keptOr`); a new write: say what it does offline (kept and sent
  later, like comments, or "needs a connection"). Not for guests (`offline.enabled`).
- Status is always icon + word, never colour alone. Check UI changes in both themes and at phone width.
- Tests: add or update them with every change; UI behaviour gets a Playwright test in `web/e2e/`.
- Commits: `CONTRIBUTING.md`, "Commits". A commit you wrote ends with a `Co-Authored-By:` line naming you.

## Agents' tools (MCP)

A feature's tools are in its `tools.py` (`add_tools`, called by `src/pagefellow/mcp_server.build`; the pages'
own are in `mcp_server.py`): each tool is a plain function over the stores; pass `by=agent_of(ctx)` to
anything that writes, so it's attributed. Store refusals reach the agent as tool errors through
`explained` (add new refusal types to `REFUSALS`, both in `tooling.py`). Test tools through the in-process client
(`tests/test_mcp.py`). Tool descriptions are what agents read: say what it does and when to use it.

## Adding a connector

Connectors for the person's own data are written in Pagefellow: a file in `content/.connectors/`,
through the MCP tools (`connector_guide`, `write_connector`), run in a process of its own with the
packages it asks for. Built-in ones (below) are for Pagefellow itself.

A decorated function with a `ConnectorConfig` parameter, returning a `Panel` of views
(`src/pagefellow/connectors/git.py` is a good example), registered under
`[project.entry-points."pagefellow.connectors"]` in `pyproject.toml` (then `uv sync`). Validate anything
from the config that reaches the system (paths, unit names); raise `ConfigError` for the reader's
mistakes and `ConnectorError` when the data source fails. Test it with fakes (`tests/test_connectors.py`).
Data that arrives by itself (a file growing, a job reporting): make it an async generator that yields
a new `Panel` each time (`src/pagefellow/connectors/metrics.py`); `pagefellow.connectors.live` runs it once for every viewer.
Values over time go in a `Chart` view.
