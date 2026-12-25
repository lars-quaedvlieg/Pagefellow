"""What an agent is told: how being asked in a comment works, and its ask, with as much of the thread as
it hasn't seen.

What the person wants of their agents isn't Pagefellow's to say: that's in their own instructions to the
program, which it reads for these as for any session (Claude Code: their CLAUDE.md).
"""

from collections.abc import Mapping
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING

from pagefellow.agents.program import AgentProgram
from pagefellow.agents.run import Run
from pagefellow.agents.steps import short
from pagefellow.comments import Comment, Thread

if TYPE_CHECKING:
    from pagefellow.agents.schedules import Due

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
    "and do only what you're asked here. If that changes the work, tell the run (ListAgents: its session's "
    "name ends in “· <its run>”; then SendMessage, and say it needn't answer). To the person you're one "
    "agent: write “I'm still working on it”, not “another agent”."
)


# A reply asking @agent while it works on an ask on that branch: it reaches the agent after its current step.
STEER = (
    "{said}\n\n---\nThis was written in the thread while you work (comment `{comment}` in thread `{thread}`), and "
    "comes after what you were asked there: take it into account from here, and change course if it says so. First "
    "write a sentence or two for them on what you'll do about it (it's posted in the thread as your reply to them), "
    "then go on. Your final message still answers everything."
)


# An agent asks agents (2026-12-11): @agent in a comment it writes, as many as it sees fit, anywhere (the
# person's call: no caps, no hard limits; the plan's usage limit is what it spends, and it can look). One
# layer deep: the agents it asks can't ask agents. Who answers is the thread's business: a new thread is a
# new agent; a reply goes on with the agent that answered above it (the person: "make sure the agents are
# aware that new threads are new identities and same threads are the same").
ASKING = (
    "You can ask other agents to work alongside you: write a comment that asks @agent (add_comment, or "
    "reply_to_comment), as many as you see fit. Who answers follows the thread, as for the person: "
    "**a new thread is a new agent**, which knows only what that thread says (write the ask to stand alone); "
    "**a reply in a thread is the same agent going on**: the one that answered above it, with everything it did "
    "and knows (reply under a helper's answer to go on with that helper). So don't ask in your own thread: that "
    "would be a copy of you from before this ask. Helpers run with {helper}. Each one's answer comes back to you "
    "here as a message, and your run stays open until every helper you asked has answered: if you have nothing "
    "else to do meanwhile, end your turn (what you write then is posted as a note on how far you are), and go on "
    "when their answers come. They all spend the plan's usage limit: `usage_limits` says how much is left. The "
    "agents you ask can't ask agents themselves. Write @agent outside code only when you mean to ask one."
)

HELPER = (
    "You're a helper: an agent at work on {where} asked you this. Your final message is posted in this thread, "
    "and goes back to that agent as a message: make it everything it needs from you, since it can't ask you "
    "anything mid-way (it can reply to your answer, to go on with you). You can't ask other agents: an @agent "
    "you write starts nothing."
)

HELPER_ANSWERED = (
    "{said}\n\n---\nThis is the answer of a helper you asked (its thread `{thread}` on `{page}`; its ask: comment "
    "`{asked}`). Take it into account and go on; once every helper you asked has answered, your final message is "
    "your answer to the thread you were asked in. Don't post this answer again in the thread: it's there already."
)

HELPER_ENDED = (
    "The helper you asked in thread `{thread}` on `{page}` (comment `{asked}`) {ended}. Go on without it, or ask "
    "again if you still need it."
)

# Which of the person's MCP servers it has (2026-12-16: the person chooses them for each ask, and the rest are left
# out, each costing tokens at every step): without this, an agent missing one wouldn't know it could have it.
SERVERS = (
    "Of the person's MCP servers, this ask has {on}{off}. If you need one that's off, say so in your answer: the person "
    "switches it on in the agent menu of the comment box and asks again (or for every ask, in Settings → Agents)."
)
# An ask that may only read with them (2026-12-24): their other tools are missing, or refused, and it shouldn't go round that.
ONLY_READS = (
    " It may only read with them: their tools that send, change or delete anything are off, on purpose, so don't do that "
    "another way either. If it's needed, say so in your answer."
)

# A server on another machine isn't there when that machine is off, and nothing else says so to the agent.
ELSEWHERE = (
    " On another machine: {which}. If its tools aren't there, that machine couldn't be reached when you started (it's off, "
    "or not connected): say so in your answer, the person asks again once it's on."
)

GUESTS_SERVERS = (  # a guest neither sees the person's servers nor switches them on: not theirs to know
    "A guest asked: of the person's MCP servers, this ask has {on}; the rest are off, and which ones guests' asks get "
    "is the person's to set."
)

CARRY_ON = (
    "The plan's usage limit stopped you {when}, before you finished; it has reset. Go on with what you were asked, "
    "where you left off (comments written in the thread meanwhile: list_comments on `{page}`, thread `{thread}`). "
    "Your final message is still your answer there."
)


def asking(helper: str) -> str:
    """What a run is told of asking other agents (`helper`: what they run with, in words)."""
    return ASKING.format(helper=helper)


def helper(where: str) -> str:
    """What a helper is told of who asked it, and where its answer goes."""
    return HELPER.format(where=where)


def helper_answered(page: str, thread: Thread, asked: str, answer: Comment) -> str:
    """The message to a lead with a helper's answer."""
    return HELPER_ANSWERED.format(said=answer.body, thread=thread.id, page=page, asked=asked)


