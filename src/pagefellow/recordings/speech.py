# /// script
# requires-python = ">=3.11"
# dependencies = ["sherpa-onnx==2.0.4", "numpy>=2", "soundfile>=0.13", "av>=19,<20"]
# ///
"""Speech to text on this machine: a program of its own, which Pagefellow starts with `uv run` when someone records.

- `speech.py listen <models>`: text as it's spoken. Sound comes in on stdin, answers go out on stdout,
  one JSON object a line. Two models work together: a quick one writes the words while they're said
  (it has to choose before it has heard the rest), and a better one does each piece again once there's a
  pause. The better one runs in a process of its own at a lower priority, so the words never wait for it.

  In: a letter, a length (4 bytes, little-endian), and that many bytes. `S` sound (16 kHz, 16 bits, one
  channel), `E` the recording ends here (no bytes): what's left is finished, then `{"done": true}`, and
  the next `S` starts another one. `A` before its first `S` (no bytes): all of it was said already, nobody
  waits for the words. Only the better model hears it then, in about half the time.
  Out: `{"ready": true}` once the models are loaded; `{"live": text}`, the words since the last piece;
  `{"piece": n, "start": s, "end": s, "quiet": s, "text": …, "better": false}` at a pause (`quiet`: the
  silence it starts with, in seconds), and again with `"better": true`; `{"done": true}`.
- `speech.py decode <in> <out.wav>`: the sound of a file from another recorder (m4a, mp3, ogg, amr, …) as
  Pagefellow keeps it; says when it was made, if the file does: `{"made": "2026-12-10T15:42:22Z"}`, or null.
- `speech.py encode <in.wav> <out.ogg>`: a recording made small (Opus, about 14 MB an hour).
- `speech.py models <folder>`: downloads the models (1 GB, 1.3 GB unpacked), checked against their hashes.
"""

import hashlib
import itertools
import json
import multiprocessing as mp
import os
import queue
import re
import sys
import tarfile
import threading
import time
import urllib.request
import wave
from pathlib import Path

RATE = 16000  # samples a second
PAUSE = 0.6  # seconds of silence that end a piece
LONGEST = 25.0  # a piece without a pause is cut here, at its quietest moment near the end
LOOK_BACK = 4.0  # … looked for this far back
LATE = 1.2  # a pause is noticed up to this late: the next word may have begun
ENOUGH = 20.0  # with all of it there already, pieces are about this long, cut at their quietest moment
NOT_BEFORE = 8.0  # … after this
AHEAD = 4  # … and this many wait for the better model at most: an hour of sound is a lot of memory
SILENT = 0.004  # a tenth of a second quieter than this (of 1) is silence, whatever the rest is like

BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
# The models' folders. Another model gets another one, so two versions of Pagefellow can share where they are.
LIVE, BETTER = "live", "parakeet-ultra"
MODELS = {  # folder → archive, its SHA-256
    LIVE: (
        "sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11.tar.bz2",
        "c6bf5e0df765f9d5b43bc9e0536d4b4b3e7d40bdf5ecf13e45f134c51c05ae3a",
    ),
    BETTER: (
        "sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8.tar.bz2",
        "d216b71d7f628b3f2f2a20ee7ead39ff0b075984959eb4bf6ddf8dc8da737c09",
    ),
}
FILES = ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt")

out = threading.Lock()


def say(**message) -> None:
    with out:
        sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def parts(models: str, which: str) -> dict[str, str]:
    encoder, decoder, joiner, tokens = (str(Path(models) / which / file) for file in FILES)
    return {"encoder": encoder, "decoder": decoder, "joiner": joiner, "tokens": tokens}


def tidy(text: str) -> str:
    """Without the language the live model writes after a sentence (`<nl-NL>`)."""
    return re.sub(r"\s+", " ", re.sub(r"<[^<>\s]{2,12}>", " ", text)).strip()


def loudness(sound):
    """How loud each tenth of a second is."""
    import numpy as np

    step = RATE // 10
    whole = len(sound) // step * step
    return np.sqrt((sound[:whole].reshape(-1, step) ** 2).mean(1)) if whole else np.zeros(0)


