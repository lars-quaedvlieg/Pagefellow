"""Recordings on disk: `<content>/.recordings/<id>/`, beside the pages but not in their history, so that
deleting one really deletes it (the pages' git keeps everything it ever had).

- `sound.wav` — the sound as it came in (16 kHz, 16 bits, one channel: 115 MB an hour), until
  `sound.ogg`, the same made small, takes its place.
- `shared` — a file from another recorder (shared to Pagefellow, or chosen in it), until `sound.wav` is made of it.
- `text.jsonl` — what was said, a piece a line, as the better model has it.
- `recording.json` — when it started, how long it is once it has stopped, its page once that's made, and
  how writing that up went (`About`); or that it's a dictation, said into a box in the app, and never a page.
- `lock` — held by the hub that's working on it: dev and prod share the pages, and these.
"""

import fcntl
import json
import re
import shutil
import struct
from collections.abc import Iterator
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

from pagefellow.pages import write_whole
from pagefellow.recordings.schemas import RecordingPiece

FOLDER = ".recordings"
RATE = 16000  # samples a second
BYTES = 2  # a sample
HEADER = 44
BIGGEST = 1 << 30  # bytes of a file from another recorder: some ten hours
ID = re.compile(r"[a-z0-9]{12,40}")


class RecordingNotFound(LookupError):
    def __init__(self, id_: str):
        super().__init__(f"No recording '{id_}'")


class InvalidRecording(ValueError):
    def __init__(self, id_: str):
        super().__init__(f"'{id_}' can't be a recording's id")


class TooBig(ValueError):
    def __init__(self) -> None:
        super().__init__(f"A sound file can be at most {BIGGEST >> 30} GB")


class InUse(RuntimeError):
    def __init__(self, id_: str):
        super().__init__(f"Another hub is working on recording '{id_}'")


def wav_header(samples: int) -> bytes:
    size = samples * BYTES
    return struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 36 + size, b"WAVE", b"fmt ", 16, 1, 1, RATE, RATE * BYTES, BYTES, 16, b"data", size)


@dataclass(frozen=True)
class About:
    started: str  # ISO, with the device's time zone
    size: int | None = None  # bytes of the file it came as, if it's from another recorder
    samples: int | None = None  # how long it is, once it has stopped
    page: str | None = None  # once it's made
    unfinished: bool = False  # … though not all of it is written down yet: a long one gets its page first
    unlinked: str | None = None  # since when no page has it
    written_up: bool = False  # Claude gave its page a title, a summary and a better text
    tries: int = 0  # times that didn't work
    problem: str | None = None  # … and why, the last time
    place: str | None = None  # the folder Claude would put its page in, until the person says yes or no
    dictation: bool = False  # said into a box in the app: its text goes back there, and it never becomes a page
    dictated: bool = False  # … all of it written down and sent: nothing of it needs keeping


