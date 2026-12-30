import type { DocArea, DocPage, DocTreeNode } from "../types";
import classes from "./DocsLayout.module.css";
import { DocsSearch } from "./DocsSearch";
import { Prose } from "./Prose";

/** Whether the page being drawn is under this node: its section, or the group it sits in. */
const holds = (node: DocTreeNode, current: string): boolean =>
  node.children.some((child) => child.href === current || holds(child, current));

/**
 * The tree, drawn at build for one page: exactly one link is `aria-current="page"`, and the section it sits in is
 * marked with `data-section`. A section is a link to its own page with an arrow beside it, and a group a title;
 * each is a native <details>, open only where the page being drawn is, so opening one needs no script.
 */
const Tree = ({ nodes, current, label }: { nodes: DocTreeNode[]; current: string; label?: string }) => (
  <ul className={classes.treeList} aria-label={label}>
    {nodes.map((node) => {
      const inside = holds(node, current);
      if (node.group) {
        return (
          <li key={node.href}>
            <details className={classes.treeGroup} open={inside}>
              <summary className={classes.treeGroupTitle} data-section={inside || undefined}>
                {node.title}
              </summary>
              <Tree nodes={node.children} current={current} />
            </details>
          </li>
        );
      }
      const isCurrent = node.href === current;
      return (
        <li key={node.href} className={classes.treeItem}>
          <a
            href={node.href}
            className={classes.treeLink}
            aria-current={isCurrent ? "page" : undefined}
            data-section={inside || undefined}
          >
            {node.title}
          </a>
          {node.children.length > 0 && (
            <details open={inside || isCurrent}>
              <summary className={classes.treeArrow} aria-label={`Pages in ${node.title}`} />
              <Tree nodes={node.children} current={current} />
            </details>
          )}
        </li>
      );
    })}
  </ul>
);

const TreeNav = ({ tree, current }: { tree: DocArea[]; current: string }) => (
  <nav aria-label="Docs" className={classes.treeNav}>
    <a href="/docs/" className={classes.treeHome} aria-current={current === "/docs/" ? "page" : undefined}>
      Docs
    </a>
    {tree.map((area) => (
      <div key={area.title} className={classes.treeArea}>
        <p className={classes.treeAreaTitle}>{area.title}</p>
        <Tree nodes={area.children} current={current} label={area.title} />
      </div>
    ))}
  </nav>
);

export type DocsLayoutProps = {
  page: DocPage;
  /** The tree the left column draws (`navTree`). */
  tree: DocArea[];
  /** The product's name, which the search leaves out of a question: it is on every page, so it narrows nothing. */
  name: string;
  /** The site's header stays at the top of the screen (`SiteConfig.stickyHeader`), so the columns stop under it. */
  stickyHeader?: boolean;
};

/**
 * A docs page inside the site's own frame: the page tree on the left, the rendered Markset in the middle, and the
 * page's outline on the right. Plain links, with the search box (DocsSearch) above the tree its one client component.
 * The box stays in view while the tree scrolls under it. Below 62em the tree folds into a <details> above the page,
 * under the search box, and below 75em the outline is left out.
 */
export const DocsLayout = ({ page, tree, name, stickyHeader }: DocsLayoutProps) => (
  <div className={classes.layout} data-sticky-header={stickyHeader || undefined}>
    <aside className={classes.tree}>
      <div className={classes.treeSearch}>
        <DocsSearch name={name} />
      </div>
      <TreeNav tree={tree} current={page.href} />
    </aside>
    <div className={classes.fold}>
      <DocsSearch name={name} />
      <details className={classes.treeFold}>
        <summary className={classes.treeSummary}>Docs pages</summary>
        <TreeNav tree={tree} current={page.href} />
      </details>
    </div>
    <div className={classes.content}>
      <Prose html={page.html} />
    </div>
    {page.headings.length > 0 && (
      <aside className={classes.outline}>
        <nav aria-label="On this page">
          <p className={classes.outlineTitle}>On this page</p>
          <ul className={classes.outlineList}>
            {page.headings.map((heading) => (
              <li key={heading.id} data-depth={heading.depth}>
                <a href={`#${heading.id}`}>{heading.text}</a>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
    )}
  </div>
);
