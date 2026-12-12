"""An @agent run's steps on a clock, from its log; what it's doing now; what its unit runs now."""

import json
import os
from datetime import datetime
from pathlib import Path

from pagefellow.agents.claude import ClaudeCode
from pagefellow.agents.claude.log import NOTE_CHARS, Steps
from pagefellow.agents.processes import Process, Seen, _command, programs, sample, tail
from pagefellow.agents.steps import Now
from pagefellow.brand import SHORT_NAME

CLAUDE = ClaudeCode()


def at(seconds: float) -> str:
    whole, frac = divmod(seconds, 1)
    minutes, secs = divmod(int(whole), 60)
    return f"2026-12-09T10:{minutes:02d}:{secs:02d}.{int(frac * 1000):03d}Z"


def clock(seconds: float) -> float:
    return datetime.fromisoformat(at(seconds)).timestamp()


def think(seconds: float, took_ms: int, parent: str | None = None) -> dict:
    content = [{"type": "thinking", "thinking": "", "signature": "x"}]
    return {
        "type": "assistant",
        "timestamp": at(seconds),
        "thinking_duration_ms": took_ms,
        "parent_tool_use_id": parent,
        "message": {"content": content},
    }


def call(seconds: float, id_: str, name: str, given: dict, parent: str | None = None) -> dict:
    content = [{"type": "tool_use", "id": id_, "name": name, "input": given}]
    return {"type": "assistant", "timestamp": at(seconds), "parent_tool_use_id": parent, "message": {"content": content}}


def done(seconds: float, id_: str, parent: str | None = None, failed: bool = False, **result) -> dict:
    content = [{"type": "tool_result", "tool_use_id": id_, "content": "no such file" if failed else "ok", "is_error": failed}]
    return {
        "type": "user",
        "timestamp": at(seconds),
        "parent_tool_use_id": parent,
        "message": {"content": content},
        "tool_use_result": result or None,
    }


def say(seconds: float, text: str) -> dict:
    return {
        "type": "assistant",
        "timestamp": at(seconds),
        "parent_tool_use_id": None,
        "message": {"content": [{"type": "text", "text": text}]},
    }


def tokens(n: int) -> dict:
    return {"type": "system", "subtype": "thinking_tokens", "estimated_tokens": n}


def doing(steps: Steps) -> Now:
    """What it's doing now, when the test expects it to be doing something."""
    now = steps.now()
    assert now is not None
    return now


def test_each_step_on_a_clock_and_what_it_is_doing_now():
    steps = Steps()
    steps.take({"type": "system", "subtype": "init", "written_at": at(0)})
    assert doing(steps).phase == "thinking" and doing(steps).since == clock(0)

    steps.take(tokens(400))
    assert (doing(steps).phase, doing(steps).tokens) == ("thinking", 400)  # how far its think has got
    assert not steps.take(tokens(900))  # a count going up is no news to tell open pages
    steps.take(think(40, 38_000))  # it thought for 38 s, ending at 0:40
    assert (doing(steps).phase, doing(steps).label, doing(steps).since) == ("writing", "Writing", clock(40))

    steps.take(say(41, "Installing the package to time it."))
    steps.take(call(45, "t1", "Bash", {"command": "pip install x", "description": "Install x"}))
    now = doing(steps)
    assert (now.phase, now.label, now.since, now.note) == ("tool", "Running: Install x", clock(45), "Installing the package to time it.")
    steps.take({"type": "tool_progress", "tool_name": "Bash", "elapsed_time_seconds": 30, "written_at": at(75)})
    assert doing(steps).since == clock(45)  # a heartbeat doesn't restart its clock

    steps.take(done(165, "t1"))
    assert (doing(steps).phase, doing(steps).since) == ("thinking", clock(165))  # back to the model
    steps.take(say(170, "Done: it takes two minutes."))
    steps.take({"type": "result", "subtype": "success", "written_at": at(170)})
    assert steps.now() is None

    by_id = steps.steps
    thought = next(s for s in by_id.values() if s.kind == "thinking")
    assert (thought.start, thought.end, thought.tokens) == (clock(2), clock(40), 900)
    assert (by_id["t1"].kind, by_id["t1"].start, by_id["t1"].end) == ("shell", clock(45), clock(165))
    waits = [(s.label, s.start, s.end) for s in by_id.values() if s.kind == "model"]
    assert waits == [("Waiting for the model", clock(0), clock(2))]  # from the ask to its first token
    assert by_id["t1"].writing == 4  # 4 s of composing the call, just before it ran: no step of its own
    assert not [s for s in by_id.values() if s.kind == "writing"]
    assert [(n.text, n.writing) for n in steps.notes] == [
        ("Installing the package to time it.", 1),
        ("Done: it takes two minutes.", 5),  # and 5 of its answer
    ]
    assert (steps.began, steps.last) == (clock(0), clock(170))


