# Pagefellow — notes for Claude Code

The notes for every coding agent are in `AGENTS.md`, imported here:

@AGENTS.md

## A checkout deployed the `deploy/` way

This applies when this checkout is one of two side by side, as `deploy/README.md` describes: a dev checkout
on branch `dev`, where you work, and a prod checkout (a git worktree) on branch `main`, which the live hub
runs, both serving one content folder. In the example they are `~/projects/pagefellow/dev`, `~/projects/pagefellow/prod`
and `~/projects/pagefellow/content`; `git worktree list` shows the checkouts. Then:

- **Never edit the prod checkout**, and never commit on `main`: it only moves through a deploy.
- **Deploy only when the user asks.** `deploy/deploy.sh` refuses uncommitted changes, runs every check
  (`deploy/check.sh`), moves `main` to the commit it checked, builds, restarts the live hub, checks it
  answers, and rolls back if not.
- **When a change is done, run `deploy/check.sh`** in its checkout (a worktree rebased on `dev`, or `dev`),
  before you say it's ready: about seven minutes on a Raspberry Pi 5. What passed is remembered by its
  content, so the deploy that follows skips the checks and is live in half a minute; code nobody checked is
  checked by the deploy. Run in `dev`, it stops `pagefellow-dev-web` and starts it again itself.
- **The pages are real data, shared by dev and prod.** Code on `dev` that writes to the content folder
  writes the real pages, and so does editing in the dev hub. Try editor changes on a throwaway hub instead:
  `PAGEFELLOW_PORT=8797 PAGEFELLOW_CONTENT=<a copy of the content folder> uv run pagefellow`.

The dev hub picks changes up by itself: its backend (`pagefellow-dev`, port 8791) restarts on Python changes, and
its frontend (`pagefellow-dev-web`) rebuilds on save. Logs: `journalctl --user-unit pagefellow-dev --user-unit pagefellow-dev-web -f`.
