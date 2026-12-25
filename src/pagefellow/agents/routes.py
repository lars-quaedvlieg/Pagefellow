"""The agents' part of the API: what asks run with, what the person decides about one, what its agent did
and is doing, and the person's scheduled tasks. (The asks themselves go out with their comments:
`Agents.asked_on`.)"""

import contextlib
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Literal

from fastapi import APIRouter, Response

from pagefellow.agents import schemas
from pagefellow.agents.processes import of_unit, tail
from pagefellow.agents.program import AgentProgram, Asker, BadServer, Choice, Server, UnknownChoice
from pagefellow.agents.run import CantChangeRun, RunNotFound
from pagefellow.agents.schedules import BadSchedule, ScheduleNotFound
from pagefellow.agents.steps import Note
from pagefellow.api import refuse
from pagefellow.pages import PageNotFound

if TYPE_CHECKING:
    from pagefellow.agents.runs import AgentRuns

ERROR_HANDLERS = {
    RunNotFound: refuse(404),
    CantChangeRun: refuse(409),
    UnknownChoice: refuse(422),
    BadServer: refuse(422),
    ScheduleNotFound: refuse(404),
    BadSchedule: refuse(422),
}


def choice_of(choice: Choice) -> schemas.AgentChoice:
    servers = list(choice.servers) if choice.servers is not None else None
    return schemas.AgentChoice(model=choice.model, effort=choice.effort, servers=servers, read_only=choice.read_only)


def settings_of(runs: "AgentRuns", defaults: dict[Asker, Choice] | None = None, *, guests: bool = False) -> schemas.AgentSettings:
    """What asks run with and may be chosen. For guests, nothing of the person's MCP servers: theirs to choose, not guests'."""
    program: AgentProgram = runs.program
    defaults = defaults or runs.defaults()
    person, guest, helper = (choice_of(defaults[who]) for who in ("person", "guest", "helper"))
    if guests:
        person, guest, helper = (c.model_copy(update={"servers": None, "read_only": False}) for c in (person, guest, helper))
    models = [schemas.AgentModel(id=id_, label=label) for id_, label in program.models.items()]
    listed = None if guests else runs.servers_listed()
    return schemas.AgentSettings(
        person=person,
        guest=guest,
        helper=helper,
        after_limit=runs.after_limit(),
        models=models,
        efforts=list(program.efforts),
        servers=[] if guests else [server_of(server) for server in runs.servers()],
        servers_listed=datetime.fromtimestamp(listed, UTC).isoformat(timespec="seconds") if listed else None,
        terminal=program.terminal,
        steers=program.takes_messages,
    )


def server_of(server: Server) -> schemas.AgentServer:
    return schemas.AgentServer(name=server.name, label=server.label, where=server.where, status=server.status, machine=server.machine)