def test_a_note_comes_whole_with_its_lines_and_only_a_runaway_one_is_cut():
    steps = Steps()
    steps.take({"type": "system", "subtype": "init", "written_at": at(0)})
    long = "Found it.\n\n" + "The install waits on a lock the other build holds. " * 10  # about 500 characters, in two paragraphs
    steps.take(say(5, long))
    steps.take(call(6, "t1", "Bash", {"command": "ls"}))
    assert doing(steps).note == long.strip()  # what the app shows at work, cut to its first lines there
    steps.take(say(7, "x" * (NOTE_CHARS + 50)))
    assert [len(n.text) for n in steps.notes] == [len(long.strip()), NOTE_CHARS]
    assert steps.notes[-1].text.endswith("…")


def test_a_message_another_agent_sent_it_is_a_note_of_its_sender_and_what_it_said_back_follows():
    steps = Steps()
    steps.take({"type": "system", "subtype": "init", "written_at": at(0)})
    origin = {"kind": "peer", "name": "Pagefellow: Home", "body": "I'm deploying: don't merge into dev."}
    steps.take({"type": "user", "isReplay": True, "isSynthetic": True, "uuid": "m1", "timestamp": at(1), "origin": origin})
    assert doing(steps).note is None  # not its own: what it's doing says nothing of it
    steps.take(say(5, "Noted: I'll leave dev alone."))
    assert [(n.sender, n.text) for n in steps.notes] == [
        ("Pagefellow: Home", "I'm deploying: don't merge into dev."),
        (None, "Noted: I'll leave dev alone."),
    ]
    assert steps.notes[1].writing == 4  # written after it got the message, not from the turn's start
    # Without the sender's text beside it, the message's own (as Claude Code wraps it); a reply from the thread is no such note.
    wrapped = (
        'Another Claude session sent a message:\n<cross-session-message from="uds:/x" from-name="Pagefellow: Home">\n'
        "Hold on.\n</cross-session-message>\n\nThis came from…"
    )
    steps.take(
        {"type": "user", "isReplay": True, "uuid": "m2", "timestamp": at(9), "origin": {"kind": "peer"}, "message": {"content": wrapped}}
    )
    steps.take({"type": "user", "isReplay": True, "uuid": "m3", "timestamp": at(10), "message": {"content": "@agent and blue"}})
    assert [(n.sender, n.text) for n in steps.notes[2:]] == [("another agent", "Hold on.")]


def test_parallel_calls_a_helpers_steps_and_a_job_left_in_the_background():
    steps = Steps()
    steps.take({"type": "system", "subtype": "init", "written_at": at(0)})
    steps.take(call(1, "a", f"mcp__{SHORT_NAME}__read_page", {"path": "notes/x"}))
    steps.take(call(1.2, "b", "WebSearch", {"query": "q"}))
    now = doing(steps)
    assert (now.label, now.more) == ("Read page notes/x", 1)  # the longest going on, and how many more
    steps.take(done(2, "a"))
    steps.take(done(3, "b"))
    steps.take(call(4, "h", "Task", {"description": "Check the paper"}))
    steps.take(call(5, "h1", "WebFetch", {"url": "https://arxiv.org/abs/1"}, parent="h"))
    steps.take(done(9, "h1", parent="h"))
    assert doing(steps).label == "Asking a helper: Check the paper"  # a helper's steps don't change what the agent waits on
    steps.take(done(20, "h"))
    steps.take(call(21, "d", "Bash", {"command": "./deploy", "description": "Deploy"}))
    steps.take(done(22, "d", backgroundTaskId="j1", backgroundOutputPath="/tmp/claude-1/tasks/j1.output"))
    steps.take(say(23, "Deploying; I'll report back."))
    steps.take({"type": "result", "subtype": "success", "written_at": at(23)})
    now = doing(steps)
    assert (now.phase, now.label, now.since) == ("waiting", "Waiting on a background job: Deploy", clock(22))

    by_id = steps.steps
    assert [by_id[k].kind for k in ("a", "b", "h", "h1")] == ["pages", "web", "helper", "web"]
    assert by_id["h1"].parent == "h"
    job = by_id["job:j1"]
    assert (job.kind, job.start, job.end, job.output) == ("background", clock(22), None, "/tmp/claude-1/tasks/j1.output")
    assert [s.id for s in steps.running()] == ["job:j1"]
    steps.take({"type": "system", "subtype": "task_notification", "task_id": "j1", "status": "completed", "written_at": at(300)})
    assert job.end == clock(300) and steps.now() is None