class Recording:
    """One recording's files. Only its own hub, which holds the lock (`held`), changes them."""

    def __init__(self, folder: Path):
        self.folder = folder
        self.id = folder.name
        self.wav = folder / "sound.wav"
        self.ogg = folder / "sound.ogg"
        self.shared = folder / "shared"
        self._lock = None

    @property
    def address(self) -> str:
        """Where the app finds the sound: what its page links to."""
        return f"/{FOLDER}/{self.id}.ogg"

    @property
    def about(self) -> About:
        try:
            known = json.loads((self.folder / "recording.json").read_text())
            return About(**{key: value for key, value in known.items() if key in About.__dataclass_fields__})  # a newer hub's too
        except (FileNotFoundError, NotADirectoryError):
            raise RecordingNotFound(self.id) from None

    def note(self, **changes: object) -> None:
        about = {**asdict(self.about), **changes} if (self.folder / "recording.json").exists() else changes
        write_whole(self.folder / "recording.json", json.dumps(about))

    # ---- The lock ----------------------------------------------------------------------------------

    def hold(self) -> None:
        if self._lock:
            return
        lock = (self.folder / "lock").open("w")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            raise InUse(self.id) from None
        self._lock = lock

    def let_go(self) -> None:
        if self._lock:
            self._lock.close()
            self._lock = None

    # ---- The sound -----------------------------------------------------------------------------------

    @property
    def samples(self) -> int:
        """How much of the sound is here."""
        try:
            return max(0, self.wav.stat().st_size - HEADER) // BYTES
        except FileNotFoundError:
            return 0

    def add(self, sound: bytes) -> int:
        """The next of the sound; how much there is then. Whole samples, always."""
        with self.wav.open("ab") as file:
            if file.tell() < HEADER:
                file.truncate(0)
                file.write(wav_header(0))
            else:
                file.truncate(HEADER + self.samples * BYTES)  # half a sample, if Pagefellow was stopped while writing
            file.write(sound[: len(sound) // BYTES * BYTES])
        return self.samples

    def add_shared(self, start: int, part: bytes) -> int:
        """The next of a file from another recorder, from byte `start`; how much there is then. What would
        leave a gap isn't taken, and what's here already is skipped."""
        with self.shared.open("ab") as file:
            have = file.tell()
            if start <= have:
                file.write(part[have - start :])
            return file.tell()

    @property
    def all_shared(self) -> bool:
        """Whether that file is here, all of it, and still has to be read."""
        size = self.about.size
        return size is not None and self.shared.is_file() and self.shared.stat().st_size >= size

    def sound(self, start: int, most: int) -> bytes:
        with self.wav.open("rb") as file:
            file.seek(HEADER + start * BYTES)
            return file.read(min(most, self.samples - start) * BYTES)

    def close_sound(self) -> None:
        """It's all there: the file says so too (players need it to)."""
        with self.wav.open("r+b") as file:
            file.write(wav_header(self.samples))

    @property
    def to_play(self) -> Path:
        for file in (self.ogg, self.wav):
            if file.is_file():
                return file
        raise RecordingNotFound(self.id)

    # ---- The text ------------------------------------------------------------------------------------

    def write_down(self, piece: RecordingPiece) -> None:
        with (self.folder / "text.jsonl").open("a") as file:
            file.write(piece.model_dump_json() + "\n")

    def text(self) -> list[RecordingPiece]:
        pieces = []
        try:
            lines = (self.folder / "text.jsonl").read_text().splitlines()
        except FileNotFoundError:
            return []
        for line in lines:
            try:
                pieces.append(RecordingPiece.model_validate_json(line))
            except ValueError:  # Pagefellow stopped halfway through a line: that piece is done again
                break
        return pieces

    @property
    def touched(self) -> float:
        """When its sound or what's known of it last changed (a timestamp); 0 if neither is there."""
        files = (self.wav, self.shared, self.folder / "recording.json")
        return max((file.stat().st_mtime for file in files if file.exists()), default=0)

    def delete(self) -> None:
        self.let_go()
        shutil.rmtree(self.folder, ignore_errors=True)


class RecordingStore:
    def __init__(self, content: Path):
        self.root = content / FOLDER

    def _folder(self, id_: str) -> Path:
        if not ID.fullmatch(id_):
            raise InvalidRecording(id_)
        return self.root / id_

    def get(self, id_: str) -> Recording:
        recording = Recording(self._folder(id_))
        _ = recording.about  # RecordingNotFound if it isn't there
        return recording

    def begin(self, id_: str, started: datetime, dictation: bool = False) -> Recording:
        """A new recording, or the one that's there (the app's connection came back). The app chooses its
        id, so that one begun without a connection is the same one later. Whether it's a dictation is said
        when it begins."""
        folder = self._folder(id_)
        if not self.root.is_dir():
            self.root.mkdir(parents=True)
            (self.root / ".gitignore").write_text("# Recordings: not in the pages' history, so deleting one really deletes it.\n*\n")
        recording = Recording(folder)
        folder.mkdir(exist_ok=True)
        if not (folder / "recording.json").exists():
            recording.note(started=started.isoformat(timespec="seconds"), **({"dictation": True} if dictation else {}))
        return recording

    def every(self) -> Iterator[Recording]:
        for folder in sorted(self.root.iterdir()) if self.root.is_dir() else []:
            if ID.fullmatch(folder.name) and (folder / "recording.json").is_file():
                yield Recording(folder)
