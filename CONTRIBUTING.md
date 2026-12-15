# Contributing

Thanks for helping. This page says how to set up, which checks every change must pass and why, and how
the code and its commits are written. How Pagefellow fits together, and why each part is the way it is:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Read it before a larger change. A security problem: don't
open an issue, see [SECURITY.md](SECURITY.md).

Coding agents read [AGENTS.md](AGENTS.md) (Claude Code through [CLAUDE.md](CLAUDE.md)): the same
conventions, written for them.

## Setting up

You need what the [README](README.md#requirements) lists: Python 3.13, `uv`, Node.js (the repository is
developed with v24), git.

```sh
uv sync                       # the Python packages and the dev tools (pytest, ruff, ty), into .venv
cd web
npm ci                        # the web app's packages
npx playwright install chromium   # a browser for the end-to-end tests
```

The end-to-end tests use Debian's `chromium-headless-shell` where it's installed (then skip the last line), or
the browser `CHROMIUM` names, else Playwright's own.

Work on a hub of your own, never on pages you care about: code that writes to the content folder writes
real pages. Two terminals:

```sh
PAGEFELLOW_ENV=dev PAGEFELLOW_PORT=8791 PAGEFELLOW_RELOAD=1 PAGEFELLOW_CONTENT=/tmp/pagefellow-try uv run pagefellow   # restarts when the Python code changes
cd web && npm run dev                                                         # the app with live reload, at http://localhost:5173
```

`npm run dev` sends the API to port 8791 (`web/vite.config.ts`). `PAGEFELLOW_ENV=dev` makes the app say it's a dev
hub. The folder is made on the first run, with a history and a first page.

## The code

| Path | What |
|---|---|
| `src/pagefellow/` | Backend (FastAPI): pages (read, save, create, move, delete), their history, an index (search, the page tree), connectors, live updates, the MCP server for agents; serves the frontend |
| `src/pagefellow/connectors/` | The connector framework and the built-in connectors (`machine-status`, `machine-chart`, `services`, `git`, `metrics`) |
| `src/pagefellow/agents/` | Optional: `@agent` in a comment asks an agent program, which answers in the thread. One small interface (`program.py`); Claude Code is the one that ships |
| `src/pagefellow/signin/` | Optional: who people from outside the machine are. One small interface; Cloudflare Access is the one that ships |
| `src/pagefellow/recordings/` | Optional: recordings written down by speech models on the machine, and written up by Claude |
| `web/src/` | Frontend (React, TypeScript, Vite, shadcn/ui + Tailwind) |
| `web/src/editor/` | The page editor: live-preview Markdown on CodeMirror 6, and saving |
| `web/kit/` | What explainers (agents' interactive pages) load: Pagefellow's look, and D3, three.js and KaTeX |
| `web/e2e/` | End-to-end tests (Playwright) |
| `tests/` | Backend tests (pytest) |
| `testdata/` | Cases the backend and the frontend both run, so they agree (anchors, citations), and figures |
| `deploy/` | An example of running it for good: systemd user services and `deploy.sh` ([deploy/README.md](deploy/README.md)) |
| `docs/` | Architecture and decisions, the user guide, the settings |

## Checks

Every change passes all of these. `deploy/check.sh` runs them, `deploy/deploy.sh` does before it ships
anything, and so does the CI workflow on a pull request ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

| Check | Command | What it's for |
|---|---|---|
| Python lint | `uv run ruff check` | Errors and risky code (pyflakes, pycodestyle, bugbear), sorted imports, current Python, simpler forms: the rules in `pyproject.toml` |
| Python format | `uv run ruff format --check` | One layout, 140 columns. `uv run ruff format` fixes it |
| Python types | `uv run ty check` | A wrong type in `src/`: takes under a second |
| Backend tests | `uv run pytest -q` | The backend, with fakes for Cloudflare, Claude Code, the speech models and systemd |
| Web format | `cd web && npm run format:check` | Prettier, 140 columns. `npm run format` fixes it |
| Web lint | `npm run lint` | oxlint: React's rules and code that is surely wrong (`web/.oxlintrc.json`) |
| Web unit tests | `npm test` | vitest: the editor's rules, the libraries in `src/lib/`, the stores |
| Type check and build | `npm run build` | `tsc --noEmit`, then Vite's build into `web/dist` |
| End to end | `npm run e2e` (after `npm run build`) | Playwright in a real browser, against a hub of its own with a copy of `web/e2e/content`, never your pages |
| API types | `npm run gen:api`, then `git diff --exit-code -- src/api.gen.ts` | The web app's types are generated from the backend's schemas: they must be current |

All at once, from the repository's root:

```sh
deploy/check.sh
```

It takes about seven minutes on a Raspberry Pi 5, most of it the end-to-end tests. Code that passed is
remembered by its content (in `.git/pagefellow-checked`), so it isn't checked twice; `--again` does so all the same.

## Conventions

The full list is in [AGENTS.md](AGENTS.md), "Conventions" and "Working". The ones that matter most:

- **A test with every change.** Add or update tests with every change; UI behaviour gets a Playwright test in
  `web/e2e/`. A bug fixed comes with the test that would have caught it.
- **Prefer existing, maintained libraries** over hand-written equivalents when they keep enough generality;
  say why in the commit when you don't.
- **Keep modules small and named for what they do**, and remove duplication as you go.
- **Backend:** `app.py` only assembles; routes in `api.py` stay thin; response shapes in `schemas.py`; what
  connectors return in `views.py`. After changing `schemas.py` or `views.py`, run `npm run gen:api` and
  commit `web/src/api.gen.ts`.
- **Frontend:** UI from shadcn/ui and Tailwind classes; imports via `@/…`. Every API call goes through
  `web/src/api.ts`, and says what it does offline.
- **The optional parts stay optional:** a hub without agents, without a sign-in or without recordings must
  keep working, and each has tests for that.
- **Guests reach only `src/pagefellow/sharing/guests.py`.** A new route for the person goes in `api.py`; give guests one
  only on purpose, checking their shares, with a test that they can't reach what they shouldn't.
- **Status is always icon + word, never colour alone.** Check UI changes in both themes and at phone width.
- **Decisions are recorded** in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), "Decisions", or in the feature's own `README.md`: what was chosen,
  the alternatives weighed and why not, with the date. A change that reverses one says so there.
