# Running Pagefellow for good: an example

`uv run pagefellow` is all Pagefellow needs. This folder is how it runs on the machine it was made on, a
Raspberry Pi 5 with Raspberry Pi OS, kept here as a working example: a live hub and a dev hub side by
side, as systemd user services, with a tunnel for the sign-in. Take what suits you; the end of this page
says what to change.

## What it is

```
~/projects/pagefellow/
  dev/      a clone, branch dev: where the code changes          → hub-dev.example.com (:8791)
  prod/     a git worktree of it, branch main: the live hub       → hub.example.com (:8793; :8790 local)
  content/  the pages, shared by both (a git repository of its own, not in this one)
```

- **Two checkouts of one repository.** `prod` is a git worktree on `main`, `dev` the clone on `dev`. You
  change and try the code on a hub of its own, while the live hub keeps running the last version that
  passed every check.
- **One content folder for both** (`PAGEFELLOW_CONTENT`). The dev hub shows the real pages, and what you do there
  is real: edits and comments.
- **A state database each** (`PAGEFELLOW_STATE`): the live hub's in `content/.pagefellow/`, the dev hub's in
  `~/.local/state/pagefellow/dev/`. So the dev hub's newer code changes only its own (`docs/ARCHITECTURE.md`,
  "Storage"), and what you star, read or share there, the asks made there and its scheduled tasks stay there.
  To start the dev hub with what the live one has, copy it before the dev hub's first start, and stop what the
  copy says is at work or due, or the dev hub would take those on too:

  ```sh
  mkdir -p -m 700 ~/.local/state/pagefellow/dev && cd ~/.local/state/pagefellow/dev
  sqlite3 ~/projects/pagefellow/content/.pagefellow/state.sqlite ".backup state.sqlite"
  sqlite3 state.sqlite "UPDATE agent_runs SET status = 'stopped' WHERE status IN ('waiting', 'cold', 'limited', 'queued', 'running'); DELETE FROM schedules"
  ```
- **systemd user services:**

  | Unit | What | Updates |
  |---|---|---|
  | `pagefellow.service` | The live hub, from `prod` | Only through `deploy.sh` |
  | `pagefellow-dev.service` | The dev hub's backend, from `dev`; restarts when the Python code changes (`PAGEFELLOW_RELOAD=1`) | By itself |
  | `pagefellow-dev-web.service` | `vite build --watch`: rebuilds the dev hub's frontend on every save | By itself |
  | `pagefellow-agents.slice` | The memory ceiling for all `@agent` runs together | With the live hub |

- **`check.sh`** runs every check there is (`CONTRIBUTING.md`, "Checks"; about seven minutes on a Raspberry
  Pi 5), in whichever checkout it's started. It remembers a pass by the code's content, for all the
  repository's checkouts.
