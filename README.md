# <img src="docs/icon.svg" width="40" alt="" align="top"> Pagefellow

Markdown pages you and your AI agents write together.

Pagefellow is a knowledge base you run on your own machine, for one person and the AI agents that work with them.
Pages are Markdown files in a folder, edited in the browser where they're read, with math, live data and
comments. Agents on the same machine (Claude Code, or any that speaks MCP) read, edit and comment on the
same pages; their changes merge with your typing and are kept apart in the history. It's for someone
who writes notes, project pages and write-ups, wants live numbers in them, and works with coding agents.
You can share pages with a few other people, once a sign-in is in front of it. One Pagefellow running, with its
folder of pages, is called a **hub** in these docs: your hub, or a dev hub beside the live one.

**Before you start: out of the box Pagefellow has no sign-in.** It listens on this machine only
(`127.0.0.1`), and anyone who reaches its port (you, your programs, other users of this machine) gets
the whole hub. Never point a tunnel or proxy at that port; "Sign-in" below says how to open it to
others. And `@agent` in comments, off unless you turn it on, **runs Claude Code with all the rights of
the user running Pagefellow**, with no permission checks. More in [SECURITY.md](SECURITY.md).

## What it does

- **Pages in Markdown**, edited as rendered text: the Markdown shows only where the cursor is. Math
  (KaTeX), tables, columns, code, Mermaid diagrams, images, interactive Plotly figures, PDFs and other files.
- **Every change in a history**: the pages' folder is a git repository, one commit per editing session.
  Compare any two versions, restore one.
- **Comments** on a passage, with replies and suggested changes to accept or reject; an inbox of every
  thread.
- **Live blocks** ("connectors"): a fenced block that shows data Pagefellow keeps up to date. Built in: the
  machine's load and temperature, systemd services, a git repository, a file of numbers that grows. A new
  one is a Python function, which agents can write too.
- **An MCP server for agents** on this machine: they list, search, read, create, edit and move pages,
  comment, cite sources and write connectors, and every change is marked as theirs.
- **Sources and citations** with Pandoc's syntax (`[@key]`), listed under each page.
- **An installable app that works offline** (a PWA): pages, comments and edits made without a
  connection are sent when Pagefellow can be reached again. On an Android phone it's in the Share menu: a link, text, a
  picture or a file from any app goes to a page as a comment.
- **Optional parts**, each off until you set it up: `@agent` in comments, a sign-in (to open Pagefellow to
  other devices and share pages), voice recordings that become pages, and notifications on your devices.

How to use it, page by page: [docs/USING.md](docs/USING.md).

## Requirements

- Python 3.13 and [uv](https://docs.astral.sh/uv/).
- Node.js and npm, to build the web app. The repository is developed with Node v24.
- git, for the pages' history.
- Linux, for `@agent` (each run is a systemd user unit) and for the example services in
  [deploy/](deploy/README.md).

Pagefellow is developed on a Raspberry Pi 5 with Raspberry Pi OS. Other systems aren't tested.

## Quick start

```sh
git clone https://github.com/lars-quaedvlieg/Pagefellow.git pagefellow
cd pagefellow
uv sync                                   # the Python packages, into .venv
(cd web && npm ci && npm run build)       # the web app, into web/dist
uv run pagefellow
```

Open <http://127.0.0.1:8790>. The first run makes the folder `./content` for the pages (or the one
`PAGEFELLOW_CONTENT` names), makes it a git repository, so every change is kept, and writes a page to start from.
Each page is a Markdown file there: edit it in the browser, or with any editor, and Pagefellow picks it up.

The changes are committed with your git name and email, if you have set them. A folder that already has
pages is served as it is: to keep the history of one, `git init` it and start Pagefellow again.

Every setting is an environment variable (`PAGEFELLOW_PORT`, `PAGEFELLOW_CONTENT`, …): all of them are in
[docs/SETTINGS.md](docs/SETTINGS.md). To run it for good, as services with a dev hub beside the live one,
see the example in [deploy/README.md](deploy/README.md).

## Agents (MCP)

Agents on this machine work with Pagefellow through its MCP server, at `/api/mcp` on Pagefellow (localhost
only: the MCP library refuses any other Host). Add it to Claude Code once:

```sh
claude mcp add --scope user --transport http pagefellow http://127.0.0.1:8790/api/mcp
```

