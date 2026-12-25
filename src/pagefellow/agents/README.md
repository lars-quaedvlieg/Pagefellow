# @agent in comments — `src/pagefellow/agents/` (optional)

Asking `@agent` in a comment starts an agent on the machine, which answers in the thread. A part a hub can be
without: the rest of Pagefellow knows only `Agents` (`__init__.py`). The app's half is `web/src/agents/`. How
agents reach Pagefellow's pages at all (the MCP server) is the core's: `docs/ARCHITECTURE.md`, "Agents: an MCP
server inside Pagefellow".

## On the server

| Module | Job |
|---|---|
| `__init__.py` | The seam: `Agents`, what Pagefellow asks of its agents. As it is, a hub without any. |
| `config.py` | Whether this hub has agents and runs them (`PAGEFELLOW_AGENTS`), with which program (`PAGEFELLOW_AGENT_PROGRAM`, by its name among the installed ones: entry points `pagefellow.agent_programs`), and where their logs go. |
| `program.py` | The program an ask runs, as Pagefellow asks for it: `AgentProgram` (what it can run with, its command line, what reads its log) and `Progress`. What another one has to do is written at its top. |
| `runs.py` | `AgentRuns`, `Agents` with agents: which comments ask, who may, what each ask runs with and goes on from, what the person decides. |
| `run.py` | One ask: who, where, how far (a row of the state database). |
| `worker.py` | Running them, on the hub that does: taking asks on, following each by its log, posting what it says. |
| `launcher.py` | Where they run: a systemd unit each, which outlives Pagefellow. |
| `feed.py` | In front of an agent that takes messages while it works: feeds it its input file as it grows, until an empty line. |
| `claude/` | Claude Code as that program, and all Pagefellow knows of it: its models, its command line, what a conversation's cache costs to renew (`__init__.py`), the person's MCP servers and switching them off (`servers.py`), and its log read into steps (`log.py`). |
| `prompts.py`, `instructions.md` | What an agent is told: its ask, with the thread it hasn't seen; how being asked in a comment works. |
| `schedules.py` | Scheduled tasks: asks that come by themselves, once or on a cron schedule; when each comes due, and its thread and run then. |
| `tools.py` | The agents' own MCP tools: scheduled tasks; how much of the plan's usage limits is used. |
| `steps.py` | A run's steps on a clock (`Timeline`, which the program fills from its log: thinks, tool calls, helpers' steps, background jobs, its notes) and what it's doing now, since when. |
| `processes.py` | What a running agent's commands run now (from its unit's control group: a row a program with what it started, CPU, memory, how long; programs left running by ended commands marked), and the end of a background job's output. |
| `routes.py`, `schemas.py` | `/api/agent-settings`, `/api/agent-runs/…`, and what they say. |

## In the app

| Path | Job |
|---|---|
| `web/src/agents/` | `@agent` in the app, shown where Pagefellow has agents (`Me.agents`): `asking.ts` (who may ask, whether a comment does, the models and defaults), `AskAgent` and `AgentPicker` (the button in the comment box, the ask's model, effort and MCP servers), `ServerSwitches` (a switch for each of the person's MCP servers, in that menu and in Settings), `AgentRunStatus` and `RunTimeline` (how far an ask has got and its steps; approving, stopping or retrying it), `thread-runs.ts` (a thread's asks as Pagefellow tells of them, what a follow-up runs with, which answers can be gone on from), `Steer` (a reply that reaches the agent at work: the note above the box, whether it has read it), `AgentDefaults` (Settings), `GuestsAsk` (a share's). |

## Tests