def router(runs: "AgentRuns") -> APIRouter:
    """The person's."""
    api = APIRouter()

    # What asks of @agent run with unless the asker chooses: the person's, and guests'.

    @api.get("/agent-settings", response_model=schemas.AgentSettings)
    def get_agent_settings():
        return settings_of(runs)

    @api.put("/agent-settings", response_model=schemas.AgentSettings)
    def set_agent_settings(new: schemas.AgentSettingsChange):
        choice = lambda c: runs.program.choice(c.model, c.effort, c.servers, c.read_only)
        person, guest, helper = choice(new.person), choice(new.guest), choice(new.helper) if new.helper else None
        if new.after_limit is not None:
            runs.set_after_limit(new.after_limit)
        return settings_of(runs, runs.set_defaults(person, guest, helper))

    @api.post("/agent-settings/servers", response_model=schemas.AgentSettings)
    def check_servers():
        """Where the person's MCP servers stand now, asked of the agent program again (some seconds)."""
        runs.check_servers()
        return settings_of(runs)

    # The person approves a guest's ask, stops one, tries one again, and says how a follow-up whose
    # conversation went cold goes on (resume it, or afresh).

    @api.post("/agent-runs/{run}/{action}", response_model=schemas.AgentRun)
    def change_run(run: str, action: Literal["approve", "decline", "stop", "retry", "resume", "fresh"]):
        acts = {"approve": runs.approve, "decline": runs.decline, "stop": runs.stop, "retry": runs.retry}
        return {**acts, "resume": runs.resume, "fresh": runs.fresh}[action](run)

    # What an ask's agent did and when (its steps on a clock, from its log), and what its unit is
    # running now: the person's only (a guest sees how far a run is, `Run.seen_by`).

    @api.get("/agent-runs/{run}/steps", response_model=schemas.RunSteps)
    def run_steps(run: str):
        steps = runs.steps(run)
        return schemas.RunSteps(
            began=steps.began,
            last=steps.last,
            steps=[schemas.RunStep.model_validate(step, from_attributes=True) for step in steps.steps.values()],
            notes=[note_of(note) for note in steps.notes],
        )

    def note_of(note: Note) -> schemas.RunNote:
        made = schemas.RunNote.model_validate(note, from_attributes=True)
        return made.model_copy(update={"sent_by": runs.sent_by(note.sender)}) if note.sender else made  # who it's from

    @api.get("/agent-runs/{run}/processes", response_model=schemas.RunNow)
    def run_processes(run: str):
        found = runs.get(run)
        now = time.time()
        output = lambda step: tail(file) if step.output and (file := runs.program.job_output(step.output)) else None
        jobs = [
            schemas.RunJob(label=step.label, seconds=now - step.start, output=output(step))
            for step in runs.steps(run).running()
            if step.kind == "background"
        ]
        running = of_unit(found.unit, runs.program.is_shell) if found.status in ("running", "answered") else []
        return schemas.RunNow(processes=[schemas.RunProcess.model_validate(p, from_attributes=True) for p in running], jobs=jobs)

    # The helpers a run's agent asked (@agent in its comments), each where it was asked.
    @api.get("/agent-runs/{run}/helpers", response_model=list[schemas.AgentHelper])
    def run_helpers(run: str):
        helpers = []
        for helper in runs.helpers_of(run):
            with contextlib.suppress(PageNotFound):  # its page was deleted since
                title = runs.store.get(helper.path).title
                helpers.append(schemas.AgentHelper(page=helper.path, page_title=title, thread=helper.thread, run=runs.as_sent(helper)))
        return helpers

    # Scheduled tasks (`pagefellow.agents.schedules`): the person's only. Agents set them up with their own
    # tools (`pagefellow.agents.tools`).

    tasks = runs.schedules
    chosen = lambda agent: runs.program.choice(agent.model, agent.effort) if agent else None  # its servers are given beside it

    @api.get("/schedules", response_model=list[schemas.ScheduledTask])
    def list_schedules():
        return [tasks.sent(task) for task in tasks.all()]

    @api.post("/schedules", response_model=schemas.ScheduledTask, status_code=201)
    def add_schedule(new: schemas.NewScheduledTask):
        given = new.model_dump(exclude={"agent"})
        return tasks.sent(tasks.add(**given, made_by=runs.person.name, choice=chosen(new.agent)))

    @api.patch("/schedules/{task}", response_model=schemas.ScheduledTask)
    def change_schedule(task: str, change: schemas.ScheduledTaskChange):
        given = change.model_dump(exclude={"agent"})
        return tasks.sent(tasks.change(task, **given, choice=chosen(change.agent)))

    @api.delete("/schedules/{task}", status_code=204)
    def delete_schedule(task: str):
        tasks.remove(task)
        return Response(status_code=204)

    @api.post("/schedules/{task}/run", response_model=schemas.ScheduledTask)
    def run_schedule(task: str):
        """Runs it now (paused or not): a new thread on its page, answered like when it comes due."""
        tasks.run_now(task)
        return tasks.sent(tasks.get(task))

    return api


def guest_router(runs: "AgentRuns") -> APIRouter:
    """Guests': what their asks may run with, and what those start from (the guests' default); read only."""
    api = APIRouter()

    @api.get("/agent-settings", response_model=schemas.AgentSettings)
    def get_agent_settings():
        return settings_of(runs, guests=True)

    return api
