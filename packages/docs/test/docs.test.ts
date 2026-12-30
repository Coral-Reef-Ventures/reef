import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDocs, type DocPage, fitDescription, markdownHref } from "../src/index";

const page = (title: string, front: string, body = `About ${title}.`) =>
  `---\nmarkset: 0\ntitle: ${title}\n${front}\n---\n\n# ${title}\n\n${body}\n`;

const files: Record<string, string> = {
  "README.md": "# For writers\n",
  "index.md": page("Docs", "order: 0", "Start with [GitHub](github.md)."),
  "getting-started.md": page("Getting started", "area: Get started\norder: 1"),
  "github.md": page("GitHub", "area: Connect\norder: 3"),
  "concepts/index.md": page("Concepts", "area: Get started\norder: 2"),
  "concepts/teams.md": page("Teams", "order: 1", "See [roles](../help/KB-ROLES.md)."),
  // The help section is the site's own, so its folder is never read as files.
  "help/stray.md": page("Stray", "order: 1"),
};

let root = "";
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "reef-docs-"));
  for (const [file, source] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), source);
  }
});
afterAll(() => rm(root, { recursive: true, force: true }));

const make = (from = root) =>
  createDocs({
    name: "Example",
    url: "https://example.com",
    root: from,
    areas: ["Get started", "Connect"],
    sections: {
      help: {
        lowerCase: true,
        pages: async (render) => [
          render("help/index.md", page("Help", "area: Get started\norder: 9", "## Start here\n\nThe first ones.")),
          render("help/KB-ROLES.md", page("Roles", "order: 1")),
        ],
        groups: (pages) => [{ title: "Start here", pages }],
      },
    },
  });
const bare = createDocs({ name: "Example", url: "https://example.com", root: "/nowhere", areas: ["Connect"] });

describe("rendering a page", () => {
  const source =
    "---\nmarkset: 0\ntitle: GitHub\norder: 3\n---\n<!-- Generated. -->\n\n# GitHub\n\nConnect it. See [teams](concepts/teams.md#keys) and [home](/).\n\n## Install the app\n\n### Permissions\n\n> [!NOTE]\n> Later.\n";
  const rendered = bare.renderDoc("github.md", source);

  it("takes the title and order from the front matter, and the address from the file", () => {
    expect(rendered).toMatchObject({ slug: ["github"], href: "/docs/github/", title: "GitHub", order: 3 });
  });

  it("lists the ## and ### headings for the outline", () => {
    expect(rendered.headings).toEqual([
      { id: "install-the-app", text: "Install the app", depth: 2 },
      { id: "permissions", text: "Permissions", depth: 3 },
    ]);
    expect(rendered.html).toContain('<h2 id="install-the-app">');
  });

  it("links other pages by their URL and leaves other links alone", () => {
    expect(rendered.html).toContain('href="/docs/concepts/teams/#keys"');
    expect(rendered.html).toContain('href="/"');
    expect(bare.rewriteDocLink("../github.md", "concepts/teams.md")).toBe("/docs/github/");
    expect(bare.rewriteDocLink("concepts/index.md", "index.md")).toBe("/docs/concepts/");
    expect(bare.rewriteDocLink("https://example.com/a.md", "index.md")).toBe("https://example.com/a.md");
  });

  it("describes a page by its own description, else by the product and its first paragraph", () => {
    expect(rendered.description).toBe("GitHub, in the Example docs. Connect it. See teams and home.");
    expect(bare.renderDoc("a.md", page("A", "description: Its own line.")).description).toBe("Its own line.");
  });

  it("gives an agent the page as Markdown: no front matter or comment, links as the pages' URLs", () => {
    expect(rendered.markdown).toBe(
      "# GitHub\n\nConnect it. See [teams](/docs/concepts/teams/#keys) and [home](/).\n\n## Install the app\n\n### Permissions\n\n> [!NOTE]\n> Later.\n",
    );
  });

  it("keeps a description to what a search result shows: whole sentences, else whole words", () => {
    const sentence = "One short sentence. ";
    expect(fitDescription(sentence.repeat(10))).toBe(sentence.repeat(7).trim());
    expect(fitDescription("word ".repeat(40))).toBe(`${"word ".repeat(31).trim()}…`);
    expect(fitDescription("Short.")).toBe("Short.");
  });

  it("draws a site's own diagrams, finishes the HTML, and fails on a diagram that cannot be drawn", () => {
    const drawn = (draw: () => string) =>
      createDocs({
        ...bare.config,
        diagrams: { flow: draw },
        finishHtml: (html) => `${html}<!-- finished -->`,
      });
    const flow = "# A\n\n:::figure[What it shows.]\n```flow\na\n```\n:::\n";
    expect(drawn(() => "<svg></svg>").renderDoc("a.md", flow).html).toMatch(/svg[\s\S]*<!-- finished -->$/);
    expect(() =>
      drawn(() => {
        throw new Error("no such step");
      }).renderDoc("a.md", flow),
    ).toThrow("a.md: the flow diagram could not be drawn: no such step");
  });
});

