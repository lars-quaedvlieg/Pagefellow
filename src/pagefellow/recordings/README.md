# Recordings — `src/pagefellow/recordings/` (optional)

Talk, and it becomes a page. A part a hub can be without: the rest of Pagefellow knows only `Recordings`
(`__init__.py`). The app's half is `web/src/recordings/`.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | The seam: `Recordings`, what Pagefellow asks of its recordings. As it is, a hub without any. |
| `config.py` | Whether this hub records (`PAGEFELLOW_SPEECH`: where the speech models are), where the pages go, and what writes them up (`PAGEFELLOW_WRITE_UP`). |
| `recorder.py` | `Recorder`, `Recordings` with recordings. A `Session` each: sound comes in, is written down, becomes a page; who goes first; finishing and tidying what's left behind. |
| `store.py` | A recording on disk: its sound (`sound.wav` as it comes, `sound.ogg` after), its text so far, what's known of it, and the lock that keeps two hubs off it. |
| `speech.py` | The speech program, a script with packages of its own (sherpa-onnx, PyAV): sound in on stdin, words out on stdout; reads other recorders' files; makes the small sound file; downloads the models. |
| `program.py` | `SpeechProgram`: that program, started when someone records and let go a while after. |
| `write_up.py` | What's made of the text: a title, a summary, to-dos, the text corrected, the folder it belongs in, what the person's agent could do; by a `Writer`, which answers one question in a given shape. |
| `claude.py` | Claude Code as that `Writer`: no tools, nothing of the person's around it. |
| `page.py` | A recording as a page: its paragraphs, title and player, where it goes; and what Claude made of it, put on it. |
| `routes.py`, `schemas.py` | `/api/recordings/…`, `/.recordings/…`, and what's said over a recording's connection. |

## In the app

