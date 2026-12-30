import { describe, expect, it } from "vitest";

import { createDocs, docPassages, plainText, sectionsOf } from "../src/index";
import {
  bestPerDocument,
  boostFactor,
  indexPassages,
  matchWeight,
  type Passage,
  quotePassage,
  searchPassages,
  searchTerms,
  stem,
} from "../src/search";

const teams = createDocs({ name: "Example", url: "https://example.com", root: "/nowhere", areas: [] }).renderDoc(
  "concepts/teams.md",
  "---\ntitle: Teams\n---\n# Teams\n\nA team owns its items. See [workflows](workflows.md).\n\n## Keys\n\nEach team has a **key**, like ENG.\n\n```\n## not a heading\n```\n\n### Changing a key\n\nAn old key still resolves.\n",
);

describe("the search index", () => {
  it("splits a page at its headings, with the anchors the page gave them, never inside a code fence", () => {
    expect(sectionsOf(teams).map(({ heading, anchor }) => [heading, anchor])).toEqual([
      [undefined, undefined],
      ["Keys", "keys"],
      ["Changing a key", "changing-a-key"],
    ]);
  });

  it("makes a passage per section whose id is the address it opens", () => {
    const passages = docPassages([teams]);
    expect(passages.map(({ id }) => id)).toEqual([
      "/docs/concepts/teams/",
      "/docs/concepts/teams/#keys",
      "/docs/concepts/teams/#changing-a-key",
    ]);
    expect(passages[0]?.text).toBe("A team owns its items. See workflows.");
    expect(passages[1]?.text).toContain("Each team has a key, like ENG.");
  });

  it("drops Markdown's marks, comments and Markset fences from the words", () => {
    expect(plainText("<!-- x -->\n:::card\n> **Bold** and `code` in a [link](/a/)\n:::")).toBe(
      "Bold and code in a link",
    );
  });

  it("ranks the section that answers first", () => {
    expect(searchPassages(indexPassages(docPassages([teams])), "change the key", { limit: 3 })[0]?.passage.id).toBe(
      "/docs/concepts/teams/#changing-a-key",
    );
  });
});

const passage = (id: string, title: string, text: string): Passage => ({
  id,
  document: id.split("/")[0] ?? id,
  title,
  heading: "Guidance",
  text,
});
const index = indexPassages([
  passage("BLOCKED/1", "When work is blocked", "While an item is blocked, Start is not offered."),
  passage("FILES/1", "Attaching images and files", "A file can be at most 25 MB; a larger one is refused."),
  passage("VOTES/1", "Voting", "Each person places their dots in Vote."),
  passage("CHAT/1", "Connecting Slack", "An admin connects the Slack app."),
]);
const ids = (question: string, options = {}) =>
  searchPassages(index, question, { limit: 5, ...options }).map(({ passage: { id } }) => id);

describe("the words of a question", () => {
  it("drops the words that ask rather than say, single letters and stop words, and stems the rest", () => {
    expect(searchTerms("Why can't I start this blocked task?")).toEqual(["start", "block", "task"]);
  });

  it("drops the words it is told say nothing, such as the product's own name", () => {
    expect(searchTerms("Example files", new Set(["example"]))).toEqual(["file"]);
    const named = indexPassages([passage("A/1", "Example", "Example")], { ignored: new Set(["example"]) });
    expect(searchPassages(named, "example", { limit: 5 })).toEqual([]);
  });

  it("stems lightly, keeps short words whole, and matches a stem that starts another a little less", () => {
    expect(["blocked", "blocks", "blocking", "stories", "files", "matches", "class"].map(stem)).toEqual([
      "block",
      "block",
      "block",
      "story",
      "file",
      "match",
      "class",
    ]);
    expect(matchWeight("attach", "attach")).toBe(1);
    expect(matchWeight("attachment", "attach")).toBeCloseTo(0.7);
    expect(matchWeight("doc", "docs")).toBe(0);
  });
});

describe("ranking", () => {
  it("puts the passage that answers first, and finds nothing for a question no passage touches", () => {
    expect(ids("Why can't I start a blocked task?")[0]).toBe("BLOCKED/1");
    expect(ids("How big can an attachment be?")[0]).toBe("FILES/1");
    expect(ids("What is the capital of France?")).toEqual([]);
    expect(ids("How do I?")).toEqual([]);
  });

  it("leaves out the documents it is told to, and ranks the page's own higher among those the words match", () => {
    expect(ids("Slack", { exclude: new Set(["CHAT"]) })).toEqual([]);
    const plain = searchPassages(index, "file refused", { limit: 5 });
    const boosted = searchPassages(index, "file refused", { limit: 5, boost: new Set(["FILES"]) });
    expect(boosted[0]?.score).toBeCloseTo((plain[0]?.score ?? 0) * boostFactor);
    expect(ids("vote", { boost: new Set(["CHAT"]) })).toEqual(["VOTES/1"]);
  });

  it("keeps to the limit, ties by id, and lists each document once at its best passage", () => {
    const tied = indexPassages([passage("B/1", "Same", "word"), passage("A/1", "Same", "word")]);
    expect(searchPassages(tied, "word", { limit: 1 }).map(({ passage: { id } }) => id)).toEqual(["A/1"]);
    const ranked = ["a#x", "a#y", "b", "a"].map((id, at) => ({
      passage: { id, document: id.split("#")[0] ?? id, title: id, text: "" },
      score: 10 - at,
    }));
    expect(bestPerDocument(ranked, 2).map(({ passage: { id } }) => id)).toEqual(["a#x", "b"]);
  });

  it("quotes from the start when the match shows there, and a long passage from the sentence that matched", () => {
    expect(quotePassage("Each team has a key, like ENG.", "key")).toBe("Each team has a key, like ENG.");
    const text = `${"Filler words that say nothing at all. ".repeat(6)}An old key still resolves after a move. ${"More. ".repeat(30)}`;
    const quoted = quotePassage(text, "resolve", 60);
    expect(quoted.startsWith("…An old key still resolves")).toBe(true);
    expect(quoted.endsWith("…")).toBe(true);
  });
});
