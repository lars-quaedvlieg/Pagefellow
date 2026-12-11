"""How a hub records, from its environment. Not at all, unless it's told to:

- `PAGEFELLOW_SPEECH` — the folder with the speech models (`uv run src/pagefellow/recordings/speech.py models <folder>`
  downloads them). Not set: no recordings. Or a program of your own that talks like `speech.py` (a
  `.py` file: the tests have one, without models).
- `PAGEFELLOW_RECORDINGS` — the folder of pages new recordings go in ("recordings").
- `PAGEFELLOW_WRITE_UP` — the Claude model that gives a recording its title, summary and to-dos, and corrects its
  text (`claude-sonnet-5-5`): the text goes to Claude, through Claude Code on this machine. Not set: the
  page has what was heard. Or a program that stands in for Claude Code (a `.py` file). Something else
  that writes them up is a `pagefellow.recordings.write_up.Writer`, made by `RecordingsConfig.writer`.
"""

import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

from pagefellow.connectors.scripts import uv
from pagefellow.environment import BadSetting
from pagefellow.recordings.claude import ClaudeCode
from pagefellow.recordings.speech import MODELS
from pagefellow.recordings.write_up import Writer

SPEECH = Path(__file__).with_name("speech.py")


def program(*arguments: str) -> tuple[str, ...]:
    """The speech program, in an environment of its own (its packages are in the file, uv keeps them)."""
    return (uv(), "run", "--quiet", "--script", str(SPEECH), *arguments)


@dataclass(frozen=True)
class RecordingsConfig:
    listen: tuple[str, ...]  # the command that turns sound into text (`speech.py listen`)
    encode: tuple[str, ...] = field(default_factory=lambda: program("encode"))  # … that makes a recording small: + its file, the small one
    decode: tuple[str, ...] = field(default_factory=lambda: program("decode"))  # … that reads another recorder's: + it, the sound
    folder: str = "recordings"  # where the pages go
    claude: tuple[str, ...] = ("claude",)  # Claude Code
    model: str | None = None  # what it writes a recording up with (`pagefellow.recordings.write_up`); None: it doesn't

    def writer(self) -> Writer | None:
        """What writes this hub's recordings up (one for Pagefellow: it keeps how many write at once), if anything does."""
        return ClaudeCode(self.claude, self.model) if self.model else None

    @classmethod
    def from_environment(cls) -> "RecordingsConfig | None":
        models = os.environ.get("PAGEFELLOW_SPEECH", "")
        if not models:
            return None
        folder = os.environ.get("PAGEFELLOW_RECORDINGS") or "recordings"
        model = os.environ.get("PAGEFELLOW_WRITE_UP") or None
        stand_in = model and model.endswith(".py")  # a program that stands in for Claude Code (the tests')
        claude = (sys.executable, str(Path(model).resolve())) if stand_in else cls.claude
        at = Path(models).expanduser()
        if at.suffix == ".py":
            listen, encode, decode = ((sys.executable, str(at), part) for part in ("listen", "encode", "decode"))
            return cls(listen=listen, encode=encode, decode=decode, folder=folder, claude=claude, model=model)
        missing = [name for name in MODELS if not (at / name / "tokens.txt").is_file()]
        if missing:
            raise BadSetting(
                f"PAGEFELLOW_SPEECH is '{models}', without the speech models ({', '.join(missing)}): see pagefellow.recordings.config"
            )
        return cls(listen=program("listen", str(at)), folder=folder, claude=claude, model=model)
