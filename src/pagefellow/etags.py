"""An answer the browser has already isn't sent again.

The app asks again for what it shows whenever something changed, or may have (the connection was gone
for a while), and most of it is as it was: the tree, the sources, the starred pages. So each JSON answer
of the API goes out with a hash of itself, its ETag. The browser keeps the answer and asks with that
hash the next time; where it's still the same, Pagefellow says only that (304). The app needn't know:
`fetch` gives it the answer the browser kept.
"""

import hashlib

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send


class ETags:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "GET" or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return
        has = Headers(scope=scope).get("if-none-match", "")
        head: Message | None = None  # a JSON answer's, held back until its body is here to hash

        async def tagged(message: Message) -> None:
            nonlocal head
            if message["type"] == "http.response.start" and message["status"] == 200 and is_json(message):
                head = message
                return
            if head is not None:
                if not message.get("more_body"):  # whole, as JSON is; anything in parts goes out as it comes
                    digest = hashlib.sha256(message["body"]).hexdigest()[:32]
                    headers = MutableHeaders(scope=head)
                    headers["etag"] = f'W/"{digest}"'  # weak: the same JSON, however it's compressed on the way
                    headers["cache-control"] = "private, no-cache"  # the browser keeps it, and asks every time
                    if digest in has:
                        head["status"] = 304
                        del headers["content-length"]
                        message = {**message, "body": b""}
                await send(head)
                head = None
            await send(message)

        await self.app(scope, receive, tagged)


def is_json(head: Message) -> bool:
    return Headers(scope=head).get("content-type") == "application/json"
