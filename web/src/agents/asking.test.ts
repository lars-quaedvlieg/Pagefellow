import { expect, test } from "vitest";
import { asksAgent, describeChoice, mayAsk, modelLabel, sameChoice } from "./asking";

test("a model is named as Pagefellow names it; an id it can't read stays as it is", () => {
  expect(modelLabel("claude-opus-5-5")).toBe("Opus 5.5");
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
  ["no one asked", false],
])("%j asks the agent: %s", (body, asks) => {
  expect(asksAgent(body)).toBe(asks);
});

test("two choices are the same if both their model and effort are", () => {
  expect(sameChoice({ model: "a", effort: "low" }, { model: "a", effort: "low" })).toBe(true);
  expect(sameChoice({ model: "a", effort: "low" }, { model: "a", effort: "max" })).toBe(false);
  expect(sameChoice({ model: "a", effort: "low" }, null)).toBe(false);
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
