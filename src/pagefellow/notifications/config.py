"""How a hub notifies, from its environment. Not at all, unless it's told to:

- `PAGEFELLOW_PUSH_KEY` — the file with this hub's key for notifications (a P-256 private key, PEM), which
  signs every message it sends to a browser's push service (VAPID). Pagefellow makes it there the first
  time, readable only by its owner. Keep it: devices subscribe with its public half, so a new key means
  turning notifications on again on each device. Two hubs on one content folder (dev and prod) share
  their devices, so they need the same file.
"""

import os
from dataclasses import dataclass
from pathlib import Path

import httpx2


@dataclass(frozen=True)
class NotificationsConfig:
    key: Path  # the private key's file; made if it isn't there
    transport: httpx2.AsyncBaseTransport | None = None  # how messages reach push services (tests: a stand-in for them)

    @classmethod
    def from_environment(cls) -> "NotificationsConfig | None":
        key = os.environ.get("PAGEFELLOW_PUSH_KEY", "")
        return cls(Path(key).expanduser()) if key else None