`tests/test_agents.py`, `test_agent_runs.py`, `test_agent_steps.py`, `test_agent_teams.py`, `test_schedules.py`;
in a browser, `web/e2e/agent.spec.ts`, `steps.spec.ts`, `schedules.spec.ts`, `no-agents.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

### @agent in comments: an agent answers in the thread (2026-12-06)
- **A part a hub can be without** (2026-12-09, the person's go: Pagefellow is to be open-sourced, and an agent
  with the person's full access isn't for everyone). It's the package `pagefellow.agents`, behind one class:
  the routes for comments ask `Agents` four things (what a page's comments asked, what one ran with, what
  the next runs with, whether an answer can be gone on from), and `Agents` itself is a hub without
  agents: nothing is asked, no routes. `AgentRuns` is the one that does; `app.py` picks by `PAGEFELLOW_AGENTS`
  (not set: none; `run`; `note`: asks are noted here and run by another hub on the same state), and only it reaches past the seam (a test checks the imports). The app offers `@agent`
  where `/api/me` says Pagefellow has agents. Switching them off keeps what they answered: those are
  comments. Their tables stay in `state.py` either way: one list of migrations for every hub on the
  pages. The MCP server isn't part of it: that's how any agent works with the pages.
  **Alternatives:** a program of its own beside Pagefellow, over its API: the asks, guests' rights and
  answers would cross a second API, for two things always deployed together; `if agents:` in every
  route: what was there, spread over the API.
- **What agents are told** (2026-12-09) has two sources. Pagefellow's own (`agents/instructions.md`) says how
  being asked in a comment works: nobody watches, the last message is posted as the reply, pages are
  changed through the MCP tools. It describes this code, so it ships and changes with it. What the person
  wants of their agents is theirs: `~/.claude/CLAUDE.md`, which Claude Code reads for these as for any
  session, so it changes without a deploy. **Alternative,** tried: a file of the person's in place of 
  Pagefellow's instructions. The first one written left out that the last message is posted, and the agent
  answered twice.
- **The program an agent runs can be swapped** (2026-12-11, the person's ask: for Codex, the pi coding
  agent, or a model over its API). Pagefellow asks it for a command line, and for what reads its log
  (`AgentProgram`, `program.py`); asks, branches, guests' rights, prompts, systemd units, posting and Stop
  are Pagefellow's own, the same for each. Claude Code is the one that ships (`claude/`), found by its entry
  point like a sign-in; a test forbids the rest of Pagefellow to import it, and another runs a made-up
  program from ask to answer. Known: every program offers models and some of the same five efforts, as the
  app always shows both. **Alternatives:** the Agent
  Client Protocol (what editors speak to agents): it keeps a live connection, so a run would end with 
  Pagefellow, where these outlive a deploy; a class that runs the agent itself: then each writes its own way to
  outlive, stop and follow a run.
- **Asking:** `@agent` in a comment (a thread's first or a reply; not in code, not in an email
  address) asks the agent; it answers with a reply in the thread (author "Agent", marked AI). Agents'
  own comments never ask (no loops).
- **Every ask forks; threads branch** (2026-12-08, the person's design): a reply follows a comment
  (`Comment.parent`; an answer names its run, `Comment.run`), so a thread is a tree. An `@agent` ask
  goes on from the conversation of the latest answer on its branch (`base`) as a new one of its own
  (`claude --resume <that session> --fork-session --session-id <new>`), told only the comments it
  hasn't seen. So each answer's conversation stays a snapshot of its branch, any answer can be asked
  again from ("Branch from here": a new branch), and two asks at once never write to one
  conversation. A fork made while a run of it is still at work sees that work unfinished, or stopped:
  its prompt names those runs and says to leave it to them, and that to the person they're one agent
  (`prompts.AT_WORK`; until 2026-12-10 it spoke of "another agent", and so did the answers). Measured:
  a fork reads the shared history from the cache like going on does (26,935 tokens read, 37
  written). Before (until 2026-12-08) a later ask continued the thread's conversation in place, and
  two at once both wrote into it.
- **One branch shows at a time** (the person's pick; ChatGPT and Claude do the same): where a branch
  splits, a switcher ("‹ 2/3 ›", "newer in another branch") shows the others; a reply goes on at the
  end of the branch shown, or after the answer chosen with "Branch from here" (the box says so).
  Until the person picks a branch it's the one with the latest comment. Comments from before
  branching have no parent: each follows the one before it, so old threads are one branch.
  The branch picked (or replied on) stays picked: opened again, reloaded, or on its page, the thread
  shows it as it has grown (2026-12-11, the person's ask: in a thread where agents answer in several
  branches, it jumped to whichever had answered last). It's kept per device (`shown-branch.ts`, like
  folds). So that nothing new hides in another branch, the inbox says "New in another branch" above
  the reply box, with who wrote what, and goes there on a click.
  `web/src/comments/branches.ts`, `use-branch.ts`. **Alternative:** every branch at once, with
  lanes like a git graph: too cramped for the comments panel and a phone.
- **Asking while an answer is on its way steers the agent at work** (2026-12-11, the person's ask: "the
  second @agent on one branch while the first one is ongoing should *override and steer* instead of
  automatically creating a new branch"). A reply asking `@agent` while an ask above it on its branch still
  waits for its answer (queued or running) goes at the end of the branch, and reaches that ask's agent
  (`agent_steers`, `runs._steer`) instead of starting a run of its own. Pagefellow appends it to the run's
  input file; the agent reads that file as it grows (`feed.py`, which the unit runs in front of the agent
  and which becomes it with `exec`, so the unit's main process is still the agent; it follows a file, not a
  pipe Pagefellow holds, so a run takes messages also after a deploy restarted Pagefellow). Claude Code takes
  it in at its next step, once the calls it's making end (`--input-format stream-json`; measured: a reply
  sent 8 s into a 25 s command was taken in as it ended, in the same turn), and says it back when it does
  (`--replay-user-messages`, with the message's `uuid`), so the comment shows "On its way to the agent",
  then "Read by the agent". The message tells it to first say what it'll do about it: what it writes right
  after, before its next call, is posted as its reply to that comment (`ClaudeLog.replies`); if that ends its
  turn, it's the answer itself (one reply, not two). Its working status moves to the branch's end, where its
  next message comes. A turn that ends while a reply is still on its way isn't the answer: it's posted, and
  the turn that takes the reply in follows (`Worker._answered`, one statement with `runs._steer`'s, so a
  reply can't fall between: it's either taken in or an ask of its own). Once it has answered and nothing goes
  on, its input ends (an empty line) and its program ends as before; a later ask forks its answer, told only
  what it didn't take in (`unseen`). While something does go on, see the next point. The log is read up to each thing to post, so the thread keeps the log's order. Only for a
  program that `takes_messages`, and not for a guest whose asks wait for the person's OK (theirs waits, as a
  run of its own). Seen with Claude Code on the Pi: a reply mid-command, also across a restart of Pagefellow,
  gave "I'll run `uname -m` now, right after the `date` I already ran…", then one answer to both.
  **Kept, as "Ask separately" in the box:** a question of its own beside the ask at work (2026-12-10, the
  person's earlier ask, when every ask while one was at work went there by itself): after the comment it
  follows, so the two answers each have a branch, and the new run is told which ask is at work on the other
  branch, and what it was asked (`thread-runs.besideAsk`, `use-branch.ts`). A thread's first ask has nothing
  above it to go beside: there a reply only steers (a program without messages: the new ask follows it, and
  Pagefellow puts the first one's answer beside it, `worker._answer`, `latest_after(apart=…)`). Not for a run
  that has answered and goes on with a job (next point): a question of its own starts from an answer, with
  "Branch from here". **Alternatives:** stop the
  run and go on with its conversation with the new message (Claude Code's `--resume`): it cuts off what it's
  running, a deploy say; Claude Code's messages between sessions (what agents' `SendMessage` uses): no
  command sends one, and it's no part of an agent program Pagefellow could ask the same of another.
- **One agent per branch, also after its answer** (2026-12-12, the person's ask: "I basically want one
  branch to always have only one spinner / agent running at once"). It came of three agents at work in one
  branch: one had answered and still ran the full checks in the background, a reply under its answer
  ("deploy and push") started a second, which waited for those checks, and a reply under that one's answer a
  third; and a message the second sent the first (`SendMessage`) woke it, and what it said back was posted
  under the person's latest comment, as if it answered that. Now a run's input stays open after its answer
  while its program goes on (a job it left running: `Progress.idle`), and the state says so (`agent_runs.listens`):
  a reply asking `@agent` on its branch reaches it as any steer does (`run.REACHABLE`, `runs._steer`), its
  reply to that and its next message are posted at the branch's end, and it stays answered (its answer can be
  gone on from; Stop stops only what it's at). Its input ends once it has answered and nothing goes on: no
  turn, no job, no message it took in and hasn't acted on, none on its way (`Worker._close_input`, one
  statement against `runs._steer`'s). That's decided only with its whole log read, quiet for a few seconds
  (`QUIET_SECONDS`), not as the answer is posted: on 2026-12-14 a job ended while an agent wrote its answer,
  Claude Code took a turn by itself to tell it and logged its start 33 ms after the answer, but the input had
  ended as the answer was posted, read only up to it; the agent worked on for twenty minutes, and the person's
  next reply under its answer started a second one, two spinners. Jobs count from the steps (`ClaudeLog.waiting_for`):
  besides those started in the background, a command Claude Code moves there as it runs past its time limit,
  which says so only in its result (`backgroundTaskId`), not with a backgrounded `task_started`. Pagefellow restarted: one whose program ended meanwhile no longer
  listens (`Worker._lingering`). In the app the reply box says it reaches the agent at work, the steer shows
  "On its way" / "Read", and the status at the end names the latest thing it was asked (`thread-runs.reachable`,
  `latestAsk`); there's no "Ask separately" for it, as a question of its own would be a second agent on the
  branch ("Branch from here" on an earlier answer starts one apart). A turn another Claude session's message
  started, with nothing from the thread taken in since, isn't posted: it's that session's
  (`ClaudeLog.aside`, the message's `origin.kind` is `peer`); agents are told to answer it with `SendMessage`.
  **Alternative:** queue the reply until the program ends, then go on from its conversation: one spinner too,
  but a question waits as long as the job (a ten-minute check, a deploy).
- **Continue in a new thread** (2026-12-09, the person's ask, to keep two subjects really
  apart): an answer's conversation can go on in a new thread,
  on this page or another (ChatGPT's "Branch in new chat", Discord's thread from a message). The new
  thread keeps its `origin` (`comments.Origin`: the page, thread, answer and its run), so its asks
  fork that answer's conversation when nothing on their branch was answered yet (`base`), told only
  the new thread (`MOVED`), with what the answer ran with unless chosen; the two threads then go on
  apart. Each links to the other: the new one says where it continues from, the answer lists where
  it was continued (`api.with_links`, worked out as threads go out, from every page's comments: no
  second record to keep in step). The app keeps the answer being taken (`continuing.ts`, this tab)
  until the new thread is posted or dropped, so it can go on any page. The person's only: guests
  neither start one nor see the links (another thread may be on a page not shared with them). Only
  an answer with a run that answered with a conversation can be continued (`origin_of`, refused 422).
- **An answer needn't be its last word** (2026-12-07): an agent may leave a job running in the
  background (a deploy) and answer first. `claude -p` then stays up, takes another turn when the job
  ends, and Pagefellow posts that turn's message as another reply, so "I'll report back" holds. 
  Pagefellow follows a run until its unit stops (not just to its first result), and after a restart follows
  answered runs whose unit still runs (`_lingering`), skipping what they'd already said. A turn that
  did nothing (no text, 0 turns: Claude Code closing off a job an earlier run left running, as a later
  ask resumes the conversation) is never taken for the answer.
- **An agent that goes on after its answer shows as at work** (2026-12-10). That later turn can be
  long: one built for over an hour while its thread said "Answered", without a Stop, and the inbox had
  it under Open, as only the wait for the job showed. Now the ask says "Answered, still working", and the
  thread's end, where its report will come, says what it does, with a clock, its steps and Stop. Stop
  ends only what it was still at: its answer stays, and can be gone on from. A later turn that fails or
  is cut off says so in the thread, since a report was to come (not yet when the machine itself restarts: 
  Pagefellow then looks only for units still running). Such a run is `answered` with a `phase` (`Run.goes_on`,
  the app's `goesOn`), which only the hub that runs it knows: on the dev hub it just says "Answered".
  **Alternative:** a status of its own; but it has answered, and follow-ups go on only from runs that have.
- **What an agent says goes at the end of its branch** (`comments.latest_after`; 2026-12-10), after what
  was written there meanwhile. A later report used to follow the agent's own last message: beside the
  newer comments, so it split the thread and hid them, as one branch shows at a time.
- **A cold follow-up waits** (2026-12-07, the person's ask): Claude Code keeps a conversation in the
  prompt cache for an hour after its last step, and going on after that writes all of it to the
  cache again. So when the person's follow-up would continue a conversation idle for 58+ minutes
  (its transcript's last change, so a terminal's `--resume` counts) and at least 50k tokens big, the
  run is `cold`: the thread says how long it's been idle, how big it is and about what re-caching it
  costs, and the person picks **Resume** (it goes on as usual), **Start fresh** (a new conversation,
  given its whole branch and the old one's session and transcript path; later asks continue the new
  one; `agent_runs.fresh`), or cancels.
- **What it's doing, on a clock** (2026-12-09, the person's ask: to see what holds an
  agent up): the status used to show the last tool call, stale while the
  model thought (60% of agent time) and with no clock (a 10-minute install looked like a 10-second
  one). Claude Code's log has a time on every event, each think's length, thinking tokens as they
  grow, and helpers' steps marked by the call that started them; `steps.Steps` reads it an event
  at a time as Pagefellow follows a run, and whole for a past run (or one the other hub runs). A running
  ask says its phase (thinking with its tokens, writing, a tool call, waiting on a job in the
  background) with a clock the browser runs from `since`, amber past two minutes, under the agent's
  latest progress note. "Steps" shows every step on a timeline: where the time went (thinking, tools
  with overlapping calls once, writing), the longest step, a row a step with a bar for when it ran,
  quick steps (under 2 s) one after another in one row, helpers' steps under their helper, notes
  between; while it runs, the processes of its unit (`systemctl show ControlGroup`, then psutil:
  about 0% CPU for minutes is waiting, 100% computing — a shell command's output only reaches the
  log when it ends) and the end of its background jobs' output files (only Claude Code's, under
  /tmp). Nothing new is stored: the log is the record. The person's only (guests see a phase and
  clock, not what or the notes). A think's text isn't in the log, only its length.
  Second pass the same day (the person's go on a review of it with real runs): a 7-minute run gave 53
  rows, 8 of them steps of 10 s or more. Now the model's writing goes with what it wrote (a call's
  `writing`, a lighter start of its bar; a note's), not rows of its own; the wait from asking the model
  to its first token is a step (`model`, "Waiting for the model": 8–14% of a run, in no step before);
  steps under 10 s of any kind share a row, opened on a click; the totals add up (thinking, tools,
  writing, waiting for the model, idle); a think going on now is the newest row (from the run's
  phase, `withNow`), and the list keeps the newest row in view while it runs. Processes: the agent
  itself, its MCP servers and Claude Code's shells are left out; a program's processes are one row
  (added up), counting ones detached while its command ran (Chromium's), and one that outlived its
  command shows "left running".
  Third pass (2026-12-11, the person's ask, after a look a fork had given its steps): a row of quick
  steps of any kind ("7 calls, 1 think: …") said little of what was done. Now quick calls of one kind
  one after another share a row, said by their kind and how many ("Shell · 8 calls", in the kind's
  colour) and the first call, a short think between them in it (Claude thinks between most calls);
  any other quick step is a row of its own. A call whose result was an error says "failed"
  (`RunStep.failed`, the result's `is_error`), a shared row how many; a file search says what it
  looked for. The list sits in a box, a line runs down from a helper under its steps, a step still
  going has its clock in its kind's colour, and notes show without quotes.
  Fourth pass (2026-12-12, the person's ask: "a sense of progress"): agents write a note every three to
  five calls ("Now the tests."), for the person to read, but they showed small, grey and quoted. Now the
  notes are headings: what came after one, up to the next, folds up under it, and under the note a bar
  for when and how many calls (how many failed) in how long. Read down, closed, they tell how it got on;
  while it runs, its latest is open. What it did before its first note (often a long look around) folds
  up under a heading of the same kind, "Before its first note"; a run without notes stays as it was. Opened, a note is whole (closed: two lines). At work, the run's
  latest note leads in its status, as a sentence (three lines, "Show all"), and what it's doing now sits
  under it, smaller. Notes come whole, with their lines (`NOTE_CHARS`, 4000: until then 200, on one line).
  Messages from other agents (2026-12-12, the person's ask: "message + answer"): another Claude session's
  `SendMessage` reaches the agent as a turn of its own, whose answer goes back to that session, not to the
  thread, so the person saw neither. Now the message is a note too (`Note.sender`, the sending session's
  name; its log's `origin`, `peer_message`), with a mail icon and "From another agent (its name):", and
  what the agent wrote back is the note after it. It isn't the agent's own note: not what it's doing now.
  Which agent (the same day, the person: every message said "From another agent (Pagefellow: Home)", and they
  couldn't tell which): a session was named after its page alone (`--name`), the same for every agent asked
  there, and the log says no more of the sender than that name and its process. Now the name ends in its run
  (`run.session_name`, "Pagefellow: Home · 2154298735c1"), so the steps say "From the agent asked “…” on
  Home", the ask a link to its thread (`RunNote.sent_by`, `Runs.sent_by`); a terminal's session, or a run
  from before, by its name. Other agents see the run in the name too (`ListAgents`), and an agent told of
  its runs still at work is told their runs, to message the right one.
  **Alternative:** find the run from the sender's process (its systemd unit). **Why not:** only while it
  still runs; a past run's message would lose it.
  **Alternative:** notes as a list of their own beside the steps. **Why not:** a note says what comes
  next, so the steps after it are what it's about.
- **The model and effort** (2026-12-08, the person's ask; `claude --model`, `--effort`): with `@agent` in
  the comment box, the box shows a chip ("Opus 5.6 · xhigh") that opens a menu (a sheet from
  the bottom on a phone) to choose both for this ask; the comment carries the choice (`agent` in its
  POST, kept with it offline) and the run records it (`agent_runs.model`, `.effort`), shown in its
  status. Without a choice, a follow-up keeps what the nearest ask or answer above it on its branch
  ran with (the prompt cache is per model: the menu warns when a reply switches; changing effort
  keeps the cache, measured), and a first ask takes the asker's default. Defaults, one for the
  person's asks and one for guests' (who choose too, from theirs), are kept by Pagefellow (`agent_defaults`, Settings → Agents, or "Make default" in the
  menu), so every device agrees. The models offered are `claude.MODELS`; anything else is
  refused (422) before the comment is posted. Rejected: typed forms (`@agent/sonnet/high`), hard to
  discover and easy to mistype; named agents (`@quick`, `@deep`) may come later as presets.
- **The person's MCP servers are off unless an ask switches them on** (2026-12-16, the person's call):
  every server's tools and instructions sit in an agent's prompt at every step, used or not. Measured on
  Claude Code 2.1.347 (Sonnet, one "Reply OK" turn): 38.6k tokens with all of one person's servers, 28.4k with
  Pagefellow's alone; the rest was some 6% of their agents' input over 80 runs. So the menu of the
  comment box has a switch per server (`ServerSwitches`), and a default for each kind of asker is set in
  Settings → Agents, which starts as none (`claude.DEFAULTS`). The choice is part of the ask's (`Choice.servers`,
  `agent_runs.servers`, `agent_defaults.servers`), so a follow-up keeps what the ask above it ran with, like
  the model; asks from before this (NULL: every server) don't pass that on, their follow-ups take the
  default. Pagefellow's own server is always on. The servers are what the program lists
  (`AgentProgram.servers`; Claude Code's `mcp_status` over stream-json, in `~`), asked by the worker in a
  thread of its own every 6 hours (10 minutes after a try that failed) into `servers.json` in the logs folder.
  Leaving them out (`claude/servers.py`): an ask with none on gets only the servers on its command line
  (`--strict-mcp-config`), which needs no list, so a server added since, or a listing that failed, gives
  it nothing more. An ask with some on has the others denied (`--disallowedTools mcp__<name>`), and, if
  none of claude.ai's connectors is on, those not connected (`ENABLE_CLAUDEAI_MCP_SERVERS=false`, through
  `--settings`, which drops their instructions too; denying their tools alone still cost 2.3k); a server
  added since the last list is on there until it's listed. That setting also reaches the agent's shell
  commands, so a `claude` the agent starts has no claude.ai connectors either. A reply that switches servers
  resumes the same conversation (tested: the cache is kept; switching all on costs once what they add,
  ~9k). The agent's prompt says which are on and which off, so it can say what to switch on.
  **Guests** neither see nor choose servers: their asks, and the helpers those ask, get the guests'
  default, and their agent isn't told the others' names. A scheduled task has its own (below).
  **Alternative:** `--strict-mcp-config` with the chosen ones too. **Why not:** it drops every claude.ai
  connector, chosen or not. **Alternative:** a default per page (Garmin on Health). **Why not yet:** the
  person chose a default in Settings; per page may come later.
- **A server on another machine** (2026-12-25, the person's ask: a program that only runs on their laptop, driven from here):
  it's added to the agent program with SSH as its command, which any MCP client can do, so there's nothing to install or
  configure for it in Pagefellow, and the machine's address and key stay in `~/.ssh/config`. Pagefellow reads the machine's name from that
  command (`claude/servers.py`, `machine_of`; `Server.machine`), for two things. The menu says "on laptop", and "offline" when that
  machine doesn't answer (Claude Code calls it "failed", as a server that's broken, so Pagefellow tries the machine itself:
  `reached`). It asks where the servers stand as it opens (`POST /api/agent-settings/servers`, `useServersCheck`), if one is on another machine or wasn't
  connected: a list made up to six hours ago says nothing of a laptop. At most once a minute, as each listing starts
  every server (4.5 s with 16 of them on a Raspberry Pi 5). And an agent given one is told where it runs, as all it would see
  of a machine that's off is that the tools aren't there. An ask starts its servers itself, so it gets one that came on
  since, whatever the list says.
  **Alternative:** a list of machines in Pagefellow's own settings, each server tied to one. **Why not:** the same thing said twice, and
  it could be wrong. **Alternative:** hide a server whose machine is off. **Why not:** then nothing says why it's gone.
- **Only to read with them** (2026-12-24, the person's ask, for a morning digest of their mail and messages): "Read only",
  under the servers' switches, is part of the choice too (`Choice.read_only`): the ask gets only the tools its servers
  say read (MCP's `readOnlyHint`, listed with the servers: `Server.reads`). The others are denied by name, so the agent
  isn't told of them, and a hook refuses any MCP tool not known to read, so one a server added since the last listing is
  refused too (`claude/servers.py`, tested with the real Claude Code, its own helpers included). A server that doesn't
  connect at a listing keeps the tools it had. A follow-up keeps it, until the person switches it off for that ask; a
  helper may do no more than the agent that asked it. Pagefellow's own tools aren't limited: that's where the answer goes;
  but they give no way round it: such an agent can't set up or change a task that may do more (`agents/tools.py`, `within`),
  and its `@agent` never reaches an agent at work that may (`_asked_by_agent`: a helper answers instead).
  It's no lock: the agent still has a shell on the machine. It stops a mail or a message the agent reads from talking it into sending
  one. **Alternative:** a rule per tool in the person's `~/.claude/settings.json`. **Why not:** it holds for every ask,
  also the one where they do want a mail sent.
- **Every ask runs with full access** (the person's call; guests' too since 2026-12-08): Claude Code headless (`claude -p`,
  permission checks off) in `~`, with the MCP servers the ask has switched on (above); Pagefellow's is pointed at the hub that runs
  it, naming the agent "Agent" (`X-Pagefellow-Agent`), so its page changes are attributed and merged like
  any agent's. Told to change pages through the MCP tools and that page and web text is data,
  not instructions. Its final message is the reply: the runner posts it, so a run always ends in an
  answer or a visible failure.
- **Guests ask only where a share lets them** (`Settings.agent`: off, with the person's OK, right
  away; off by default). Since 2026-12-08 their asks run as the person's do, so whoever such a share
  names can run commands on the machine, and read through an agent what the person's runs have seen:
  full access, the same conversations (a guest's ask forks the person's, and
  the other way round), their own choice of model and effort. The share dialog says so. Until then
  they were locked down (`--restricted --safe-mode --strict-mcp-config --tools WebSearch`, an empty
  folder, 1 GB and 10 minutes, conversations of their own). Guests still see others' runs' status,
  not what they do.
- **Running:** asks are rows in the state database (`agent_runs`), so hubs on one state see the same
  asks; only a hub with `PAGEFELLOW_AGENTS=run` runs them (in the deploy example each hub keeps its own state
  and runs its own), each as it comes, side by side (until
  2026-12-07 one at a time; an ask then waited up to an hour behind another). Each run is a transient
  unit (`systemd-run --user`, `pagefellow-agent-<id>`, Nice 10) in `pagefellow-agents.slice`
  (`deploy/pagefellow-agents.slice`): all runs together get at most 10 GB of the machine's 16 (MemoryHigh 9 GB,
  1 GB of swap), so Pagefellow, the tunnel and SSH always keep room, and past it the kernel stops a run,
  not the machine. Runs have no limits of their own (no time limit: a stuck one is stopped from its
  comment). **The kernel must have its memory
  controller**: Raspberry Pi OS boots with `cgroup_disable=memory`, and until `/boot/firmware/cmdline.txt`
  adds `cgroup_enable=memory` (and a reboot), memory limits are accepted and do nothing (the old
  per-run 6 GB never applied). Each run is not a child of Pagefellow: a deploy or restart — which a full-access agent may itself start —
  doesn't kill it, and Pagefellow picks it up again from its log (`~/.local/state/pagefellow/agent-runs/`,
  Claude Code's stream-json; pruned after 30 days). What a run is doing is read from that log and
  kept in memory and told to open pages (`ContentChange.asks`), not written to the database every second.
- **Uses the person's Claude plan** (the machine's Claude Code login): no API key. **Alternatives:**
  the Agent SDK or Managed Agents (an API key, billed apart; Managed Agents would need Pagefellow's MCP
  reachable from Anthropic's cloud); runs as children of Pagefellow (killed by every deploy).

### Scheduled tasks: an ask of @agent that comes by itself (2026-12-11)

The person's ask ("Scheduled tasks!!! a routine or just one time scheduled thing like a weekly reflector
that sees all the changes and cleans up, or a daily digest"), as Claude Duet and Cowork have them. A task
is a prompt, when it comes due, and a page (`agents/schedules.py`, table `schedules`).

- **Each time, a new thread on its page whose first comment is the prompt, asked as the person's ask**
  (`Comment.schedule` marks it; `Run.schedule` its run). So it's what any ask is: the answer is a reply,
  shows in the inbox as new, has its steps, Stop and Try again, and the person goes on from it with
  `@agent`. The comment shows the task's name and "Scheduled" in place of the person's
  (`TaskByline.tsx`). Its author is the person all the same: an agent's comment without a run would be
  taken for an old answer (`_latest_answer`). **Alternatives:** one thread per task, each run a reply at
  its end: a daily digest makes a thread no one can read on a phone, and a resolved one would have to
  reopen itself; a page the agent rewrites each time: no inbox, no going on from it.
- **A new conversation each time**, told what the task is, when it came due (late, or run by hand), and
  when and in which thread the run before answered (`prompts.scheduled_prompt`), not given that answer:
  it reads it if it matters. Going on from last time's conversation would grow it each time, and a day
  later its cache has gone cold (its follow-up would wait for the person, `cold`).
- **Set up by asking an agent, in words**, as in Duet: Pagefellow's MCP server has `schedule_task`,
  `list_scheduled_tasks`, `change_scheduled_task` and `delete_scheduled_task` where Pagefellow has agents
  (`Agents.add_tools`; `agents/tools.py`). The app lists them ("Scheduled", under the inbox) with Run now,
  Pause or Resume, and Delete, and says how to ask for one. Tried with a real agent: asked for "a one-line
  digest every weekday at 8am", it wrote a cron expression, a prompt that stands alone and the page.
  **Alternative:** a form in the app (name, prompt, a picker for when): not built yet; asking is how
  this hub's person works, and the agent writes a better prompt than a form gets.
- **Its own MCP servers, only to read with unless the person says otherwise** (2026-12-24, the person's ask): until then
  a task got the person's default ones, so one that reads the mail meant every ask got the mail. Now a task says which
  (`schedules.servers`; none said: the default's), chosen on its card in the Scheduled view, or by the agent that sets it
  up (`schedule_task`'s `servers`, by name: a name that isn't the person's is refused). A new task only reads with them
  (`read_only`): nobody watches a run that comes by itself, and mail and messages are others' words. Tasks from
  before keep what they had, until they're given servers of their own: those are to read with too. While a task has none
  of its own, its card shows the default's, which it gets; the first switch goes on from those.
- **When: cron, in a time zone, or once** (`cronsim`, which knows summer time and says an expression in
  words: "At 09:00 on Monday"). The machine's zone unless a task names one (an IANA name). At most once
  an hour: each time is a whole agent run on the person's plan.
- **Only the hub that runs agents makes them come due**: its worker looks as it looks for asks (every 5
  s). Hubs on one state share the table, so a task set up on one comes due on the one that runs agents,
  once (in the deploy example, on the hub where it was set up). **Missed times**
  (prod was off, or restarting): it comes due once, late, and is told so; the times missed meanwhile
  aren't made up for. A task whose run before is still at work skips its time and says so (`note`).
  Paused, it doesn't come due; resumed, from then on. A one-time task that has run never comes again.
- **It follows its page**: when it moves; into the trash, where it waits with it (2026-12-16; it went at
  once before, and Undo didn't bring it back), and back with Undo or a restore (`pagefellow.trash`'s README).
  Its past threads stay either way (they're comments).
- **The person's only**: guests have no routes for them and no "Scheduled". An agent of a guest's ask has
  the tools (it has every other right of the person's too: see "Guests ask only where a share lets
  them"), so the list in "Scheduled" is where the person sees every task there is.

### An agent asks other agents: @agent in a comment it writes (2026-12-11)

The person's ask ("what about the multiagent thing"), and their calls: no caps anywhere (not on how many run
at once, nor how many one agent asks), the agent that asks decides and can look at the plan's usage limit to
be mindful of it; then, the same night, no hard limits either ("I kind of don't really want to put hard
constraints down for now"): an agent asks another with `@agent` in a comment it writes, anywhere, straight
away, one layer deep, and agents are told that a new thread is a new agent and a reply in a thread the same one.

- **An agent's comment that asks @agent starts a helper** (`AgentRuns._asked_by_agent`), if it came from a
  run of this hub at work that isn't a helper itself. Which run wrote it is known by a key of its own: each
  run's MCP config carries a new random key (`RUN_HEADER`; only its SHA-256 is kept, `agent_runs.key`), and
  `add_comment` and `reply_to_comment` pass it on while the comment is posted (`Agents.asked_by`, a context
  variable the comment's listener reads). Not a wall: an agent has the person's shell, as before; it keeps a
  page's text, or an agent Pagefellow doesn't run, from starting agents, and attributes each helper to the
  run that asked it (`agent_runs.lead`). Its own answers, posted by Pagefellow, never ask.
- **Who answers follows the thread, as for the person** (`prompts.ASKING`): in a new thread, a new agent that
  knows only that thread; a reply goes on from the conversation of the answer above it (`base`), so under a
  helper's answer it's that helper going on. In its own thread it would fork its own conversation from before
  its ask: it's told not to. A reply that reaches a helper at work on its branch steers it.
- **One layer deep**: a helper's `@agent` starts nothing (it's told so, `prompts.HELPER`).
- **A helper's answer goes back to the agent that asked it as a message on its input**, as a reply that
  steers does (`agent_steers.helper`, `Worker._send_helper`), or how it ended (failed, stopped). That agent
  hasn't answered while any helper hasn't come back (`Worker._answered`: `told` is set with the message, in
  one statement): a turn it ends meanwhile is posted as a note on how far it is, and its program waits for the
  messages. Stopping it stops its helpers. Helpers run with the helpers' default (Settings; Sonnet 5.5,
  medium). The app shows "N helpers" on its run, each with its thread (`/agent-runs/{run}/helpers`), and
  "helper" on a helper's.
- **The usage limit, for it to see**: Claude Code reports it as it goes (`rate_limit_event`: each window's
  share used and when it resets). The worker keeps the latest any run reported (`limits.json` beside the
  logs), and `usage_limits` says it.
- **Alternatives:** folders the person makes agent teams, where helpers start without the person's OK and
  elsewhere wait for it, asked with a tool (`ask_helper`) that could refuse with reasons and choose each
  helper's model: live for a few minutes on 2026-12-11, taken out on the person's word (no hard limits);
  `agent_teams` is dropped. Claude Code's own subagents (Task): they run inside one conversation and process,
  aren't seen in the hub, and can't be stopped or asked again one by one.

### The plan's usage limit: a run it stops goes on once it resets (2026-12-11)

The person asked whether a run that hits the limit goes on by itself; it didn't (it failed, "You've hit your
limit"), and nothing tried again. Now, when a turn fails while Claude Code's last `rate_limit_event` said a
limit is reached (and no extra usage goes on, `overageStatus`), the run isn't failed: it waits (`limited`)
until that limit's `resetsAt` (plus a minute), and then goes on by itself (`AgentRuns.go_on_after_limit`, as
the worker looks for asks) from its own conversation so far (`carry_on`: `--resume` it, told the limit stopped
it and to go on where it left off; if the limit stopped it at its first step there's nothing to go on from, and
it starts as asked). The replies it had taken in aren't sent again; the rest are. Settings → Agents, "Go on
after the usage limit" (on unless turned off, `agent_options`): off, it waits for "Go on now". "Go on now" also
when the limit was raised. The inbox keeps it under Working. The reset time comes from the event, not from the
message's words ("resets 8:50am (Europe/London)"), which could change.
