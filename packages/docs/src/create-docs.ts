import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { parseDocument } from "@markset-lang/parser";
import { addHeadingIds, renderHtml } from "@markset-lang/render-html";

import { docPassages } from "./passages";
import type { DocArea, DocHeading, DocPage, DocSection, DocsConfig, DocTreeNode, RenderDoc } from "./types";

// Markset keeps frontmatter as raw YAML and interprets only its own keys; the docs' keys are flat scalars.
const readFrontmatter = (yaml: string) =>
  Object.fromEntries(
    yaml
      .split("\n")
      .map((line) => /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line))
      .filter((match) => match !== null)
      .map(([, key, value]) => [key, (value ?? "").replace(/^["']|["']$/g, "").trim()]),
  ) as Record<string, string>;

// The markdown tree, as far as this module walks it.
type MdNode = {
  type: string;
  value?: string;
  url?: string;
  depth?: number;
  children?: MdNode[];
  attributes?: { id?: string };
};

const textOf = (node: MdNode): string => node.value ?? (node.children ?? []).map((child) => textOf(child)).join("");

/** Every node of a type, in document order. */
const nodesOf = (node: MdNode, type: string): MdNode[] => [
  ...(node.type === type ? [node] : []),
  ...(node.children ?? []).flatMap((child) => nodesOf(child, type)),
];

export const docHref = (slug: readonly string[]) => (slug.length === 0 ? "/docs/" : `/docs/${slug.join("/")}/`);

/** Where a page's Markdown twin is served: beside the page, as `index.md` in the page's directory. */
export const markdownHref = (page: Pick<DocPage, "href">) => `${page.href}index.md`;

/**
 * A search result shows about 155 characters of a description, so a longer one stops at the last whole sentence that
 * fits and says enough, or else at the last whole word, with an ellipsis.
 */
export const fitDescription = (text: string, max = 155): string => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const sentence = cut.lastIndexOf(". ");
  if (sentence >= 90) return cut.slice(0, sentence + 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:]$/, "")}…`;
};

const headingsOf = (tree: MdNode): DocHeading[] =>
  nodesOf(tree, "heading").flatMap(({ depth, attributes, ...node }) =>
    (depth === 2 || depth === 3) && attributes?.id
      ? [{ id: attributes.id, text: textOf({ ...node, type: "heading" }), depth }]
      : [],
  );

/**
 * A site's docs, bound to its config once (as `createSite` binds the shell): every Markset file under `root`, rendered
 * at build, and the pages of the sections the site makes itself. Server-only: it reads the files from disk.
 */
export const createDocs = (config: DocsConfig) => {
  const { name, url: siteUrl, root, areas } = config;
  const sections = new Map<string, DocSection>(Object.entries(config.sections ?? {}));
  /** What a description says of a page that gives none; llms.txt leaves it out, as its heading already says it. */
  const opening = (title: string) => `${title}, in the ${name} docs.`;

  const slugOf = (file: string) => {
    const parts = file.replace(/\.md$/, "").split(path.sep);
    const named = sections.get(parts[0] ?? "")?.lowerCase ? parts.map((part) => part.toLowerCase()) : parts;
    return named.at(-1) === "index" ? named.slice(0, -1) : named;
  };

  /**
   * A relative link to another page's file (concepts/teams.md, ../github.md#setup) becomes that page's URL, so the
   * files link correctly on GitHub as well as on the site.
   */
  const rewriteDocLink = (url: string, fromFile: string) => {
    const match = /^([^:?#]+\.md)(#.*)?$/.exec(url);
    if (!match?.[1] || url.startsWith("/")) {
      return url;
    }
    const target = path.normalize(path.join(path.dirname(fromFile), match[1]));
    return `${docHref(slugOf(target))}${match[2] ?? ""}`;
  };

  /**
   * The page's Markdown twin: the source less its front matter and any comment, each link to another page rewritten as
   * the HTML's is, so an agent reading the twin follows the same addresses a person does.
   */
  const docMarkdown = (file: string, source: string): string =>
    `${source
      .replace(/^---\n[\s\S]*?\n---\n/, "")
      .replace(/^<!--[\s\S]*?-->\n?/gm, "")
      .replace(/\]\(([^)\s]+)\)/g, (_, url: string) => `](${rewriteDocLink(url, file)})`)
      .trim()}\n`;

  const toHtml = (file: string, tree: MdNode) => {
    const html = renderHtml(tree as unknown as Parameters<typeof renderHtml>[0], {
      headingIds: false,
      ...(config.diagrams && {
        // A diagram that cannot be drawn fails the build rather than leaving its source on the page.
        diagrams: {
          engines: config.diagrams,
          onError: (error: Error, language: string) => {
            throw new Error(`${file}: the ${language} diagram could not be drawn: ${error.message}`);
          },
        },
      }),
    });
    return config.finishHtml ? config.finishHtml(html) : html;
  };

  /** One file, parsed and rendered. `file` is relative to the docs' root. */
  const renderDoc: RenderDoc = (file, source) => {
    const tree = addHeadingIds(parseDocument(source).ast) as unknown as MdNode;
    const meta = readFrontmatter(tree.children?.find((node) => node.type === "yaml")?.value ?? "");
    for (const link of nodesOf(tree, "link")) {
      link.url = rewriteDocLink(link.url ?? "", file);
    }
    const h1 = nodesOf(tree, "heading").find((node) => node.depth === 1);
    const firstParagraph = nodesOf(tree, "paragraph")[0];
    const slug = slugOf(file);
    const title = meta.title || (h1 && textOf(h1)) || slug.at(-1) || "Docs";
    return {
      slug,
      href: docHref(slug),
      title,
      description: fitDescription(
        meta.description || `${opening(title)} ${firstParagraph ? textOf(firstParagraph) : ""}`.trim(),
      ),
      ...(meta.area && { area: meta.area }),
      order: Number(meta.order ?? 100),
      html: toHtml(file, tree),
      headings: headingsOf(tree),
      markdown: docMarkdown(file, source),
    };
  };

  /** The files under `root`: every Markset file but a README, and not the folder of a section the site makes itself. */
  const listMarkdown = async (directory: string): Promise<string[]> => {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = await Promise.all(
      entries.map(async (entry) => {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          return directory === root && sections.has(entry.name) ? [] : listMarkdown(full);
        }
        return entry.name.endsWith(".md") && entry.name !== "README.md" ? [full] : [];
      }),
    );
    return files.flat();
  };

  let cache: Promise<DocPage[]> | undefined;

  /** Every page, read once per build: the files', then each section's. */
  const loadDocs = () => {
    cache ??= (async () => {
      const files = await listMarkdown(root);
      const written = await Promise.all(
        files.map(async (full) => renderDoc(path.relative(root, full), await readFile(full, "utf8"))),
      );
      const made = await Promise.all([...sections.values()].map((section) => section.pages(renderDoc)));
      return [...written, ...made.flat()];
    })();
    return cache;
  };

  const findDoc = async (slug: readonly string[]) =>
    (await loadDocs()).find((page) => page.slug.join("/") === slug.join("/"));

  /** The pages' tree: pages under their folder's index page, by area at the top level, then in `order`, then title. */
  const docTree = (pages: DocPage[]): DocTreeNode[] => {
    const areaOf = (page: DocPage) => areas.indexOf(page.area ?? "");
    const byOrder = (a: DocPage, b: DocPage) =>
      areaOf(a) - areaOf(b) || a.order - b.order || a.title.localeCompare(b.title);
    const childrenOf = (parent: string[]): DocTreeNode[] =>
      pages
        .filter(
          (page) =>
            page.slug.length === parent.length + 1 && page.slug.slice(0, parent.length).join("/") === parent.join("/"),
        )
        .sort(byOrder)
        .map((page) => ({ title: page.title, href: page.href, slug: page.slug, children: childrenOf(page.slug) }));
    return childrenOf([]);
  };

  /** A grouped section's groups as the left tree draws them, each linking its heading on the section's index. */
  const groupNodes = (folder: string, section: DocSection, pages: DocPage[]): DocTreeNode[] => {
    const home = pages.find((page) => page.slug.length === 1 && page.slug[0] === folder);
    const inside = pages.filter((page) => page.slug[0] === folder && page.slug.length === 2);
    return (section.groups?.(inside) ?? []).map((group) => {
      const heading = home?.headings.find((candidate) => candidate.text === group.title);
      return {
        title: group.title,
        href: `${docHref([folder])}${heading ? `#${heading.id}` : ""}`,
        slug: [folder],
        group: true,
        children: group.pages.map(({ title, href, slug }) => ({ title, href, slug, children: [] })),
      };
    });
  };

  /**
   * The left tree every docs page draws: the pages' tree under its areas, with a grouped section's pages under its
   * groups, so a page shows where it sits and what sits beside it. A top-level page that names no area is refused.
   */
  const navTree = (pages: DocPage[]): DocArea[] => {
    const nodes = docTree(pages).map((node) => {
      const folder = node.slug[0] ?? "";
      const section = sections.get(folder);
      return section?.groups ? { ...node, children: groupNodes(folder, section, pages) } : node;
    });
    const areaByHref = new Map(pages.map((page) => [page.href, page.area]));
    const placed = areas.map((title) => ({
      title,
      children: nodes.filter((node) => areaByHref.get(node.href) === title),
    }));
    const unplaced = nodes.filter((node) => !placed.some((area) => area.children.includes(node)));
    if (unplaced.length > 0) {
      throw new Error(
        `These docs pages name no area the docs have: ${unplaced.map((node) => node.href).join(", ")}. The areas are ${areas.join(", ")}.`,
      );
    }
    return placed;
  };

  /** The pages in the order the docs tree shows them: the home, then each branch depth first. */
  const pagesInTreeOrder = (pages: DocPage[]): DocPage[] => {
    const byHref = new Map(pages.map((page) => [page.href, page]));
    const walk = (nodes: DocTreeNode[]): DocPage[] =>
      nodes.flatMap((node) => {
        const page = byHref.get(node.href);
        return [...(page ? [page] : []), ...walk(node.children)];
      });
    const home = byHref.get("/docs/");
    return [...(home ? [home] : []), ...walk(docTree(pages))];
  };

  /**
   * The text of /llms.txt (llmstxt.org): the product, the site's own line, then each docs page as a link to its
   * Markdown twin with one line.
   */
  const llmsText = (pages: DocPage[], description: string): string =>
    [
      `# ${name}`,
      "",
      `> ${description}`,
      "",
      `Every docs page is also served as Markdown at its address plus \`index.md\`; the links below are those twins. The pages themselves are at ${siteUrl}/docs/.`,
      "",
      "## Docs",
      "",
      ...pagesInTreeOrder(pages).map(
        (page) =>
          `- [${page.title}](${siteUrl}${markdownHref(page)}): ${page.description.replace(`${opening(page.title)} `, "")}`,
      ),
      "",
    ].join("\n");

  /**
   * After `next build`: writes each page's Markdown twin beside it in the export (`out`), and `llms.txt`. Returns how
   * many twins it wrote.
   */
  const writeMarkdown = async (out: string, description: string): Promise<number> => {
    const pages = await loadDocs();
    for (const page of pages) {
      const file = path.join(out, ...markdownHref(page).split("/"));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, page.markdown);
    }
    await writeFile(path.join(out, "llms.txt"), llmsText(pages, description));
    return pages.length;
  };

  return {
    config,
    renderDoc,
    rewriteDocLink,
    loadDocs,
    findDoc,
    docTree,
    navTree,
    pagesInTreeOrder,
    llmsText,
    writeMarkdown,
    /** The body of `app/docs/search.json/route.ts`: the search index, written once at build. */
    searchIndexRoute: async () => Response.json(docPassages(await loadDocs())),
    /** `generateStaticParams` of `app/docs/[...slug]/page.tsx`: every page but the home. */
    docParams: async () =>
      (await loadDocs()).filter((page) => page.slug.length > 0).map((page) => ({ slug: page.slug })),
  };
};

export type Docs = ReturnType<typeof createDocs>;
