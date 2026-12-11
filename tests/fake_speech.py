"""Stands in for the speech program (`pagefellow/recordings/speech.py`): no models, the same conversation. It
hears a tone as a word: a tenth of a second of sound at level n (of 32767) is "n"; silence ends a piece.
`listen [crash-at-seconds file]`: stops by itself once it has heard that much, the first time (`file` says it did).
`slow`: listens, at twenty times the speed of talking. `decode`: takes only a sound like Pagefellow's own, made in 2026."""

import json
import shutil
import sys
import time
from pathlib import Path

TENTH = 3200  # bytes


def say(**message) -> None:
    print(json.dumps(message), flush=True)


def piece(number: int, start: float, end: float, words: list[str], live: bool) -> int:
    times = {"piece": number, "start": round(start, 2), "end": round(end, 2), "quiet": 0.0}
    if live:
        say(**times, text=" ".join(words), better=False)
    say(**times, text="Said " + " ".join(words) + ".", better=True)
    return number + 1


def listen(crash_at: float | None = None, crashed: Path | None = None, slow: float = 0) -> None:
    say(ready=True)
    heard, at, start, words, number, total, live = b"", 0.0, 0.0, [], 0, 0.0, True
    while head := sys.stdin.buffer.read(5):
        data = sys.stdin.buffer.read(int.from_bytes(head[1:], "little"))
        ended = head[:1] == b"E"
        live = live and head[:1] != b"A"  # all of it was said already
        heard += data
        while len(heard) >= TENTH or (ended and heard):
            tenth, heard = heard[:TENTH], heard[TENTH:]
            time.sleep(slow)
            level = int.from_bytes(tenth[:2], "little", signed=True)
            at += len(tenth) / 32000
            total += len(tenth) / 32000
            if crash_at and crashed and total >= crash_at and not crashed.exists():
                crashed.touch()
                sys.exit("crashed, as asked")
            if level:
                words.append(str(level))
                if live:
                    say(live=" ".join(words))
            if words and not level:
                number, start = piece(number, start, at, words, live), at
                words = []
        if ended and words:
            number, start = piece(number, start, at, words, live), at
        if ended:
            say(done=True)
            heard, at, start, words, live = b"", 0.0, 0.0, [], True


match sys.argv[1:]:
    case ["listen"]:
        listen()
    case ["slow"]:
        listen(slow=0.005)
    case ["listen", seconds, file]:
        listen(float(seconds), Path(file))
    case ["decode", source, target]:
        if Path(source).read_bytes()[:4] != b"RIFF":
            sys.exit("some detail\nIt isn't a sound Pagefellow can read")
        shutil.copy(source, target)
        say(made="2026-12-09T14:30:00.000000Z")
    case ["encode", source, target]:
        shutil.copy(source, target)
    case ["broken"]:
        sys.exit("no models here")