def quiet_at_start(sound) -> float:
    """The seconds of silence a piece starts with."""
    import numpy as np

    levels = loudness(sound)
    usual = np.quantile(levels, 0.8) if len(levels) else 0  # not its loudest: that may be a knock on the table
    heard = np.flatnonzero(levels > max(SILENT, 0.2 * usual))
    return float(heard[0]) / 10 if len(heard) else len(sound) / RATE


def better(models: str, inbox, outbox) -> None:
    """The better model, in its own process: pieces of sound in, their text out."""
    import sherpa_onnx

    os.nice(10)  # the words being said go first
    recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(**parts(models, BETTER), num_threads=2, model_type="nemo_transducer")
    outbox.put("ready")
    while (job := inbox.get()) is not None:
        if job == "end":
            outbox.put("end")
            continue
        number, sound = job
        stream = recognizer.create_stream()
        stream.accept_waveform(RATE, sound)
        recognizer.decode_stream(stream)
        outbox.put((number, stream.result.text.strip()))


class Listener:
    """One recording after another: the words as they come, and its pieces."""

    def __init__(self, models: str, pieces):
        import sherpa_onnx

        self.recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
            **parts(models, LIVE),
            num_threads=2,
            enable_endpoint_detection=True,
            rule1_min_trailing_silence=2.4,  # nothing said at all
            rule2_min_trailing_silence=PAUSE,
            rule3_min_utterance_length=1e9,  # `LONGEST` is ours: at a quiet moment, not in a word
        )
        self.pieces = pieces  # where the better model gets them
        self.waiting: dict[int, dict] = {}  # pieces it has, by number
        self.number = 0
        self.begin()

    def begin(self) -> None:
        import numpy as np

        self.stream = self.recognizer.create_stream()
        self.stream.set_option("language", "auto")
        self.stream.accept_waveform(RATE, np.zeros(RATE // 2, "float32"))  # else it misses the first words
        self.sound = np.zeros(0, "float32")  # since the last piece
        self.start = 0  # where that is, in samples
        self.shown = ""
        self.live = True  # someone waits for the words

    def hear(self, sound) -> None:
        import numpy as np

        self.sound = np.concatenate([self.sound, sound])
        if not self.live:
            if len(self.sound) > ENOUGH * RATE:
                self.cut(self.quietest(ENOUGH - NOT_BEFORE), "")
                while len(self.waiting) > AHEAD:
                    time.sleep(0.05)
            return
        self.stream.accept_waveform(RATE, sound)
        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)
        text = tidy(self.recognizer.get_result(self.stream))
        if text != self.shown:
            self.shown = text
            say(live=text)
        if self.recognizer.is_endpoint(self.stream):
            self.cut(self.quietest(LATE), text)
        elif len(self.sound) > LONGEST * RATE:
            self.cut(self.quietest(LOOK_BACK), text)

    def quietest(self, seconds: float) -> int:
        """The quietest moment in the last `seconds`, as a sample of `self.sound`."""
        since = max(0, len(self.sound) - int(seconds * RATE))
        levels = loudness(self.sound[since:])
        return since + int(levels.argmin()) * (RATE // 10) + RATE // 20 if len(levels) else len(self.sound)

    def cut(self, at: int, text: str) -> None:
        """What was said up to sample `at` is a piece: for the better model, unless it's silence."""
        piece, self.sound = self.sound[:at], self.sound[at:]
        if text or loudness(piece).max(initial=0) > 2 * SILENT:
            here = {"piece": self.number, "start": round(self.start / RATE, 2), "end": round((self.start + at) / RATE, 2)}
            here["quiet"] = round(quiet_at_start(piece), 2)
            self.waiting[self.number] = here
            if self.live:
                say(**here, text=text, better=False)
            self.pieces.put((self.number, piece))
            self.number += 1
        self.start += at
        if self.live:
            self.recognizer.reset(self.stream)
        self.shown = ""

    def end(self) -> None:
        import numpy as np

        text = ""
        if self.live:
            self.stream.accept_waveform(RATE, np.zeros(RATE, "float32"))  # so the last words come out
            self.stream.input_finished()
            while self.recognizer.is_ready(self.stream):
                self.recognizer.decode_stream(self.stream)
            text = tidy(self.recognizer.get_result(self.stream))
        self.cut(len(self.sound), text)
        self.pieces.put("end")


def listen(models: str) -> None:
    import numpy as np

    inbox, outbox = mp.Queue(), mp.Queue()
    worker = mp.Process(target=better, args=(models, inbox, outbox), daemon=True)
    worker.start()
    listener = Listener(models, inbox)
    while True:  # the better model is loaded too (or it died: then so does this)
        try:
            outbox.get(timeout=1)  # "ready", the first thing it says
            break
        except queue.Empty:
            if not worker.is_alive():
                sys.exit("the better model didn't start")

    def answers() -> None:
        while True:
            try:
                answer = outbox.get(timeout=2)
            except queue.Empty:
                if worker.is_alive():
                    continue
                print("the better model stopped", file=sys.stderr, flush=True)
                os._exit(1)  # Pagefellow starts this program again, from the last piece it has
            if answer == "end":
                say(done=True)
            else:
                number, text = answer
                say(**listener.waiting.pop(number), text=text, better=True)

    threading.Thread(target=answers, daemon=True).start()
    say(ready=True)
    pipe = sys.stdin.buffer
    while head := pipe.read(5):
        kind, size = head[:1], int.from_bytes(head[1:], "little")
        if kind == b"S":
            listener.hear(np.frombuffer(pipe.read(size), "<i2").astype("float32") / 32768)
        elif kind == b"A":
            listener.live = False
        elif kind == b"E":
            listener.end()
            listener.begin()
    inbox.put(None)


# What a recorder may give: never a playlist, which could have it read other files, or the network.
FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,mp3,aac,ogg,wav,w64,flac,amr,matroska,webm,caf,aiff,asf"


def decode(source: str, target: str) -> None:
    import av

    try:
        with av.open(source, options={"format_whitelist": FORMATS, "protocol_whitelist": "file"}) as file:
            if not file.streams.audio:
                sys.exit("There's no sound in it")
            stream, smaller = file.streams.audio[0], av.AudioResampler(format="s16", layout="mono", rate=RATE)
            with wave.open(target, "wb") as sound:
                sound.setnchannels(1)
                sound.setsampwidth(2)
                sound.setframerate(RATE)
                for frame in itertools.chain(file.decode(stream), [None]):  # None: the last of it comes out
                    for part in smaller.resample(frame):
                        sound.writeframes(bytes(part.planes[0])[: part.samples * 2])
            say(made=file.metadata.get("creation_time") or stream.metadata.get("creation_time"))
    except av.FFmpegError as error:
        print(error, file=sys.stderr)
        sys.exit("It isn't a sound Pagefellow can read")


def encode(source: str, target: str) -> None:
    import soundfile

    with soundfile.SoundFile(source) as sound:
        rate, channels = sound.samplerate, sound.channels
        with soundfile.SoundFile(target, "w", rate, channels, "OPUS", format="OGG", compression_level=0.9) as small:  # about 32 kbit/s
            for block in sound.blocks(rate * 10, dtype="float32"):
                small.write(block)


def download(folder: str) -> None:
    for name, (archive, expected) in MODELS.items():
        target = Path(folder) / name
        if all((target / file).is_file() for file in FILES):
            print(f"{name}: there already")
            continue
        target.mkdir(parents=True, exist_ok=True)
        file = target / archive
        print(f"{name}: downloading {archive}…", flush=True)
        urllib.request.urlretrieve(BASE + archive, file)  # noqa: S310  # always https: BASE says so
        with file.open("rb") as data:
            if hashlib.file_digest(data, "sha256").hexdigest() != expected:
                sys.exit(f"{archive} isn't the file it should be: kept as {file}, not used")
        with tarfile.open(file) as packed:
            for member in packed.getmembers():
                if (plain := Path(member.name).name) in FILES and (content := packed.extractfile(member)):
                    with (target / plain).open("wb") as unpacked:
                        while block := content.read(1 << 20):
                            unpacked.write(block)
        file.unlink()


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["listen", models]:
            listen(models)
        case ["decode", source, target]:
            decode(source, target)
        case ["encode", source, target]:
            encode(source, target)
        case ["models", folder]:
            download(folder)
        case _:
            sys.exit(__doc__)
