import type { Passage } from "./search";
import type { DocPage } from "./types";

/**
 * The docs' search index: one passage per section of every page, written at build to /docs/search.json and ranked in
 * the reader's browser by the search box. A passage's id is the address it opens: the page, and the heading's anchor
 * for every section but the page's opening.
 */

/** The longest text a passage keeps: enough to rank and quote a section, without a very long page swelling the file. */
export const maxPassageText = 1500;

/** A section of Markdown as words: no front matter, comments, Markset fences, images, link targets or emphasis. */
export const plainText = (markdown: string): string =>
  markdown
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^:::.*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*(?:>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[`*_]/g, "")
    .replace(/[|#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

type Section = { heading?: string; anchor?: string; lines: string[] };

/**
 * A page split at its ## and ### headings, each with the anchor the page gave it (`page.headings`, in order, matched
 * by text). Lines inside a code fence never start a section.
 */
export const sectionsOf = (page: Pick<DocPage, "markdown" | "headings">): Section[] => {
  const sections: Section[] = [{ lines: [] }];
  const remaining = [...page.headings];
  // The anchor of the next heading the page lists with this text; the ones before it are passed.
  const anchorOf = (text: string) => {
    const at = remaining.findIndex((heading) => plainText(heading.text) === text);
    return at < 0 ? undefined : remaining.splice(0, at + 1).at(-1)?.id;
  };
  let fenced = false;
  for (const line of page.markdown.split("\n")) {
    fenced = /^\s*(```|~~~)/.test(line) ? !fenced : fenced;
    const match = fenced ? null : /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!match?.[2]) {
      sections.at(-1)?.lines.push(line);
    } else if (match[1] !== "#") {
      const heading = plainText(match[2]);
      const anchor = anchorOf(heading);
      sections.push({ heading, ...(anchor && { anchor }), lines: [] });
    }
  }
  return sections;
};

/** Every page's sections as passages, a section with no words left out. */
export const docPassages = (pages: readonly DocPage[]): Passage[] =>
  pages.flatMap((page) =>
    sectionsOf(page).flatMap(({ heading, anchor, lines }) => {
      const text = plainText(lines.join("\n")).slice(0, maxPassageText);
      if (!text && !heading) {
        return [];
      }
      return [
        {
          id: anchor ? `${page.href}#${anchor}` : page.href,
          document: page.href,
          title: page.title,
          ...(heading && { heading }),
          text,
        },
      ];
    }),
  );
