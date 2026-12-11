#!/usr/bin/env bash
# Every check a commit passes before it goes live: ruff, ty, pytest, Prettier, oxlint, tsc, vitest, the
# build, the browser tests (Playwright) and the generated API types. deploy/deploy.sh runs it; run it
# yourself when a change is done, in whichever checkout the change is.
#
#   deploy/check.sh           all of them; code that passed before isn't checked again
#   deploy/check.sh --again   … is checked again all the same
#
# What passed is remembered by its content (the commit's tree: every file as it is), in the
# repository's own .git, which its worktrees share. So a commit checked in a worktree and then
# fast-forwarded onto dev deploys without the minutes of checks. Only a clean checkout is remembered:
# with uncommitted changes the checks run, and count for nothing later.
#
# The browser tests take most of the time, and a Raspberry Pi 5's four cores carry two of them at once
# and no more (three were slower, and failed). So the rest runs beside them where it can; nothing is left out.
set -euo pipefail

again=
[[ ${1:-} == --again ]] && again=1
cd "$(dirname "$0")/.."
root=$PWD
name=$(sed -n 's/^SHORT_NAME = "\(.*\)"$/\1/p' src/pagefellow/brand.py)  # pagefellow, or a fork's own: its units and folders go by it

step() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

tree=$(git rev-parse 'HEAD^{tree}')
passed=$(git rev-parse --path-format=absolute --git-common-dir)/pagefellow-checked
clean() { [[ -z $(git status --porcelain) ]]; }

if clean && [[ -z $again ]] && grep -qs "^$tree " "$passed"; then
  echo "Already checked: $(git rev-parse --short HEAD) has what passed on $(grep "^$tree " "$passed" | tail -1 | cut -d' ' -f2-) (deploy/check.sh --again checks it again)"
  exit 0
fi
remember=
clean && remember=1

# However it ends: pytest isn't left running, and the dev hub's builder runs again.
builder= pytest= log=
tidy() {
  [[ -z $pytest ]] || kill "$pytest" 2>/dev/null || true
  [[ -z $log ]] || rm -f "$log"
  [[ -z $builder ]] || systemctl --user start "$name-dev-web"
}
trap tidy EXIT

# The dev hub's builder writes the same web/dist as the build below: it stops for as long as this checkout
# is built and tested.
if [[ $root == "${PAGEFELLOW_DEV:-$HOME/projects/$name/dev}" ]] && systemctl --user -q is-active "$name-dev-web" 2>/dev/null; then
  systemctl --user stop "$name-dev-web"
  builder=1
fi

step "Quick checks: format, lint, types"  # a slip in the formatting fails in seconds, not after the tests
uv run ruff check -q
uv run ruff format --check -q
uv run ty check -q
(cd web && npm run format:check --silent && npm run lint --silent && npx tsc --noEmit)

step "pytest, beside the rest"
log=$(mktemp)
uv run pytest -q >"$log" 2>&1 &
pytest=$!

step "vitest, the build, and a real browser against a throwaway hub"
(cd web && npm test --silent && npx vite build --logLevel warn)
# One more try for a test that fails: on a busy Pi one in 171 sometimes does, and a whole run more costs
# minutes. Playwright names those as flaky at the end; a test that fails twice fails the check.
(cd web && npx playwright test --retries=1)

step "pytest's result"
wait $pytest || { cat "$log"; pytest=; die "pytest failed"; }
pytest=
tail -1 "$log"

# The frontend's API types are generated from the backend; they must be current.
(cd web && npm run gen:api --silent >/dev/null 2>&1)
git diff --quiet -- web/src/api.gen.ts || die "web/src/api.gen.ts was out of date (regenerated now): commit it, then check again"

# What ran is what was there at the start, or nothing is known about either.
[[ $(git rev-parse 'HEAD^{tree}') == "$tree" ]] || die "the checkout moved to another commit while it was checked: check again"
if [[ -n $remember ]] && clean; then
  echo "$tree $(date '+%Y-%m-%d %H:%M') as $(git rev-parse --short HEAD)" >>"$passed"
  tail -n 200 "$passed" >"$passed.new" && mv "$passed.new" "$passed"
  step "All checks passed: $(git rev-parse --short HEAD), remembered"
else
  step "All checks passed, with uncommitted changes: not remembered"
fi
