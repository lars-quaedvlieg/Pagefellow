# Settings

Pagefellow is set up with environment variables. Each part reads its own when it starts, so a part you
don't use needs none of them. With none set at all, `uv run pagefellow` serves the pages in `content/` (in the
folder you start it from) at http://127.0.0.1:8790, with no sign-in, agents or recordings.

A value Pagefellow can't use (a port that isn't a number, a folder that is a file) stops it with one line
that says which setting and why. `pagefellow --help` points here; `pagefellow --version` says which hub it is.

## Pagefellow

| Variable | Default | What it does |
|---|---|---|
| `PAGEFELLOW_CONTENT` | `content/` in the current folder | The folder of pages: a Markdown file each. If it's missing, Pagefellow makes it, starts its history (git) and writes a first page. A folder that has pages is never written into that way: if it has no history, Pagefellow says how to start one |
| `PAGEFELLOW_STATE` | `.pagefellow/` in the content folder | The folder for what Pagefellow keeps that isn't content (`state.sqlite`): starred, recent and read, shares, agents' asks, scheduled tasks, the devices that get notifications. Two hubs on the same pages share it unless one of them names a folder of its own here. A dev hub should, or a migration in its newer code reaches the live hub before the code that goes with it (`deploy/README.md`). Made if it's missing. To start with what's there, copy `state.sqlite` with SQLite's `.backup` |
| `PAGEFELLOW_PORT` | `8790` | The port Pagefellow listens on, on this machine only (`127.0.0.1`). Agents reach its MCP server there, at `/api/mcp` |
| `PAGEFELLOW_HOSTS` | none | More names that port answers to, separated by commas (`hub.example.com`). It answers to `localhost`, `127.0.0.1` and `[::1]` always, and to no other name, so a web page in a browser on this machine can't reach it under its own (DNS rebinding). Needed only where a tunnel or proxy leads straight to this port and keeps the public name in `Host`. Such a hub has only that proxy's sign-in as its guard: whatever reaches this port is you. With Pagefellow's own sign-in, point the proxy at `PAGEFELLOW_PUBLIC_PORT` instead, which needs none of this |
| `PAGEFELLOW_WEB_DIST` | `web/dist` in the checkout | Where the built app is (`cd web && npm install && npm run build`). Without one, the API still works, and pages say what to run |
| `PAGEFELLOW_CONTACT` | none | An email or web address Pagefellow gives in its User-Agent when it fetches a pasted link's title or a source's details. Crossref, OpenAlex and Wikipedia ask robots for one, to reach whoever runs one that misbehaves |
| `PAGEFELLOW_PROJECTS` | `~/projects` | The folder whose files live blocks may show: the `git` and `metrics` connectors, and connectors written in Pagefellow (`project_path`), refuse anything outside it. A folder of projects rather than the home folder, since a block on a shared page shows what it reads |
| `UV` | `uv` on `PATH`, else `~/.local/bin/uv` | The [uv](https://docs.astral.sh/uv/) program, which runs connectors written in Pagefellow (each in a process of its own, with its own packages) and the speech program. `uv run` sets it. Without uv, those connectors are left out, saying why |
| `PAGEFELLOW_ENV` | `prod` | `dev` marks a hub as one to try things on: the app says so (`/api/info`) |
| `PAGEFELLOW_RELOAD` | off | `1`: Pagefellow restarts when its Python code changes, for working on it. It then serves one port only (no `PAGEFELLOW_PUBLIC_PORT`) |

## Sign-in (optional)

Without one, whoever reaches Pagefellow is you: it listens on this machine only. With one, people come in
from elsewhere through a tunnel or proxy, and Pagefellow asks the sign-in who each is (README, "Sign-in").

| Variable | Default | What it does |
|---|---|---|
| `PAGEFELLOW_SIGNIN` | none | Which sign-in: `cloudflare` (Cloudflare Access), or another one that's installed (entry points `pagefellow.signin`) |
| `PAGEFELLOW_OWNER` | none (needed with a sign-in) | Your email: whoever signs in with it gets the whole hub; anyone else, only what's shared with them |
| `PAGEFELLOW_PUBLIC_PORT` | none (needed with a sign-in) | The port the sign-in's traffic comes in on: point the tunnel or proxy there. Every request on it is asked who it's from. `PAGEFELLOW_PORT` stays yours, for agents and tools on this machine: never point anything public at it |

**Cloudflare Access** (`PAGEFELLOW_SIGNIN=cloudflare`):

| Variable | Default | What it does |
|---|---|---|
| `PAGEFELLOW_ACCESS_TEAM` | none (needed) | The Zero Trust team's name: tokens come from `https://<team>.cloudflareaccess.com` |
| `PAGEFELLOW_ACCESS_AUD` | none (needed) | The Access app's AUD tag: Pagefellow checks every token is meant for it |
| `PAGEFELLOW_ACCESS_ACCOUNT`, `PAGEFELLOW_ACCESS_GROUP`, `PAGEFELLOW_CLOUDFLARE_TOKEN` | none | The account's id, the guests' Access group, and an API token that may edit Access groups. With all three, Pagefellow keeps that group to the people its shares name |
| `PAGEFELLOW_ACCESS_CERTS` | the team's own | Where the keys that sign tokens are. For tests |

## Agents in comments (optional)

`@agent` in a comment asks Claude Code, run on this machine as you (README, "Agents in comments").

| Variable | Default | What it does |
|---|---|---|
| `PAGEFELLOW_AGENTS` | none | `run`: comments can ask, and this hub runs what they ask. `note`: comments can ask, and another hub on the same state (`PAGEFELLOW_STATE`) runs it |
| `PAGEFELLOW_AGENT_LOGS` | `~/.local/state/pagefellow/agent-runs` | Where the agents' prompts and logs go |
| `PAGEFELLOW_AGENT_PROGRAM` | `claude` | Which agent program an ask runs: Claude Code, or another one that's installed (entry points `pagefellow.agent_programs`; `src/pagefellow/agents/program.py` says what one is) |

## Recordings (optional)

The microphone button: what you say becomes a page, written down on this machine (README, "Recordings").

| Variable | Default | What it does |
|---|---|---|
| `PAGEFELLOW_SPEECH` | none | The folder with the speech models (`uv run --script src/pagefellow/recordings/speech.py models <folder>` downloads them). Not set: no recordings |
| `PAGEFELLOW_RECORDINGS` | `recordings` | The page new recordings go inside |
| `PAGEFELLOW_WRITE_UP` | none | A Claude model (`claude-sonnet-5-5`) that gives each recording a title, a summary and to-dos, and corrects its text, through Claude Code on this machine. Not set: the page has what was heard |

## Notifications (optional)

Your devices are told when an agent answers, a guest writes or an ask fails, while Pagefellow isn't open on them
(README, "Notifications"). Each device is turned on in Settings.

| Variable | Default | What it does |
|---|---|---|
| `PAGEFELLOW_PUSH_KEY` | none | The file with this hub's key for notifications (a P-256 private key, PEM), made there the first time, readable only by its owner. Keep it: with a new key, each device has to turn them on again. Two hubs on one state (`PAGEFELLOW_STATE`) share its devices, so give both the same file. Not set: no notifications |