def helper_ended(page: str, thread: str, asked: str, ended: str) -> str:
    """The message to a lead whose helper ended without an answer (`ended`: "failed: …", "was stopped", …)."""
    return HELPER_ENDED.format(page=page, thread=thread, asked=asked, ended=ended)


def servers(on: list[str], off: list[str], guest: bool = False, read_only: bool = False, machines: Mapping[str, str] | None = None) -> str:
    """What a run is told of the person's MCP servers: those it has, and those switched off (not named to a guest's),
    whether it may only read with them, and which run on another machine (`machines`: its name, by server's)."""
    has = ", ".join(f"`{name}`" for name in on) if on else "none (only Pagefellow's)"
    only = ONLY_READS if on and read_only else ""
    if guest:
        return GUESTS_SERVERS.format(on=has) + only
    elsewhere = ", ".join(f"`{name}` (`{machines[name]}`)" for name in on if name in machines) if machines else ""
    if elsewhere:
        only = ELSEWHERE.format(which=elsewhere) + only
    return SERVERS.format(on=has, off=f"; switched off: {', '.join(f'`{name}`' for name in off)}" if off else "") + only


def carry_on(page: str, thread: str, when: str) -> str:
    """The message to a run the usage limit stopped, going on from its own conversation once it reset."""
    return CARRY_ON.format(page=page, thread=thread, when=when)


def steer(thread: Thread, comment: Comment) -> str:
    """The message to an agent at work, for a reply that asks @agent on its branch."""
    return STEER.format(said=_comment_text(comment), comment=comment.id, thread=thread.id)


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
        f"run `{run.id}`, for comment `{run.comment}`"
        + (f" on another branch of this thread, “{beside[run.comment]}”" if run.comment in beside else "")
        + (f" (now: {run.activity})" if run.activity else "")
        for run in runs
    ]
    said = f"another run of yours, {each[0]}" if len(each) == 1 else f"other runs of yours: {'; '.join(each)}"
    return f"{AT_WORK.format(runs=said)}\n\n"


def unseen(branch: list[Comment], run: Run, answer: Comment) -> list[Comment]:
    """What of an ask's branch the conversation it forks hasn't seen: that of `run`, from its message
    `answer`. All that came after the run's own ask, but for what it said itself and the replies it was told
    while it worked: others may have written between its messages (it went on after its answer)."""
    ids = [c.id for c in branch]
    since = ids.index(run.comment if run.comment in ids else answer.id)  # its ask was deleted: after its answer
    told = {steer.comment for steer in run.steers if steer.taken}
    return [c for c in branch[since + 1 :] if c.run != run.id and c.id != answer.id and c.id not in told]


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
    role: str = "",
) -> str:
    """The ask, from its branch of the thread (`branch`: the comments from the first to the ask): those
    `new` to the conversation it forks (`unseen`), or all of them. `before`: the session of an earlier
    conversation it starts afresh from. `moved`: where the answer is that its conversation forks from, in
    another thread (in words). `at_work`: the runs still at work on what it's about. `program`: what runs it.
    `role`: what it's told of asking other agents, or of being a helper (`asking`, `helper`)."""
    still = _still_at_work(at_work or [], thread, branch) + (f"{role}\n\n" if role else "")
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


# A scheduled task's run: nobody asked just now, so its answer is a report to read later (2026-12-11).
SCHEDULED = (
    'This is a run of a scheduled task of the person\'s, "{name}" ({when}, {zone} time), set up on {created}. '
    '{came}. Pagefellow started a new comment thread for it on page "{title}" (`{page}`), '
    "whose first comment is the task, and your final message is posted as the reply: it shows in the person's inbox. "
    "{previous}\n\n"
    "Nobody is waiting on you: do the task as it says, and make your final message a report the person reads later, "
    "short, with what they need to know or decide. If there's nothing worth saying, say so in a line. "
    "Don't change or delete the task itself (the tools for scheduled tasks), unless it says to: if it no longer makes sense, say so."
)


def scheduled_prompt(
    page: str, title: str, thread: Thread, asked: Comment, due: "Due", at_work: list[Run] | None = None, role: str = ""
) -> str:
    """A scheduled task's run, in a new conversation: what the task is, when it came due, where its
    previous run answered (to read if it matters), and the task itself (`asked`, its thread's first comment)."""
    from pagefellow.agents.schedules import in_words, spoken  # what a schedule is: only scheduled runs need it

    task = due.task
    created = datetime.fromisoformat(task.created).astimezone(task.zone)
    if due.previous:
        before = due.previous
        then = spoken(datetime.fromisoformat(before.created).astimezone(task.zone))
        previous = (
            f"Its previous run was on {then} ({before.status}), in thread `{before.thread}` on `{before.path}`: "
            "read it with list_comments if what it found matters now."
        )
    else:
        previous = "This is its first run."
    if due.by_hand:
        came = f"The person ran it by hand, now ({spoken(due.planned)}), not at one of its times"
    elif due.late:
        came = f"It came due {spoken(due.planned)}, and runs late (the hub was off, or the task paused, at that time)"
    else:
        came = f"It came due {spoken(due.planned)}"
    about = SCHEDULED.format(
        name=task.name,
        when=in_words(task),
        zone=task.timezone,
        created=spoken(created),
        came=came,
        title=title,
        page=page,
        previous=previous,
    )
    still = _still_at_work(at_work or [], thread, [asked]) + (f"{role}\n\n" if role else "")
    return f"{about}\n\n{still}The task:\n\n{asked.body}\n\n---\nDo the task in comment `{asked.id}` in thread `{thread.id}` on `{page}`."
