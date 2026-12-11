"""Which sign-in a hub has, from its environment. None, unless it's told:

- `PAGEFELLOW_SIGNIN` — not set: none. Pagefellow is served on the machine itself only, and whoever reaches it
  is the person. `cloudflare`: Cloudflare Access (`pagefellow.signin.cloudflare`, with settings of its own).
  Or any other that's installed: a package adds one under `[project.entry-points."pagefellow.signin"]`, a
  name for something that takes the person's email and gives a `SignIn`.
- `PAGEFELLOW_OWNER` — the person's email: whoever signs in with it gets the whole hub, anyone else what's
  shared with them.
- `PAGEFELLOW_PUBLIC_PORT` — the port the sign-in's traffic comes in on, where every request is asked who
  it's from (`pagefellow.main`). Pagefellow's own port stays the person's, for agents and tools on the machine.
"""

import os
from importlib.metadata import entry_points

from pagefellow.signin import NotSetUp, SignIn

ENTRY_POINT_GROUP = "pagefellow.signin"


def from_environment() -> SignIn:
    name = os.environ.get("PAGEFELLOW_SIGNIN", "").strip()
    if not name:
        return SignIn()
    owner = os.environ.get("PAGEFELLOW_OWNER", "").strip()
    if not owner:
        raise NotSetUp("PAGEFELLOW_SIGNIN needs PAGEFELLOW_OWNER: the email you sign in with (whoever has it gets the whole hub)")
    known = {entry.name: entry for entry in entry_points(group=ENTRY_POINT_GROUP)}
    if name not in known:
        raise NotSetUp(f"PAGEFELLOW_SIGNIN is '{name}'; the sign-ins installed here are: {', '.join(sorted(known)) or 'none'}")
    signin = known[name].load()(owner)
    if not isinstance(signin, SignIn) or not signin.on:
        raise TypeError(f"entry point {name!r} ({known[name].value}) didn't give a SignIn with a name")
    return signin
