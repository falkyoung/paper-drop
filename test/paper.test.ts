import assert from "node:assert/strict";
import { test } from "node:test";
import { bibKeys, bibtexFor, citekeyFor, fileNameFor, putBibEntry, titleAndAuthorMatch, type Paper } from "../src/paper.ts";

const paper = (title: string, authors: [string, string][], year = "2026"): Paper => ({
  type: "misc", title, authors: authors.map(([first, last]) => ({ first, last })), year,
  abstract: "", venue: "arXiv", volume: "", number: "", pages: "", publisher: "", doi: "", arxiv: "", url: "",
});

test("citekeys like Better BibTeX", () => {
  const key = (p: Paper) => citekeyFor(p, new Set());
  assert.equal(key(paper("Autonomous fixed-wing interception using RL", [["Silvan", "van Hamersveld"]])),
    "vanhamersveldAutonomousFixedwingInterception2026");
  assert.equal(key(paper("Decentralized End-to-End Multi-AAV Pursuit", [["", "Li"]])), "liDecentralizedEndtoEndMultiAAV2026");
  assert.equal(citekeyFor(paper("A Test", [["", "Li"]]), new Set(["liTest2026", "liTest2026a"])), "liTest2026b");
});

test("file names", () => {
  const template = "{{author}} - {{year}} - {{title}}";
  assert.equal(fileNameFor(paper("A: B?", [["", "Gavin"], ["", "Bronz"]]), template, "and"), "Gavin and Bronz - 2026 - A B");
  assert.equal(fileNameFor(paper("T", [["", "A"], ["", "B"], ["", "C"]], ""), template, "and"), "A et al. - T");
});

test("a paper whose title is the start of another title is rejected", () => {
  const page = "Geometric Tracking Control of a Quadrotor UAV on SE(3)\nfor Extreme Maneuverability\nTaeyoung Lee∗, Melvin Leok";
  const short = "Geometric tracking control of a quadrotor UAV on SE(3)";
  assert.equal(titleAndAuthorMatch(paper(short, [["Taeyoung", "Lee"]]), page), false);
  assert.equal(titleAndAuthorMatch(paper(short + " for extreme maneuverability", [["Taeyoung", "Lee"]]), page), true);
});

test("bib entries are added and replaced", () => {
  const entry = (title: string, key: string) => bibtexFor(paper(title, [["", "Li"]]), key);
  const bib = putBibEntry(putBibEntry("", entry("One {x} & more", "a1")), entry("Two", "b2"));
  assert.deepEqual(bibKeys(bib), ["a1", "b2"]);
  const replaced = putBibEntry(bib, entry("New", "c3"), "a1");
  assert.deepEqual(bibKeys(replaced), ["c3", "b2"]);
  assert.ok(replaced.includes("{{Two}}") && !replaced.includes("One"));
});
