"""What an agent is told: how being asked in a comment works, and its ask, with as much of the thread as
it hasn't seen.

What the person wants of their agents isn't Pagefellow's to say: that's in their own instructions to the
program, which it reads for these as for any session (Claude Code: their CLAUDE.md).
"""

from pathlib import Path

from pagefellow.agents.program import AgentProgram
from pagefellow.agents.run import Run
from pagefellow.agents.steps import short
from pagefellow.comments import Comment, Thread

INSTRUCTIONS = Path(__file__).with_name("instructions.md")  # after the program's own (Claude Code's system prompt)

FORKED = "This is a branch of that conversation: a new conversation from the answer above."

MOVED = (
    "The person took this conversation to a new comment thread of its own, to keep it apart: this is a "
    "new conversation from your answer above, which was in {where}. That thread goes on separately; "
    "answer in this one."
)

# Runs still at work when the next ask comes: a fork of their conversation sees their last turn unfinished,
# or their jobs stopped, and would do the work again. (Told that "another agent" does it, it told the person
# so, who wondered which other agent: 2026-12-10.)
AT_WORK = (
    "You're still at work on this conversation in {runs}. What you see of that work may look stopped or "
    "unfinished, but it goes on, and posts its own reply in its thread when it's done: leave it to that run, "
    "and do only what you're asked here. If that changes the work, tell the run (ListAgents, then SendMessage; "
    "say it needn't answer). To the person you're one agent: write “I'm still working on it”, not “another agent”."
)


def instructions(content: Path) -> str:
    """How being asked in a comment works, for every agent; `content`: where the pages' files are."""
    return INSTRUCTIONS.read_text().replace("{content}", str(content))


def _thread_text(comments: list[Comment]) -> str:
    """Comments, as Markdown."""
    return "\n\n".join(_comment_text(c) for c in comments)


def _comment_text(comment: Comment) -> str:
    who = "an agent" if comment.author.agent else comment.author.name
    return f"**{who}** ({comment.created}):\n\n{comment.body}"


def _quote(thread: Thread) -> str:
    if not thread.anchor or not thread.anchor.quote:
        return "The thread is about the whole page."
    quoted = "\n".join(f"> {line}" for line in thread.anchor.quote.splitlines())
    return f"The thread is about this passage of the page:\n\n{quoted}"


def _still_at_work(runs: list[Run], thread: Thread, branch: list[Comment]) -> str:
    """A paragraph on the runs still at work, if any: one asked on another branch, with what it was asked."""
    if not runs:
        return ""
    on_branch = {c.id for c in branch}
    beside = {c.id: short(c.body, 300) for c in thread.comments if c.id not in on_branch}
    each = [
        f"for comment `{run.comment}`"
        + (f" on another branch of this thread, “{beside[run.comment]}”" if run.comment in beside else "")
        + (f" (now: {run.activity})" if run.activity else "")
        for run in runs
    ]
    said = f"another run of yours, {each[0]}" if len(each) == 1 else f"other runs of yours: {'; '.join(each)}"
    return f"{AT_WORK.format(runs=said)}\n\n"


def unseen(branch: list[Comment], run: Run, answer: Comment) -> list[Comment]:
    """What of an ask's branch the conversation it forks hasn't seen: that of `run`, from its message
    `answer`. All that came after the run's own ask, but for what it said itself: others may have written
    between its messages (it went on after its answer)."""
    ids = [c.id for c in branch]
    since = ids.index(run.comment if run.comment in ids else answer.id)  # its ask was deleted: after its answer
    return [c for c in branch[since + 1 :] if c.run != run.id and c.id != answer.id]


def _answer(thread: Thread, asked: Comment) -> str:
    """The prompt's last line: whom to answer, and where that is (to find it in list_comments, which shows other branches too)."""
    return (
        f"Answer the last comment, by {asked.author.name} (comment `{asked.id}` in thread `{thread.id}`; "
        "list_comments shows every branch of the thread, each comment with the one it replies to)."
    )


def ask_prompt(
    page: str,
    title: str,
    thread: Thread,
    branch: list[Comment],
    asked: Comment,
    new: list[Comment] | None = None,
    before: str | None = None,
    moved: str | None = None,
    at_work: list[Run] | None = None,
    *,
    program: AgentProgram,
) -> str:
    """The ask, from its branch of the thread (`branch`: the comments from the first to the ask): those
    `new` to the conversation it forks (`unseen`), or all of them. `before`: the session of an earlier
    conversation it starts afresh from. `moved`: where the answer is that its conversation forks from, in
    another thread (in words). `at_work`: the runs still at work on what it's about. `program`: what runs it."""
    still = _still_at_work(at_work or [], thread, branch)
    if moved is not None:
        return (
            f'{MOVED.format(where=moved)}\n\n{still}The new thread is on Pagefellow page "{title}" (`{page}`). {_quote(thread)}\n\n'
            f"The new thread:\n\n{_thread_text(branch)}\n\n---\n{_answer(thread, asked)}"
        )
    if new is not None:
        return f"{FORKED}\n\n{still}The thread continued:\n\n{_thread_text(new)}\n\n---\n{_answer(thread, asked)}"
    earlier = ""
    if before is not None:
        file = program.transcript(before)
        where = f", transcript `{file}`" if file else ""
        earlier = (
            f"An agent already worked on this, in an earlier conversation ({program.name} session `{before}`{where}). "
            "Its answers in this thread are below; it went quiet long enough that a new conversation was cheaper than going on "
            "with it. Look in its transcript only if you need details the thread doesn't give.\n\n"
        )
    return (
        f'You were asked in a comment on Pagefellow page "{title}" (`{page}`).\n\n{_quote(thread)}\n\n{earlier}{still}'
        f"The thread:\n\n{_thread_text(branch)}\n\n---\n{_answer(thread, asked)}"
    )
