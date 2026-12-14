"""The recordings' part of the API: what's known of one that's a page, and what goes over the connection
of one that's under way (`/api/recordings/<id>/live`), besides the sound itself (binary: 4 bytes,
little-endian, which sample of the recording it starts at; then 16 kHz, 16 bits, one channel)."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, NonNegativeInt

# ---- A recording that's a page (`/api/recordings/<id>`) ------------------------------------------------


class RecordingPlace(BaseModel):
    """The folder Claude would put its page in."""

    path: str
    title: str  # with the folders it's in: "Projects / House"
    shared: bool  # others can read what's in it: the person is told, before a recording goes there


class RecordingProgress(BaseModel):
    """How far writing down a long one is, in seconds of it."""

    done: float
    total: float


class RecordingState(BaseModel):
    """What there is to know of a recording beside its page."""

    page: str | None  # None: it isn't made yet (a file from another recorder is read first)
    heard: RecordingProgress | None  # it's being written down still
    writing: bool  # Claude is writing it up now: a title, a summary, a better text
    problem: str | None  # why that didn't work; without a page, why Pagefellow can't read the file
    place: RecordingPlace | None  # a folder it may belong in: the person says yes or no


class RecordingFile(BaseModel):
    """A file from another recorder, on its way to Pagefellow in parts."""

    have: int  # bytes Pagefellow has: the next part starts there


class RecordingMoved(BaseModel):
    page: str  # where it is now


# ---- From the app ------------------------------------------------------------------------------------


class RecordingStart(BaseModel):
    type: Literal["start"] = "start"
    started: datetime  # when, with the device's time zone: the page says it as it was there
    # Said into a box in the app (a comment, a reply): its text is for there. It never becomes a page, and
    # nothing of it is kept once it's all written down.
    dictation: bool = False


class RecordingStop(BaseModel):
    type: Literal["stop"] = "stop"
    samples: NonNegativeInt  # how long it is: Pagefellow waits until it has all of it


FromApp = Annotated[RecordingStart | RecordingStop, Field(discriminator="type")]

# ---- From Pagefellow ------------------------------------------------------------------------------------


class RecordingHave(BaseModel):
    """The sound Pagefellow has, on its disk: the app sends what's after it, and may let go of what's before."""

    type: Literal["have"] = "have"
    samples: int


SpeechState = Literal["starting", "on", "waiting", "off"]


class RecordingSpeech(BaseModel):
    """How the text is coming: `starting` (the models load; the sound is kept meanwhile), `on`, `waiting`
    (another recording goes first), `off` (it can't be had: `problem`; the sound is still kept)."""

    type: Literal["speech"] = "speech"
    state: SpeechState
    problem: str | None = None


class RecordingWords(BaseModel):
    """The words being said, since the last piece."""

    type: Literal["words"] = "words"
    text: str


class RecordingPiece(BaseModel):
    """What was said up to a pause: first as it was heard live, then (`better`) as the better model has it."""

    type: Literal["piece"] = "piece"
    start: float  # seconds into the recording
    end: float
    quiet: float = 0  # the silence it starts with
    text: str
    better: bool


class RecordingMade(BaseModel):
    """It's a page now."""

    type: Literal["made"] = "made"
    page: str


class RecordingDictated(BaseModel):
    """A dictation is all written down: its text is the pieces sent (`better`). The app lets go of it then."""

    type: Literal["dictated"] = "dictated"


FromHub = RecordingHave | RecordingSpeech | RecordingWords | RecordingPiece | RecordingMade | RecordingDictated
MESSAGES = [
    RecordingStart,
    RecordingStop,
    RecordingHave,
    RecordingSpeech,
    RecordingWords,
    RecordingPiece,
    RecordingMade,
    RecordingDictated,
]
