import type { DiagramEngine } from "@markset-lang/render-html";

export type DocHeading = { id: string; text: string; depth: 2 | 3 };

export type DocPage = {
  /** URL segments under /docs: [] for the docs home, ["concepts", "teams"] for concepts/teams.md. */
  slug: string[];
  href: string;
  title: string;
  description: string;
  /** The area a top-level page is listed under (`DocsConfig.areas`); a page inside a section has none. */
  area?: string;
  order: number;
  html: string;
  /** The ## and ### headings, for the outline. */
  headings: DocHeading[];
  /** The page as Markdown for an agent: the source without its front matter, its links as the pages' URLs. */
  markdown: string;
};

/**
 * A node of the docs' tree: a page, or, under a section with `groups` and in the left tree only, one of its groups
 * (`group`), whose `href` is its heading on the section's index and which draws as a fold rather than a link.
 */
export type DocTreeNode = { title: string; href: string; slug: string[]; children: DocTreeNode[]; group?: true };

/** An area of the left tree: a heading with its pages under it, not a page of its own. */
export type DocArea = { title: string; children: DocTreeNode[] };

/** Renders one file: `file` is relative to the docs' root, and decides the page's address. */
export type RenderDoc = (file: string, source: string) => DocPage;

/** A section whose pages a site makes itself, such as help articles published from somewhere else. */
export type DocSection = {
  /** Every page of the section, its index included. The section's own folder under `root` is then not read. */
  pages: (render: RenderDoc) => Promise<DocPage[]>;
  /** The section's files are named in capitals (KB-ROLES.md) and its pages addressed in lower case. */
  lowerCase?: boolean;
  /**
   * The groups the left tree lists the section's pages under, in order. Each group's title is a heading on the
   * section's index, which the group links.
   */
  groups?: (pages: DocPage[]) => { title: string; pages: DocPage[] }[];
};

export type DocsConfig = {
  /** The product: a page without a description of its own says it is "in the <name> docs". */
  name: string;
  /** The public origin, no trailing slash. */
  url: string;
  /** The folder of Markset files, absolute. A README.md in it is for its writers and is not a page. */
  root: string;
  /** The areas the top-level pages are listed under, in order. A top-level page names its own (`area`). */
  areas: readonly string[];
  /** Sections the site makes itself, by the folder they are at under /docs. */
  sections?: Record<string, DocSection>;
  /** Engines for the site's own fenced diagrams, by the fence's language, drawn inside a captioned figure. One that cannot be drawn
   * fails the build. */
  diagrams?: Record<string, DiagramEngine>;
  /** A last change to each page's HTML, such as putting a drawn diagram's SVG in the page. */
  finishHtml?: (html: string) => string;
};
