import { expect, test } from "vitest";
import { asksAgent, describeChoice, mayAsk, modelLabel, sameChoice, switchServer, withServers } from "./asking";

test("a model is named as Pagefellow names it; an id it can't read stays as it is", () => {
  expect(modelLabel("claude-opus-5-6")).toBe("Opus 5.6");
  expect(modelLabel("claude-fable-5-2")).toBe("Fable 5.2");
  expect(modelLabel("gpt-9")).toBe("gpt-9");
  expect(describeChoice({ model: "claude-haiku-5-5", effort: "max" })).toBe("Haiku 5.5 · max");
});

// The same cases as Pagefellow's own reading (tests/test_agent_runs.py): the box offers the choice when Pagefellow will see an ask.
test.each([
  ["@agent what does this mean?", true],
  ["Could you look, @Agent?", true],
  ["(@agent) tighten this", true],
  ["Thanks!\n\n@agent: and the next one", true],
  ["mail me at me@agent.example", false],
  ["the @agents are busy", false],
  ["@agent-pi run it", false],
  ["write `@agent` to ask it", false],
  ["```\n@agent in code\n```", false],
  ["> ask \\@agent to do it", false],
  ["no one asked", false],
])("%j asks the agent: %s", (body, asks) => {
  expect(asksAgent(body)).toBe(asks);
});

test("two choices are the same if both their model and effort are", () => {
  expect(sameChoice({ model: "a", effort: "low" }, { model: "a", effort: "low" })).toBe(true);
  expect(sameChoice({ model: "a", effort: "low" }, { model: "a", effort: "max" })).toBe(false);
  expect(sameChoice({ model: "a", effort: "low" }, null)).toBe(false);
});

test("a choice says the MCP servers it gives an ask by their labels, and two choices differ by their servers too", () => {
  const servers = [
    { name: "garmin", label: "garmin", where: "this machine", status: "connected", machine: "" },
    { name: "claude.ai Gmail", label: "Gmail", where: "claude.ai", status: "needs-auth", machine: "" },
  ];
  const opus = { model: "claude-opus-5-6", effort: "xhigh" as const };
  expect(describeChoice({ ...opus, servers: [] }, servers)).toBe("Opus 5.6 · xhigh");
  expect(describeChoice({ ...opus, servers: ["claude.ai Gmail"] }, servers)).toBe("Opus 5.6 · xhigh · Gmail");
  expect(describeChoice({ ...opus, servers: ["claude.ai Gmail", "garmin"] }, servers)).toBe("Opus 5.6 · xhigh · Gmail +1");
  expect(describeChoice({ ...opus, servers: ["gone"] }, servers)).toBe("Opus 5.6 · xhigh · gone"); // no longer listed: its name
  expect(sameChoice({ ...opus, servers: ["a", "b"] }, { ...opus, servers: ["b", "a"] })).toBe(true);
  expect(sameChoice({ ...opus, servers: ["a"] }, { ...opus, servers: [] })).toBe(false);
  // Only to read with them is another choice, and said; with no servers there's nothing to say.
  const reading = { ...opus, servers: ["claude.ai Gmail"], read_only: true };
  expect(describeChoice(reading, servers)).toBe("Opus 5.6 · xhigh · Gmail, read only");
  expect(describeChoice({ ...reading, servers: [] }, servers)).toBe("Opus 5.6 · xhigh");
  expect(sameChoice(reading, { ...reading, read_only: false })).toBe(false);
  expect(sameChoice({ ...reading, read_only: false }, { ...opus, servers: ["claude.ai Gmail"] })).toBe(true); // not said: no
  expect(withServers({ ...opus, servers: null }, reading)).toEqual(reading);
  // An ask from before servers could be chosen says none: a follow-up starts from the default's, as Pagefellow does.
  expect(withServers({ ...opus, servers: null }, { ...opus, servers: ["garmin"] }).servers).toEqual(["garmin"]);
  expect(withServers({ ...opus, servers: [] }, { ...opus, servers: ["garmin"] }).servers).toEqual([]);
  // A switch keeps the list's order, and a server chosen before that isn't listed now stays chosen.
  const listed = ["garmin", "claude.ai Gmail"];
  expect(switchServer({ ...opus, servers: ["gone"] }, listed, "claude.ai Gmail", true).servers).toEqual(["claude.ai Gmail", "gone"]);
  expect(switchServer({ ...opus, servers: ["claude.ai Gmail"] }, listed, "garmin", true).servers).toEqual(["garmin", "claude.ai Gmail"]);
  expect(switchServer({ ...opus, servers: ["garmin"] }, listed, "garmin", false).servers).toEqual([]);
});

test("who may ask: nobody on a hub without agents, the person anywhere, a guest where a share lets them", () => {
  const me = (guest: boolean, agents: boolean) => ({
    guest,
    email: guest ? "ada@example.com" : null,
    agents,
    recordings: false,
    adding_in: [],
  });
  const access = (agent: "off" | "approve" | "run", comments = true) => ({
    comments,
    agent,
    live: null,
    see_comments: false,
    see_editors: false,
    edit: false,
    resolve: false,
  });
  expect(mayAsk(me(false, true), null)).toBe(true);
  expect(mayAsk(me(false, false), null)).toBe(false);
  expect(mayAsk(me(true, true), access("approve"))).toBe(true);
  expect(mayAsk(me(true, true), access("off"))).toBe(false);
  expect(mayAsk(me(true, true), access("run", false))).toBe(false); // no comments, no asks
  expect(mayAsk(me(true, false), access("run"))).toBe(false);
});
