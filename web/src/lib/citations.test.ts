import { describe, expect, it } from "vitest";
import type { Source } from "@/api";
import { bracketedParts, byAuthor, labelsOf, nameOf, narrativeText, referenceOf, referenceText, writtenName } from "./citations";

const source = (id: string, families: string[], year: number | null, extra: Partial<Source> = {}): Source => ({
  id,
  type: "article-journal",
  title: `Title of ${id}`,
  author: families.map((family) => ({ family })),
  issued: year ? { "date-parts": [[year]] } : null,
  ...extra,
});

const SOKOTA = source("sokota2026", ["Sokota", "Vinitsky", "Farina"], 2026, {
  title: "Scalable decision-making",
  "container-title": "Nature",
  volume: "658",
  issue: "8134",
  page: "55–59",
  DOI: "10.1038/x",
});

describe("labels", () => {
  it("name one author, two, or the first et al.; years told apart where they'd read the same", () => {
    const labels = labelsOf([
      SOKOTA,
      source("perolat2022", ["Perolat"], 2022),
      source("a", ["Fan", "Farina"], 2025, { title: "B second" }),
      source("b", ["Fan", "Farina"], 2025, { title: "A first" }),
      source("org", [], null, { "container-title": "Gymnasium docs" }),
    ]);
    expect(labels.get("sokota2026")).toEqual({ names: "Sokota et al.", year: "2026" });
    expect(labels.get("perolat2022")).toEqual({ names: "Perolat", year: "2022" });
    expect([labels.get("b")?.year, labels.get("a")?.year]).toEqual(["2025a", "2025b"]);
    expect(labels.get("a")?.names).toBe("Fan and Farina");
    expect(labels.get("org")).toEqual({ names: "Gymnasium docs", year: "n.d." });
  });
});

describe("citations in the text", () => {
  const sources = [SOKOTA, source("perolat2022", ["Perolat"], 2022, { URL: "https://arxiv.org/abs/1" })];
  const library = { sources: new Map(sources.map((s) => [s.id!, s])), labels: labelsOf(sources) };

  it("read author–year, with what's written around them, each linked to its source", () => {
    const parts = bracketedParts(
      [
        { key: "sokota2026", prefix: "see", suffix: "p. 3", suppressAuthor: false },
        { key: "perolat2022", prefix: "", suffix: "", suppressAuthor: true },
        { key: "nowhere", prefix: "", suffix: "", suppressAuthor: false },
      ],
      library,
    );
    expect(parts.map((p) => p.text)).toEqual(["see Sokota et al., 2026, p. 3", "2022", "@nowhere"]);
    expect(parts.map((p) => p.href)).toEqual(["https://doi.org/10.1038/x", "https://arxiv.org/abs/1", null]);
    expect(parts.map((p) => p.known)).toEqual([true, true, false]);
    expect(parts[0].title).toBe("Sokota, Vinitsky and Farina (2026). Scalable decision-making. Nature, 658(8134): 55–59.");
    expect(narrativeText(library.labels.get("sokota2026")!)).toBe("Sokota et al. (2026)");
  });
});

describe("references", () => {
  it("list every author up to six, then the first three and others", () => {
    const many = source("many", ["A", "B", "C", "D", "E", "F", "G"], 2022);
    expect(referenceOf(many, { names: "A et al.", year: "2022" }).authors).toBe("A, B, C and others");
    expect(referenceOf(SOKOTA, { names: "", year: "2026" })).toEqual({
      authors: "Sokota, Vinitsky and Farina",
      year: "2026",
      title: "Scalable decision-making",
      venue: "Nature",
      details: "658(8134): 55–59",
      link: "https://doi.org/10.1038/x",
      note: null,
    });
    const graded = { ...SOKOTA, note: "Evidence grade A." };
    expect(referenceText(graded, { names: "", year: "2026" })).toMatch(/55–59\. Evidence grade A\.$/);
    const page = source("page", [], null, { type: "webpage", title: "Gymnasium", URL: "https://gymnasium.farama.org" });
    expect(referenceText(page, { names: "Gymnasium", year: "n.d." })).toBe("Gymnasium (n.d.).");
  });

  it("link only where a link can't run code: a source's address is anyone's writing", () => {
    const label = { names: "Page", year: "n.d." };
    const at = (URL: string) => referenceOf(source("page", [], null, { type: "webpage", title: "Page", URL }), label).link;
    expect(at("https://gymnasium.farama.org")).toBe("https://gymnasium.farama.org");
    expect(at("java\tscript:alert(1)")).toBeNull();
    expect(at("\x01javascript:alert(1)")).toBeNull();
  });

  it("are in author order, then by year", () => {
    const entries = [source("z", ["Zhou"], 2020), source("a2", ["Abe"], 2021), source("a1", ["Abe"], 2019)].map((s) => ({
      source: s,
      label: { names: "", year: String(s.issued?.["date-parts"]?.[0][0]) },
    }));
    expect(entries.sort(byAuthor).map((e) => e.source.id)).toEqual(["a1", "a2", "z"]);
  });
});

describe("names in a form", () => {
  it("are read as people write them, as the backend reads them", () => {
    expect(nameOf("Samuel Sokota")).toEqual({ family: "Sokota", given: "Samuel" });
    expect(nameOf("Sokota, Samuel")).toEqual({ family: "Sokota", given: "Samuel" });
    expect(nameOf("Bart de Vylder")).toEqual({ family: "de Vylder", given: "Bart" });
    expect(nameOf("Plato")).toEqual({ family: "Plato" });
    expect(writtenName({ family: "de Vylder", given: "Bart" })).toBe("Bart de Vylder");
    expect(writtenName({ literal: "Farama Foundation" })).toBe("Farama Foundation");
  });
});