- **Plain words** in code comments, docs and messages: short sentences, common words, and why.
- **Editor settings** come from [.editorconfig](.editorconfig): 4 spaces for Python, 2 for everything else,
  lines up to 140 columns.

## Your own version

A fork can go by a name of its own, with Pagefellow's code under it: `src/pagefellow/brand.py` and
`web/src/brand.ts` hold the name people see and the short one, which its state folder, agents' units and
tools, and what browsers keep for it are named by. Choose them before the first run (`brand.py` says why).
Besides those: the icons in `web/public/`, and the units in `deploy/`, named after the short name.

The package, the command and the settings (`PAGEFELLOW_…`) keep their names, so connectors and sign-ins
written for Pagefellow work in a fork, and its changes merge into it. A change anyone could use is better
made here, and merged into the fork from here.

## Commits

Look at `git log` for examples. A commit:

- **Starts with one plain sentence that says what changed for the reader** of the app, the docs or the
  code: "Asking while an answer is on its way branches by itself", "The app fetches only what changed". No
  full stop, no `feat:`-style prefix. A short area may lead when it helps: "Recordings: …", "Docs: …",
  "e2e: …".
- **Then a body that says why:** what was wrong or missing, what was weighed, what was measured. Wrapped
  lines; a short list where that's clearer.
- **Is one change**, with its tests and docs.

**Commits an AI agent wrote** end with a line naming it, as GitHub's co-author trailer:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

The agent's own name and model, and its own address. A commit a person wrote without an agent has none.

## Pull requests

- Every check above passes.
- The description says what changed and why, how you tried it, and what you didn't check (the template
  asks).
- Docs follow the code: the README, [docs/USING.md](docs/USING.md), [docs/SETTINGS.md](docs/SETTINGS.md)
  and the decisions in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) or the feature's README where the change touches them, and a
  line in [CHANGELOG.md](CHANGELOG.md) under the version not yet released.

Contributions are under the project's licence, MIT ([LICENSE](LICENSE)).
