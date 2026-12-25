import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Changes, changed, hubChanges, pagesChanged } from "./changes";

const of = (...paths: string[]) => ({ paths, asks: [] });

/** The browser's connection, opened and dropped by the test. */
class FakeSource {
  static readonly CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 0;
  onopen = () => {};
  onerror = () => {};
  onmessage = (_: { data: string }) => {};
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  static get last() {
    return FakeSource.all.at(-1)!;
  }
  open() {
    this.readyState = 1;
    this.onopen();
  }
  /** Dropped: the browser tries again by itself. */
  drop() {
    this.readyState = 0;
    this.onerror();
  }
  /** Something else than Pagefellow answered: the browser gives up. */
  refuse() {
    this.readyState = 2;
    this.onerror();
  }
  say(...paths: string[]) {
    this.onmessage({ data: JSON.stringify(of(...paths)) });
  }
  close() {
    this.readyState = 2;
  }
}

let page: EventTarget & { visibilityState: string };
const look = (visible: boolean) => {
  page.visibilityState = visible ? "visible" : "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
};

let heard: Changes[];
let stop: () => void;
/** As the app starts: connected, then the first thing shown (which listens). */
const started = () => {
  hubChanges.open();
  FakeSource.last.open();
  stop = hubChanges.subscribe((changes) => heard.push(changes));
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeSource.all = [];
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("document", page);
  heard = [];
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("what Pagefellow says changed is passed on; what's loaded once it's connected isn't loaded again", () => {
  started();
  expect(FakeSource.all).toHaveLength(1);
  expect(heard).toEqual([]);
  FakeSource.last.say("notes/fourier", ".sources");
  expect(heard).toEqual([of("notes/fourier", ".sources")]);
});

test("what was loaded before it was connected may have changed meanwhile: said once", () => {
  hubChanges.open();
  stop = hubChanges.subscribe((changes) => heard.push(changes));
  expect(heard).toEqual([]);
  FakeSource.last.open();
  expect(heard).toEqual([null]);
  expect(FakeSource.all).toHaveLength(1);
});

test("everything that listens shares one connection, closed with the last", () => {
  started();
  const also: Changes[] = [];
  const stopAlso = hubChanges.subscribe((changes) => also.push(changes));
  expect(FakeSource.all).toHaveLength(1);
  FakeSource.last.say("a");
  expect(also).toEqual([of("a")]);
  stopAlso();
  expect(FakeSource.last.readyState).toBe(1);
  stop();
  expect(FakeSource.last.readyState).toBe(FakeSource.CLOSED);
});

test("the connection dropped and came back: anything may have changed meanwhile, said once", () => {
  started();
  FakeSource.last.drop();
  FakeSource.last.drop(); // tried again, not back yet
  expect(heard).toEqual([]);
  FakeSource.last.open();
  expect(heard).toEqual([null]);
  FakeSource.last.say("a");
  expect(heard).toEqual([null, of("a")]);
});

test("where the browser gives up, it's tried again, less and less often", () => {
  stop = hubChanges.subscribe((changes) => heard.push(changes));
  FakeSource.last.refuse(); // not even the first one opened
  vi.advanceTimersByTime(1000);
  expect(FakeSource.all).toHaveLength(2);
  FakeSource.last.refuse();
  vi.advanceTimersByTime(1000);
  expect(FakeSource.all).toHaveLength(2);
  vi.advanceTimersByTime(1000);
  expect(FakeSource.all).toHaveLength(3);
  FakeSource.last.open();
  expect(heard).toEqual([null]);
});

test("back after a while out of sight: a new connection, whatever the old one looks like", () => {
  started();
  look(false);
  vi.advanceTimersByTime(5_000);
  look(true); // a glance at another tab
  expect(FakeSource.all).toHaveLength(1);
  look(false);
  vi.advanceTimersByTime(10 * 60_000);
  look(true);
  expect(FakeSource.all).toHaveLength(2);
  expect(FakeSource.all[0].readyState).toBe(FakeSource.CLOSED);
  FakeSource.last.open();
  expect(heard).toEqual([null]);
});

test("what's told, to who shows what: a page or folder, or something else of Pagefellow's; nothing known, then anything", () => {
  expect(changed(of("notes/fourier", ".pagefellow"), "notes/fourier")).toBe(true);
  expect(changed(of("notes/fourier"), "notes", ".pagefellow")).toBe(false);
  expect(pagesChanged(of(".pagefellow", "notes/fourier"))).toBe(true);
  expect(pagesChanged(of(""))).toBe(true); // the top folder
  expect(pagesChanged(of(".pagefellow", ".sources"))).toBe(false);
  expect(pagesChanged(of())).toBe(false); // an agent's step
  expect(changed(null, "notes/fourier") && pagesChanged(null)).toBe(true);
});