- **`deploy.sh`** ships `dev` to `prod`: it refuses uncommitted changes, runs `check.sh` (which skips code
  that passed before: then it's live in half a minute), moves `main` to the commit it checked, builds next to the live files and swaps them in, makes sure systemd runs prod's copy of
  `pagefellow.service` and `pagefellow-agents.slice`, restarts `pagefellow`, and checks that it answers. If it doesn't, it rolls
  back to the version before. At the end it pushes `dev` and `main` to `origin`; if that fails, the deploy stands and it says so. `PAGEFELLOW_DEV` and `PAGEFELLOW_PROD`
  say where the checkouts are.
- **A tunnel to the sign-in's port.** `cloudflared` sends `hub.example.com` to `127.0.0.1:8793`, the live
  hub's `PAGEFELLOW_PUBLIC_PORT`, where every request must carry a valid Cloudflare Access token. Port 8790 is
  Pagefellow's own, for agents and tools on the machine: no tunnel goes there.
- **The dev hub has no sign-in of its own:** one port (8791), and whoever reaches it is the person. Its
  tunnel (`hub-dev.example.com` → `127.0.0.1:8791`) must sit behind an Access app that lets in only you.
  That port answers to this machine's names only, so tell it its public one: `PAGEFELLOW_HOSTS=hub-dev.example.com`
  in `~/.config/pagefellow/dev.env` (mode 600), which `pagefellow-dev.service` reads if it's there.
- **Agents:** each hub runs the `@agent` asks made on it (`PAGEFELLOW_AGENTS=run`), with its own code, so the dev
  hub tries a change to agents with real ones before it's live. Each run is a transient unit,
  `pagefellow-agent-<id>`, in `pagefellow-agents.slice`: at most 10 GB for all runs together (`MemoryHigh=9G`,
  `MemoryMax=10G`, 1 GB of swap), so Pagefellow, the tunnel and SSH always keep room on a 16 GB machine.
  The runs aren't children of Pagefellow, so a deploy doesn't stop them.
- **The kernel caveat:** those limits need the kernel's memory controller. Raspberry Pi OS boots with
  `cgroup_disable=memory`; add `cgroup_enable=memory` to the one line in `/boot/firmware/cmdline.txt` and
  reboot. Until then systemd accepts the limits and they do nothing. Check with
  `cat /sys/fs/cgroup/cgroup.controllers`: `memory` must be in it.
- **Recordings** on both hubs (`PAGEFELLOW_SPEECH=%h/.local/share/pagefellow/speech`), written up by
  `claude-sonnet-5-5` (`PAGEFELLOW_WRITE_UP`).
- **The sign-in's settings** are outside the repository, in `~/.config/pagefellow/access.env` (mode 600), which
  `pagefellow.service` reads: `PAGEFELLOW_PUBLIC_PORT`, `PAGEFELLOW_OWNER`, `PAGEFELLOW_ACCESS_TEAM`, `PAGEFELLOW_ACCESS_AUD`, and optionally
  `PAGEFELLOW_ACCESS_ACCOUNT`, `PAGEFELLOW_ACCESS_GROUP`, `PAGEFELLOW_CLOUDFLARE_TOKEN`. The unit says `PAGEFELLOW_SIGNIN=cloudflare`, so
  without that file the live hub doesn't start. Only the live hub has the Cloudflare token: tests and the
  dev hub never change the guest group.

## Setting it up

1. **The checkouts and the pages.**

   ```sh
   mkdir -p ~/projects/pagefellow && cd ~/projects/pagefellow
   git clone <this repository> dev
   git -C dev switch -c dev
   git -C dev worktree add ../prod main
   ```

   Pagefellow makes `content` itself on its first run, with a history and a first page. Pages you already have:
   put them there first, and `git init` the folder.

2. **Build both.** In `dev` and in `prod`:

   ```sh
   uv sync
   (cd web && npm ci && npm run build)
   ```

3. **The services.** Let your user's services run without a login, then link and start them:

   ```sh
   loginctl enable-linger "$USER"
   systemctl --user link ~/projects/pagefellow/dev/deploy/pagefellow-dev.service ~/projects/pagefellow/dev/deploy/pagefellow-dev-web.service
   systemctl --user link ~/projects/pagefellow/prod/deploy/pagefellow.service ~/projects/pagefellow/prod/deploy/pagefellow-agents.slice
   systemctl --user enable --now pagefellow-dev pagefellow-dev-web pagefellow
   ```

   `pagefellow.service` needs the sign-in's settings (step 4) to start; without a sign-in, remove its
   `PAGEFELLOW_SIGNIN` and `EnvironmentFile` lines first. Logs: `journalctl --user-unit pagefellow -f`, and
   `journalctl --user-unit pagefellow-dev --user-unit pagefellow-dev-web -f` for the dev hub.

4. **The sign-in** (README, "Sign-in"). Write `~/.config/pagefellow/access.env`, one `NAME=value` a line, and
   keep it to yourself (`chmod 600`). Set up the Access apps for both addresses, and the tunnel:
   `hub.example.com` to `http://127.0.0.1:8793` (or whatever `PAGEFELLOW_PUBLIC_PORT` you chose),
   `hub-dev.example.com` to `http://127.0.0.1:8791`, with that name in `~/.config/pagefellow/dev.env` (above).

5. **Agents** (README, "Agents in comments"): Claude Code installed and signed in for your user, and on
   Raspberry Pi OS the kernel caveat above.

6. **From then on:** work and commit in `dev`; ship with `deploy/deploy.sh`. Never edit `prod`.

## What to change for your machine

- **Paths.** The units use `%h/projects/pagefellow/dev`, `prod` and `content` (`%h` is your home folder) in
  `WorkingDirectory`, `ExecStart` and `PAGEFELLOW_CONTENT`. `deploy.sh` reads `PAGEFELLOW_DEV` and `PAGEFELLOW_PROD`.
- **`npx`'s place.** `pagefellow-dev-web.service` starts `%h/.local/bin/npx` and sets a `PATH` with
  `%h/.local/bin` first: change both to where your Node.js is (`command -v npx`).
- **Ports.** 8790 (the live hub's own; `deploy.sh` checks it answers there), 8791 (the dev hub; `npm run
  dev` forwards the API to it, `web/vite.config.ts`), 8793 (the live hub's sign-in port, in `access.env`).
- **Addresses.** `hub.example.com` and `hub-dev.example.com` stand for yours. The app opens a link to the
  other hub's address as a page of its own, when the dev hub's name is the live one's with `-dev` (`pageOfAddress` in
  `web/src/router.tsx`); with other names, such links open as links to another site.
- **Memory.** The slice's numbers suit 16 GB. Leave a few GB for Pagefellow, the tunnel and SSH; recordings
  take another 2.4 GB while someone records.
- **The optional parts.** Without `@agent`, remove `PAGEFELLOW_AGENTS` from both hub units (the slice then does
  nothing); without recordings, `PAGEFELLOW_SPEECH` and `PAGEFELLOW_WRITE_UP`; another sign-in, `PAGEFELLOW_SIGNIN` and its own
  settings. Every setting: [docs/SETTINGS.md](../docs/SETTINGS.md).
- **One hub only?** `pagefellow.service` alone is enough, with its paths pointed at your clone: skip `dev`,
  `prod` and `deploy.sh`.
