"""Signing in: who a request from outside the machine comes from. A part that can be swapped.

Pagefellow has no log-in page of its own. Something in front of it signs people in (Cloudflare Access is
the one it ships with: `pagefellow.signin.cloudflare`), and Pagefellow asks it three things, which is all of
`SignIn`:

- `who`: whose request is this? Their email, or None (turned away).
- `let_in`, `waiting`: these people are named in Pagefellow's shares: may they sign in? Who can't yet?
- `name`: what it's called, for what the app says.

Everything after that is Pagefellow's own, and the same for every sign-in: the person's email gets the
whole hub, any other email the guest routes, with what's shared with it (`pagefellow.front_door`,
`pagefellow.sharing.guests`, `pagefellow.sharing`); the sign-in is told of the shares' people after each change and every
minute (`pagefellow.sharing.guest_list`).

As it is here, `SignIn` is a hub without one: nobody comes in from outside, and Pagefellow is the
person's, on the machine itself. Which one a hub has is `pagefellow.signin.config` (`PAGEFELLOW_SIGNIN`); only what
puts Pagefellow together (`pagefellow.app`) reaches past this module: a test sees to that.

Another one is a class and a line in a package's `pyproject.toml`:

    class Proxy(SignIn):
        name = "the proxy"

        async def who(self, visitor):
            return visitor.headers.get("x-forwarded-email")

    [project.entry-points."pagefellow.signin"]
    proxy = "my_package:Proxy"          # then: PAGEFELLOW_SIGNIN=proxy

That one believes a plain header, which is safe only if nothing but the proxy can reach the sign-in's
port (`PAGEFELLOW_PUBLIC_PORT`): any program on the machine, or a web page open in a browser on it, can send
that header too, and be whoever it names. The safe way is a token the proxy signs and the sign-in checks,
as Cloudflare Access's is (`pagefellow.signin.cloudflare`).
"""

from collections.abc import Collection
from collections.abc import Set as AbstractSet

from starlette.requests import HTTPConnection

__all__ = ["NotSetUp", "SignIn", "normal"]

_LOWER = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")


def normal(email: str) -> str:
    """An email as Pagefellow keeps and compares it: without spaces around it, its letters A to Z lowercase.
    Only those: Unicode's case rules make different emails equal (`casefold` turns `ß` into `ss`, `ﬁ`
    into `fi`; `lower` the Kelvin sign into `k`), and one that came out equal to the person's would get
    the whole hub."""
    return email.strip(" \t\r\n").translate(_LOWER)


class NotSetUp(ValueError):
    """The environment asks for a sign-in, but doesn't say all it needs."""


class SignIn:
    """What Pagefellow asks of its sign-in; as it is, a hub without one."""

    name = ""  # what it's called, as the app says it ("Cloudflare Access"). Every sign-in has one: without, this is none

    def __init__(self, owner: str = ""):
        """`owner`: the person's email (`PAGEFELLOW_OWNER`). Whoever signs in with it gets the whole hub."""
        self.owner = normal(owner)

    @property
    def on(self) -> bool:
        """Pagefellow has a sign-in: people can come in from outside the machine."""
        return bool(self.name)

    async def who(self, visitor: HTTPConnection) -> str | None:
        """Whose request (or WebSocket) this is: the email they signed in with, or None, and they're
        turned away. Only what the sign-in vouches for: Pagefellow takes the answer as it is."""
        return None

    async def let_in(self, guests: AbstractSet[str]) -> None:
        """The people Pagefellow's shares name now (their emails, lowercase; never the person's): these, and
        only these, may sign in as guests. Told after a share changes and every minute, so being told the
        same again must cost little. A sign-in that decides by rules of its own leaves this as it is; one
        that can't do it now raises, and Pagefellow tells it again later."""

    def waiting(self, guests: Collection[str]) -> list[str] | None:
        """Those of `guests` it won't let sign in yet, as far as it knows (the app says so beside their
        names); None if it doesn't keep track."""
        return None
