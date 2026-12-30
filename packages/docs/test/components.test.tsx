import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DocsLayout } from "../src/components/index";
import { createDocs } from "../src/index";

const docs = createDocs({ name: "Example", url: "https://example.com", root: "/nowhere", areas: ["Start"] });
const page = (file: string, title: string, body = "Words.") =>
  docs.renderDoc(file, `---\ntitle: ${title}\narea: Start\n---\n# ${title}\n\n${body}\n`);
const pages = [
  page("index.md", "Docs"),
  page("concepts/index.md", "Concepts"),
  page("concepts/teams.md", "Teams", "## Keys\n\nA key."),
  page("other/index.md", "Other"),
  page("other/more.md", "More"),
];
const render = (href: string, sticky = false) => {
  const current = pages.find((candidate) => candidate.href === href);
  if (!current) throw new Error(href);
  return renderToStaticMarkup(
    <DocsLayout page={current} tree={docs.navTree(pages)} name="Example" stickyHeader={sticky} />,
  );
};

describe("DocsLayout", () => {
  const html = render("/docs/concepts/teams/");

  it("marks the one page being read, and opens only the section it sits in", () => {
    // The tree is drawn twice: beside the page, and folded above it on a narrow screen.
    expect(html.match(/aria-current="page"/g)).toHaveLength(2);
    expect(html).toContain('<a href="/docs/concepts/teams/" class="treeLink" aria-current="page">Teams</a>');
    expect(html).toContain('<details open=""><summary class="treeArrow" aria-label="Pages in Concepts">');
    expect(html).toContain('<details><summary class="treeArrow" aria-label="Pages in Other">');
  });

  it("draws the page and its outline, and no outline for a page with no headings", () => {
    expect(html).toContain('<h2 id="keys">Keys</h2>');
    expect(html).toContain('<li data-depth="2"><a href="#keys">Keys</a></li>');
    expect(render("/docs/")).not.toContain("On this page");
  });

  it("has a labelled search box, and stops under a header that sticks", () => {
    expect(html).toMatch(/<label for="([^"]+)" class="label">Search the docs<\/label><input id="\1" type="search"/);
    expect(html).not.toContain("data-sticky-header");
    expect(render("/docs/", true)).toContain('data-sticky-header="true"');
  });
});

const src = path.join(import.meta.dirname, "..", "src");
const files = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? files(file) : [file];
  });

describe("what ships", () => {
  it("has one client component, the search box, and nothing it loads reaches Node or the renderer", () => {
    const client = files(src).filter((file) => /^\s*"use client"/.test(readFileSync(file, "utf8")));
    expect(client.map((file) => path.relative(src, file))).toEqual(["components/DocsSearch.tsx"]);
    const search = readFileSync(client[0] ?? "", "utf8");
    expect([...search.matchAll(/from "([^"]+)"/g)].map((match) => match[1]).sort()).toEqual([
      "../search",
      "../search-index-path",
      "./DocsSearch.module.css",
      "react",
    ]);
    for (const file of ["search.ts", "search-index-path.ts"]) {
      expect(readFileSync(path.join(src, file), "utf8")).not.toMatch(/^import /m);
    }
  });

  it("names no product and no product's color: the styles read the site's tokens", () => {
    for (const file of files(src)) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/streamlane|driftline|color-(ink|signal|deep|tide)/i);
    }
  });
});