| Path | Job |
|---|---|
| `web/src/recordings/` | Recording, shown where Pagefellow does it (`Me.recordings`): `microphone.ts` and `capture-worklet.js` (the microphone as 16 kHz sound), `sound-store.ts` (kept on the device, in an IndexedDB of its own), `upload.ts` (to Pagefellow, through lost connections), `recorder.ts` (a recording from the button to its page; sending what was left), `transcript.ts` (the words so far), `shared-files.ts` and `SharedFiles` (sounds from another recorder: kept on the device, sent in parts, how each goes; the button to choose one; `src/offline/share-target.js`, in the service worker, takes what a phone shares), `RecorderPanel` (the button, and the panel under any page), `shortcut.ts` (the app's "Record" shortcut: opened at `/.record`, it records at once), `DeleteRecording`, `WriteUp` (how far a long one is written down, and what Claude makes of it, under the player). |

## Tests

`tests/test_recordings.py` (with stand-ins for the speech models and Claude: `tests/fake_speech.py`,
`fake_claude.py`); in a browser, `web/e2e/recordings.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

### Recordings: talk, and it becomes a page (2026-12-10)
The microphone button: the words show as they're said, get better after each pause, and after Stop
there's a page with the sound and the text. It takes the place of the recorders one can
buy, which need a subscription and a company's cloud: here the sound never leaves the machine. Who says what isn't
told apart yet (the person's call: one speaker for now). Then Claude writes it up: a title, a summary, to-dos,
a corrected text, a folder it may belong in, and what in it the person's agent could do for them (below).

- **Two models, because none is both fast and good on a Raspberry Pi 5** (measured on Dutch read aloud, 260 s):

  | | Words wrong | When |
  |---|---|---|
  | Live: Nemotron 3.5 ASR streaming 0.6B, int8, 560 ms | 18% | about 0.3 s behind |
  | Better: Parakeet ultra (Parakeet TDT 0.6B v3, trained further by Moondream), int8 | 9% | about 3 s after a pause (at most 10) |

  Real conversations, with people talking over each other, come out at about 30% wrong. Both hear which
  language it is by themselves. They take 2.4 GB together while someone records and for 5 minutes after.
  **Alternatives:** Whisper (hears 30 seconds at a time: no live words); a cloud service (what this is to
  replace); a GPU on another machine (it isn't always on). Measured by themselves on 14 minutes read aloud: NVIDIA's own
  Parakeet v3 has 9.8% of words wrong, ultra 8.4%, with the same size and speed, and the same on real
  conversations; Nemotron at 1120 ms has 12.5% against 13.9%, but is no better on conversations, and its words
  come in bigger, later blocks.
- **A program of its own** (`speech.py`, run by `uv` with its packages): the models stay out of Pagefellow's
  memory and environment, and can fall over without it. The live model and the better one are two
  processes, the better one at a lower priority: on one, or at the agents' priority, the live words
  fell seconds behind.
- **The sound on disk is what counts.** The app keeps it until Pagefellow has it; Pagefellow writes it before
  anything else, and says how much it has. The text is made from the disk, from the end of the last
  better piece. So a lost connection, a closed tab, a speech program that stops (three times, then the
  page gets the sound and says why there's no more text) and a restarted hub all go on from there. A
  recording whose app never comes back becomes a page after a day. **Alternative:** the browser's own
  `MediaRecorder` and an upload at the end: simpler, but no live words, and an hour is lost with the tab.
- **The browser is asked to protect what waits on the device** (`navigator.storage.persist()`, at each
  recording): a nearly full device may otherwise clear everything a site keeps. It may refuse (Chrome and
  Safari decide by themselves, more likely yes for an installed app; Firefox asks), so the panel says what's
  true: kept, kept but not for long, or only in this tab when there's no room at all.
- **Claude writes it up after the page is there** (`write_up.py`), so there's something to read at once, and
  it's all there without Claude too (no connection, a limit reached: the page says why, "Try again" is
  under the player, and Pagefellow tries three times by itself). It gets the text and the folders' names,
  with no tools, none of the person's instructions and no servers: a recording has what others say in it,
  and that mustn't command an agent with full access (which `@agent` is). Its answer has a fixed shape
  and goes on the page as plain text. Measured on 5 minutes each of two real Dutch conversations (IFADV):
  it puts a quarter of the misheard words right, but can't know the missed ones, which are most of what's
  wrong: 28% stays 28%, 32% becomes 31%. It reads much better. Sonnet 5.5 does as well as Opus 5.5, in 24
  seconds instead of 42; a one-minute note takes 5. **Alternatives:** an `@agent` run (full access, slower); a model on the Raspberry Pi
  (too little memory beside the speech models).
- **Asks for the agent, in plain speech** (2026-12-12; the person: "I find myself wanting to ask stuff in
  natural language"): the writer decides from what's said whether there's something the person's agent could do
  for them (a question to answer, something to look up, check or draft), whether or not they spoke to it, and
  each becomes an ask of `@agent` on the recording's page: a thread of its own, as the person's comment, with
  the words it's from under it. The writer still acts on nothing (`asks`: the words and the message, standing
  alone, told apart from to-dos). **It waits for the person's OK** (`Agents.to_approve`, as a guest's ask may):
  nobody typed it, the writer guessed it, the speech model mishears, and anyone's words are in a recording. A
  notification says so, and the inbox puts it under "Needs you". Once each: written up again, it finds its
  threads (ids from the recording's). **Alternatives:** asks only where the person says "agent, …" (built
  first, turned down the same morning: "I don't want it to be like pattern recognition"); running it at
  once (one tap less, but the writer's guess, or a voice in the room, would start an agent with full access).
- **What was heard stays in the page's history**, as the version before Claude's. Where the person changed
  the page meanwhile, theirs stays (`page.with_write_up`).
- **The person says where it goes:** everything lands in Recordings, and one tap moves it to the folder
  Claude would put it in. It says so when others can read that folder. **Alternative:** filing it by itself,
  once its guesses turn out to be right.
- **Pieces end at a pause, however short.** Joined up to 12 or 20 seconds, for the better model to hear
  more at a time, as many words were wrong (28% and 29%, against 28%).
- **Outside the pages' history** (`content/.recordings/`, ignored by its git): deleting a recording
  deletes it. The page keeps the text. One that no page has any more goes after a week. Files in pages
  (`.files/`) are the opposite: in the history, so never really gone; wrong for someone's voice.
- **One at a time goes through the models.** Someone talking now goes before a long one that has stopped,
  or one whose app is gone; those go on where they were.
- **A phone's browser stops listening when Pagefellow is off the screen** (switching apps, the screen off).
  No web app can change that: the screen is kept on, and the panel says how much was missed.
  For anything long, the phone's own recorder does that part, and Share brings it here (below).
  **Alternative:** an app of its own, for recording with the phone in a pocket.
- **A recording from another recorder goes the same way** (`POST …/file`; `Session.go_on`): a file comes in parts
  (Cloudflare takes at most 100 MB at a time; a lost connection goes on where Pagefellow is), PyAV (FFmpeg's libraries)
  reads it, and from there it's a recording that has stopped. It's dated by the file when that says so. Pagefellow is
  in an Android phone's Share menu through the manifest's `share_target` (for anything: what isn't a sound goes to a page
  as a comment, [shared-in](../../../web/src/shared-in/README.md)): the service worker keeps what's shared in a cache,
  so it's on the device before anything is sent. Only an installed app gets that, and not on every system, so
  there's a button to choose a file as well. FFmpeg may only open the file itself, as a kind of sound: a playlist
  with a sound's name could otherwise have it read other files. Known: another site can post to `/.share` too, with a
  file of its own, and nothing tells the service worker that apart. It gets a page in Recordings that the person sees
  coming (and can cancel), and Claude, who reads it, has no tools. **Alternative:** the `ffmpeg` program (a system package,
  where this comes with `uv`).
- **What was said already skips the live model** (the `A` message): nobody waits for its words, so only the
  better model hears it, in pieces of about 20 seconds cut where it's quietest. Measured: an hour of real Dutch
  conversation has its page after 17 seconds, its text after 10 minutes and Claude's version 2 minutes later;
  as many words are wrong as live (29%, against 28%, on 5 minutes of it).
- **A long one's page comes first, its text later.** With over a minute still to write down, the page is made with
  the sound and a line that says the text follows; the player says how far it is. The text takes that line's
  place, or goes at the end if the person removed it.

- **A "Record" shortcut** (2026-12-11; `shortcuts` in the app's manifest): a long press on the installed app's
  icon, or on a phone an icon of its own on the home screen, opens it at `/.record`, and it records at once (the
  browser asks for the microphone the first time only). An app that maps a gesture or a button to a shortcut can
  open it. The phone has to be unlocked, with the screen on: a web app can't start recording from the lock
  screen or the background. **Alternative:** a small Android app of its own, which could (a widget, a
  notification's button), sending its sound to `POST /api/recordings/{id}/file`.
- **Dictation: a microphone in each comment and reply box** (2026-12-14, the person's ask: "a recording button
  to the text boxes of the inbox and comment section"). What's said goes where the cursor was, as it's said, and
  is done better after each pause; the box is read-only until the last words are in, then it's the person's to
  change and send. It's a recording that says so as it starts (`RecordingStart.dictation`), through the same
  models and the same way to Pagefellow, so it waits its turn for them as any recording does. But it's never a
  page, and nothing of it is kept: the app keeps its sound in the tab only (its text is no use once the box is
  gone), Pagefellow sends `dictated` once it's all written down, and the app deletes it then; one whose app
  never asks is deleted when Pagefellow next tidies, an hour after it was last touched at the earliest. The
  text is one run, without the page's paragraphs: a pause to think isn't a new paragraph in a comment.
  **Alternatives:** the browser's own speech recognition (Chrome's mostly sends the sound to Google's servers,
  Firefox has none); a phone keyboard's microphone, which needs no button here, but is the keyboard maker's
  service, and isn't there on a computer.
- **On a phone, two round buttons under the thumb** (record, and a file from another recorder): the top bar is
  full. They stand aside where something else is docked at the bottom of the screen (`data-docked="bottom"`: the
  inbox's reply box, whose Reply they covered; 2026-12-11, the person's ask) and while the person types (the
  keyboard is up). It's CSS (`:has()` on the main area), so what docks there needn't tell them.