Tools: list, search, read, create, edit (exact snippets, merged with whoever's typing), write and
move pages; a page's history (versions, what each changed, restore one); add images, Plotly figures,
explainers and other files; list, add, answer and resolve comments, and suggest edits; add and list
sources; write, read, list and try connectors. No deleting pages: agents ask
in a comment. Changes are the agent's: comments marked AI, commits authored by it. To name an agent, give it a header:
`--header "X-Pagefellow-Agent: Research agent"`.

## Agents in comments (optional)

`@agent` in a comment can ask an agent: Claude Code, run on this machine, whose last message is posted
as its reply. Asking `@agent` again while it works ("oh wait, in blue") reaches the same agent at its next
step, which says what it'll do about it and goes on. It's off until Pagefellow is told otherwise, and it isn't locked down: **it runs as you, with
no permission checks, and can do anything you can do here**. So can guests you let ask (a share's
setting, off by default).

| Variable | |
|---|---|
| `PAGEFELLOW_AGENTS` | Not set: no agents. `run`: comments can ask, and this hub runs what they ask. `note`: they can ask, and another hub on the same state (`PAGEFELLOW_STATE`) runs it |
| `PAGEFELLOW_AGENT_PROGRAM` | The program they run: `claude` (Claude Code, the default), or another one that's installed (below) |
| `PAGEFELLOW_AGENT_LOGS` | Where their prompts and logs go (`~/.local/state/pagefellow/agent-runs`) |

It needs Claude Code (`claude`, signed in) and Linux with systemd's user services (each runs in a unit of its own,
so it outlives a restart of Pagefellow). Pagefellow tells them [how being asked in a comment
works](src/pagefellow/agents/instructions.md); what you want of them goes in `~/.claude/CLAUDE.md`, which they
read like any Claude Code session.

**Scheduled tasks** are asks that come by themselves, once or again and again: "@agent every Monday at 9,
look through the week's changes and tidy up". The agent sets the task up, and each time it comes due a new
thread on its page asks an agent, whose answer shows in your inbox. "Scheduled", in the sidebar, lists them,
and runs, pauses or deletes one. A task can have some of your MCP servers of its own (your mail or calendar, say),
switched on there or by the agent that sets it up; unless you say otherwise it can only read with them, as nobody
watches it work. Only the hub with `PAGEFELLOW_AGENTS=run` makes them come due; times are in
the machine's time zone unless a task says its own.

**Your MCP servers** are off for `@agent` unless an ask switches them on, in the agent menu of the comment box. One that
has to run on another machine (it drives a program with a window, or needs a graphics card) is added with SSH as its
command, for a machine this one can sign in to without a password (`~/.ssh/config`):

```sh
claude mcp add --scope user clo3d -- ssh laptop clo3d-mcp
```

The menu then says which machine it's on, and "offline" when that machine doesn't answer (it asks as you open it). Everything
else works as before; an agent that was given the server says it couldn't reach it.