describe("a site's pages", () => {
  const hrefs = (pages: DocPage[]) => pages.map(({ href }) => href);

  it("are its files but the README, and the pages of the sections it makes itself", async () => {
    const docs = make();
    expect(hrefs(await docs.loadDocs()).sort()).toEqual([
      "/docs/",
      "/docs/concepts/",
      "/docs/concepts/teams/",
      "/docs/getting-started/",
      "/docs/github/",
      "/docs/help/",
      "/docs/help/kb-roles/",
    ]);
    expect((await docs.findDoc(["concepts", "teams"]))?.html).toContain('href="/docs/help/kb-roles/"');
    expect(await docs.docParams()).not.toContainEqual({ slug: [] });
  });

  it("are listed under their areas, nested under their folder's index, a section's under its groups", async () => {
    const docs = make();
    const areas = docs.navTree(await docs.loadDocs());
    expect(areas.map(({ title, children }) => [title, children.map((node) => node.title)])).toEqual([
      ["Get started", ["Getting started", "Concepts", "Help"]],
      ["Connect", ["GitHub"]],
    ]);
    expect(areas[0]?.children[1]?.children.map((node) => node.title)).toEqual(["Teams"]);
    expect(areas[0]?.children[2]?.children).toMatchObject([
      {
        title: "Start here",
        href: "/docs/help/#start-here",
        group: true,
        children: [{ href: "/docs/help/kb-roles/" }],
      },
    ]);
  });

  it("are refused where a top-level one names no area", () => {
    expect(() => bare.navTree([bare.renderDoc("github.md", page("GitHub", "order: 1"))])).toThrow("/docs/github/");
  });

  it("are written as Markdown twins with llms.txt, the home first, then in the tree's order", async () => {
    const out = path.join(root, "..", `${path.basename(root)}-out`);
    try {
      expect(await make().writeMarkdown(out, "One line.")).toBe(7);
      expect(await readFile(path.join(out, "docs/github/index.md"), "utf8")).toBe("# GitHub\n\nAbout GitHub.\n");
      const text = await readFile(path.join(out, "llms.txt"), "utf8");
      expect(text).toMatch(/^# Example\n\n> One line\.\n\n/);
      expect([...text.matchAll(/^- \[(.+?)\]/gm)].map((match) => match[1])).toEqual([
        "Docs",
        "Getting started",
        "Concepts",
        "Teams",
        "Help",
        "Roles",
        "GitHub",
      ]);
      expect(text).toContain("- [GitHub](https://example.com/docs/github/index.md): About GitHub.\n");
      expect(markdownHref({ href: "/docs/" })).toBe("/docs/index.md");
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });

  it("are the search index the box reads, a passage a section", async () => {
    const passages = (await (await make().searchIndexRoute()).json()) as { id: string }[];
    expect(passages.map(({ id }) => id)).toContain("/docs/help/#start-here");
  });
});
