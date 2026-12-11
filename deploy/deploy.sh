#!/usr/bin/env bash
# Deploy Pagefellow: check the dev branch, move main (= prod) to it, build, restart.
# If the new version doesn't answer, roll back to the previous one.
#
#   deploy/deploy.sh
#
# The checks (deploy/check.sh: every test there is) take about seven minutes on the Pi, and code that
# passed them before isn't checked again: a commit checked when its work was done is live half a minute
# after this starts.
#
# Dev:  ~/projects/pagefellow/dev   on branch dev  — where you work (hub-dev.example.com)
# Prod: ~/projects/pagefellow/prod  on branch main — what hub.example.com runs; never edit it
set -euo pipefail

NAME=$(sed -n 's/^SHORT_NAME = "\(.*\)"$/\1/p' "$(dirname "${BASH_SOURCE[0]}")/../src/pagefellow/brand.py")  # pagefellow, or a fork's own
DEV=${PAGEFELLOW_DEV:-$HOME/projects/$NAME/dev}
PROD=${PAGEFELLOW_PROD:-$HOME/projects/$NAME/prod}
HEALTH=http://127.0.0.1:8790/api/tree
UNIT=$HOME/.config/systemd/user/$NAME.service
AGENTS=$HOME/.config/systemd/user/$NAME-agents.slice  # the agent runs' shared memory ceiling

step() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# What gets deployed is a commit, not a folder: so dev must be committed.
cd "$DEV"
[[ $(git branch --show-current) == dev ]] || die "$DEV isn't on the dev branch"
[[ -z $(git status --porcelain) ]] || die "uncommitted changes in $DEV: commit them first"
checked=$(git rev-parse HEAD)  # this commit goes live, also if dev moves on while it's checked
commit=$(git rev-parse --short HEAD)

# Other agents' work on the Pi mustn't hold a deploy up: its checks run in a group of their own that gets
# ten times a run's share of the processor (measured: beside four busy processes the same work took 8%
# longer so, and twice as long without). Where systemd can't do that, they run as they are.
first() {
  if systemd-run --user --scope -q --slice="$NAME-agents.slice" -p CPUWeight=1000 true 2>/dev/null; then
    systemd-run --user --scope -q --slice="$NAME-agents.slice" -p CPUWeight=1000 "$@"
  else
    "$@"
  fi
}

step "Checking dev ($commit)"
first deploy/check.sh

cd "$PROD"
previous=$(git rev-parse --short HEAD)
[[ $previous != "$commit" ]] || { echo "prod is already at $commit"; exit 0; }

# Build next to the live files, then swap them in: never a moment without a frontend.
build() {
  uv sync -q --frozen --no-dev
  if [[ ! -d web/node_modules ]] || ! git diff --quiet "$1" HEAD -- web/package-lock.json; then
    (cd web && npm ci --silent)
  fi
  (cd web && npx vite build --outDir dist.new --emptyOutDir --logLevel warn)
  rm -rf web/dist.old
  [[ ! -d web/dist ]] || mv web/dist web/dist.old
  mv web/dist.new web/dist
  rm -rf web/dist.old
}

restart() {
  # The service file comes with the code; make sure systemd runs prod's copy.
  if [[ $(readlink "$UNIT" 2>/dev/null) != "$PROD/deploy/$NAME.service" ]]; then
    systemctl --user disable -q "$NAME" 2>/dev/null || true
    systemctl --user link -q "$PROD/deploy/$NAME.service"
    systemctl --user enable -q "$NAME"
  fi
  if [[ $(readlink "$AGENTS" 2>/dev/null) != "$PROD/deploy/$NAME-agents.slice" ]]; then
    rm -f "$AGENTS"
    systemctl --user link -q "$PROD/deploy/$NAME-agents.slice"
  fi
  systemctl --user daemon-reload
  systemctl --user restart "$NAME"
}

healthy() {
  for _ in $(seq 20); do
    curl -fs -o /dev/null "$HEALTH" && return 0
    sleep 0.5
  done
  return 1
}

step "Deploying $previous → $commit"
git merge --ff-only -q "$checked"  # refuses if main has commits dev lacks (never commit on main)
build "$previous"
restart

if ! healthy; then
  step "Not healthy: rolling back to $previous"
  git reset --hard -q "$previous"
  build "$commit"
  restart
  healthy || die "the previous version doesn't answer either: journalctl --user-unit $NAME -n 50"
  die "deploy of $commit failed, rolled back to $previous (logs: journalctl --user-unit $NAME -n 50)"
fi

step "Live: $commit"
# The copy on origin comes after: without it (no right to push there, no connection) the deploy stands.
git -C "$DEV" push -q origin dev main || echo "Live, but origin didn't take the push (why is above): push dev and main again later." >&2