**Another program** (Codex, say, or a loop over a model's API) is a class that gives a command line and reads
the log it writes, and one line in a package's `pyproject.toml`. All of the interface, with an example, is
[`src/pagefellow/agents/program.py`](src/pagefellow/agents/program.py). Claude Code is the only one so far.

## Sign-in (optional)

Out of the box Pagefellow has no sign-in: it listens on this machine only (`127.0.0.1`), and whoever reaches
it is you. To open it from elsewhere, and to share pages with other people, something in front of it has
to sign people in, and Pagefellow has to be told what: its **sign-in**.

| Variable | |
|---|---|
| `PAGEFELLOW_SIGNIN` | Not set: none. `cloudflare`: Cloudflare Access. Or another one that's installed (below) |
| `PAGEFELLOW_OWNER` | Your email: whoever signs in with it gets the whole hub, anyone else only what's shared with them |
| `PAGEFELLOW_PUBLIC_PORT` | The port the sign-in's traffic comes in on: point your tunnel or proxy at this one. Every request there is asked who it's from, and refused if the sign-in doesn't say. Pagefellow's own port (`PAGEFELLOW_PORT`) stays yours, for agents and tools on the machine: never point anything public at it |

A hub with `PAGEFELLOW_SIGNIN` and no `PAGEFELLOW_PUBLIC_PORT` (or the other way round) doesn't start.

**Cloudflare Access** (`PAGEFELLOW_SIGNIN=cloudflare`): a tunnel to `PAGEFELLOW_PUBLIC_PORT`, and an Access app on
Pagefellow's address with a policy for you and one for guests (an Access group, let in by a code sent to their email).

| Variable | |
|---|---|
| `PAGEFELLOW_ACCESS_TEAM`, `PAGEFELLOW_ACCESS_AUD` | The Zero Trust team's name, and the Access app's AUD tag: Pagefellow checks every token itself |
| `PAGEFELLOW_ACCESS_ACCOUNT`, `PAGEFELLOW_ACCESS_GROUP`, `PAGEFELLOW_CLOUDFLARE_TOKEN` | Optional: the account's id, the guests' Access group, and an API token that may edit Access groups. With them, sharing is one step: Pagefellow keeps that group to the people its shares name, and signs out whoever leaves it |

**Another one** is a class with a name that says who a request is from, and one line in a package's
`pyproject.toml`; then `PAGEFELLOW_SIGNIN=proxy`. All of the interface is [`src/pagefellow/signin/__init__.py`](src/pagefellow/signin/__init__.py):

```python
from pagefellow.signin import SignIn


class Proxy(SignIn):
    name = "the proxy"  # what the app calls it

    async def who(self, visitor):  # a request or WebSocket (Starlette's HTTPConnection)
        return visitor.headers.get("x-forwarded-email")  # their email, or None: turned away
```

```toml
[project.entry-points."pagefellow.signin"]
proxy = "my_package:Proxy"
```

What a guest may see and do is Pagefellow's own, whatever the sign-in: the shares.

## Recordings (optional)

The microphone button (top right; on a phone, the round one) records: the words show as you say them, and
after Stop there's a page with the sound and the text, under Recordings. It all happens on this machine;
nothing is sent anywhere, unless you have Claude write it up (below). It hears Dutch, English and some twenty other European languages by itself.

```sh
uv run --script src/pagefellow/recordings/speech.py models ~/.local/share/pagefellow/speech   # the models: 1.3 GB, once
```

| Variable | |
|---|---|
| `PAGEFELLOW_SPEECH` | The folder with the models. Not set: no recordings |
| `PAGEFELLOW_RECORDINGS` | The page new recordings go inside (`recordings`) |
| `PAGEFELLOW_WRITE_UP` | A Claude model (`claude-sonnet-5-5`), to give each recording a title, a summary and to-dos, correct its text, suggest the folder it belongs in, and, on a hub with agents, decide whether there's something in it for your agent to do: that's an ask on its page, which runs once you approve it. Not set: the page has what was heard |

Claude gets the text and the names of your folders and pages, through Claude Code on this machine (signed
in); the sound stays here. What was heard, before Claude corrected it, is in the page's history.

While someone records it needs about 2.4 GB of memory and most of a Raspberry Pi 5's processor. The browser must
reach Pagefellow over https (or on localhost): without it, browsers give no microphone. On a phone, keep
Pagefellow on the screen: the browser stops listening when it isn't. Without a connection, just go on: the
sound is kept on the device, and follows later.

For something long with the screen off, use the phone's own recorder, and share the recording to Pagefellow: it
becomes a page like any other. That needs Pagefellow installed as an app on an Android phone (Chrome's menu, "Add to
Home screen"). Everywhere else, the button beside the microphone takes a sound file (m4a, mp3, ogg, opus, wav
and others, up to 1 GB).

The installed app has a "Record" shortcut: a long press on its icon, or on a phone an icon of its own on the home
screen (drag it out of that menu). It opens Pagefellow recording, without a tap; an app that maps a gesture or a
button to a shortcut can open it too. The phone has to be unlocked, with the screen on.

Deleting a recording (the bin on its player) deletes the sound for good: it's not in the pages' history.
The text stays on the page.

The speech models are downloaded from the sherpa-onnx project; their licences are in
[THIRD_PARTY.md](THIRD_PARTY.md).

## Notifications (optional)

When an agent answers, a guest writes or an ask fails, your phone or computer says so, as a chat app would, if
Pagefellow isn't open on it; a tap opens the thread. Set a file for this hub's key, and turn them on on each device
in Settings (the browser asks you):

| Variable | What it does |
|---|---|
| `PAGEFELLOW_PUSH_KEY` | The file with this hub's key for notifications, made there the first time. Not set: no notifications |

They go through your browser's own push service (Google's for Chrome, Mozilla's for Firefox, Apple's for
Safari), encrypted for your device: the service can't read them. Each says the page's title, who wrote and the
start of what they wrote. The browser must reach Pagefellow over https; on an iPhone, add it to the Home Screen
first.

## More

| | |
|---|---|
| [docs/USING.md](docs/USING.md) | Using Pagefellow: editing, links, images, history, comments, sharing, math, the sidebar |
| [docs/SETTINGS.md](docs/SETTINGS.md) | Every setting |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it fits together, and the core's decisions with the alternatives weighed; each feature's are in its folder's `README.md` |
| [deploy/README.md](deploy/README.md) | An example of running it for good: services, a dev hub beside the live one, a tunnel |
| [SECURITY.md](SECURITY.md) | Security, and how to report a problem |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Setting up to work on it, every check, the conventions |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |

## Licence

MIT: [LICENSE](LICENSE). What Pagefellow uses from others, and under which licences: [THIRD_PARTY.md](THIRD_PARTY.md).