def test_a_call_that_failed_and_what_a_search_looked_for():
    steps = Steps()
    steps.take({"type": "system", "subtype": "init", "written_at": at(0)})
    steps.take(call(1, "g", "Grep", {"pattern": "^## Citation", "path": "/x"}))
    steps.take(call(1.1, "f", "Glob", {"pattern": "**/*.md"}))
    steps.take(call(1.2, "r", "Read", {"file_path": "/x/gone.md"}))
    steps.take(done(2, "g"))
    steps.take(done(2, "f"))
    steps.take(done(2, "r", failed=True))
    by_id = steps.steps
    assert [(by_id[k].label, by_id[k].failed) for k in "gfr"] == [
        ("Searching files: ^## Citation", False),
        ("Finding files: **/*.md", False),
        ("Reading gone.md", True),
    ]


def test_a_log_read_whole_and_one_that_is_not_there(tmp_path: Path):
    log = tmp_path / "run.jsonl"
    events = [{"type": "system", "subtype": "init", "written_at": at(0)}, call(1, "a", "Read", {"file_path": "/x/y.md"}), done(2, "a")]
    log.write_text("".join(json.dumps(e) + "\n" for e in events) + "not json\n")
    steps = CLAUDE.read_log(log)
    assert [(s.label, s.kind) for s in steps.steps.values()] == [("Reading y.md", "files")]
    assert CLAUDE.read_log(tmp_path / "none.jsonl").steps == {}


def test_a_tool_call_whose_input_is_not_an_object_is_read_all_the_same():
    event = call(1, "a", "Read", {})
    event["message"]["content"][0]["input"] = ["/x/y.md"]  # not the object a tool's input should be
    log = CLAUDE.progress()
    assert log.read(json.dumps(event))
    assert log.activity == "Reading " and log.steps.steps["a"].label == "Reading "


def test_what_a_unit_runs_now_and_the_end_of_a_jobs_output(tmp_path: Path):
    [me] = sample([os.getpid()], 0.05)
    assert me.pid == os.getpid() and me.memory > 0 and me.started > 0 and any("py" in arg for arg in me.args)
    assert sample([2**22 + 12345], 0.01) == []  # gone: left out
    assert _command(["/usr/bin/python3", "bench.py", "base"]) == "python3 bench.py base"

    output = tmp_path / "j1.output"  # pytest's tmp_path is under /tmp, as Claude Code's tasks are
    output.write_text("".join(f"line {i}\n" for i in range(40)))
    job = CLAUDE.job_output(str(output))
    assert job and (tail(job) or "").splitlines() == [f"line {i}" for i in range(28, 40)]
    assert CLAUDE.job_output(str(tmp_path / "notes.txt")) is None  # only a job's output file
    assert CLAUDE.job_output("/etc/passwd") is None


def test_what_the_agents_commands_run_one_row_a_program():
    shell = ["/usr/bin/zsh", "-c", "source /home/me/.claude/shell-snapshots/snapshot-zsh-1.sh && eval 'x'"]
    seen = [
        Seen(100, 1, ["/home/me/.local/bin/claude", "-p"], 0, 1.0, 280_000_000),  # the agent
        Seen(101, 100, ["node", "/home/me/weather-mcp/dist/index.js"], 1, 0.0, 75_000_000),  # its MCP server
        Seen(102, 100, shell, 900, 0.0, 4_000_000),  # the shell of the command going on
        Seen(103, 102, ["timeout", "900", "python", "bench.py"], 900, 0.0, 2_000_000),
        Seen(104, 103, ["/usr/bin/python", "bench.py"], 900, 95.0, 1_000_000_000),
        Seen(105, 102, shell, 901, 0.0, 3_000_000),  # a subshell, for the pipe
        Seen(106, 105, ["tail", "-6"], 901, 0.0, 2_000_000),
        Seen(107, 1, ["python3", "-m", "http.server", "8765"], 500, 0.0, 20_000_000),  # outlived its command
        Seen(108, 1, ["chromium-headless-shell", "--type=renderer"], 950, 60.0, 300_000_000),  # detached by bench.py
    ]
    shown = programs(seen, main=100, now=1000, is_shell=CLAUDE.is_shell)
    assert shown == [
        Process(106, "tail -6", 99, 0.0, 2_000_000),  # the newest first
        Process(103, "timeout 900 python bench.py", 100, 155.0, 1_302_000_000, count=3),  # what it started, added up
        Process(107, "python3 -m http.server 8765", 500, 0.0, 20_000_000, left=True),
    ]  # not the agent, its MCP server or the shells
    # Not told which is the agent: the oldest one the unit didn't start.
    assert programs(seen, main=None, now=1000, is_shell=CLAUDE.is_shell) == shown
    assert programs([], main=None, is_shell=CLAUDE.is_shell) == []
