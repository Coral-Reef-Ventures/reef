# @coralreefventures/docs

The docs section of a Coral Reef public site: a folder of [Markset](https://markset.org) files rendered at build into
pages, the page tree and outline around them, a search box ranked in the reader's browser, each page's Markdown twin
for an agent, and `llms.txt`. A static export with no server, no search service and nothing typed leaving the page.

It holds no copy, no color and no product name. A site binds it once, to a `DocsConfig`, and draws it inside its own
frame.

## Using it

```ts
// lib/docs.ts
import path from "node:path";
import { createDocs } from "@coralreefventures/docs";

export const docs = createDocs({
  name: "Example",
  url: "https://example.com",
  root: path.join(process.cwd(), "..", "..", "docs", "site"),
  areas: ["Get started", "Connect your tools", "Reference"],
});
```

```tsx
// app/docs/[...slug]/page.tsx
import { DocsLayout } from "@coralreefventures/docs/components";
import { notFound } from "next/navigation";
import { docs } from "@/lib/docs";
import { pageMetadata, SiteFrame } from "@/lib/site";

type Props = { params: Promise<{ slug: string[] }> };

const DocsPage = async ({ params }: Props) => {
  const page = await docs.findDoc((await params).slug);
  if (!page) notFound();
  return (
    <SiteFrame active="docs">
      <DocsLayout page={page} tree={docs.navTree(await docs.loadDocs())} name="Example" />
    </SiteFrame>
  );
};

export const dynamicParams = false;
export const generateStaticParams = docs.docParams;
export const generateMetadata = async ({ params }: Props) => {
  const page = await docs.findDoc((await params).slug);
  return page ? pageMetadata({ title: page.title, description: page.description, path: page.href }) : {};
};
export default DocsPage;
```

`app/docs/page.tsx` is the same for `docs.findDoc([])`. The search box reads `/docs/search.json`:

```ts
// app/docs/search.json/route.ts
import { docs } from "@/lib/docs";

export const dynamic = "force-static";
export const GET = docs.searchIndexRoute;
```

After `next build`, `await docs.writeMarkdown("out", description)` writes each page's twin beside it, as `index.md`,
and `llms.txt`.

## Writing a page

```md
---
markset: 0
title: GitHub
area: Connect your tools
order: 1
description: One line, for search results and llms.txt.
---

# GitHub

Link another page by its file: [teams](concepts/teams.md#keys).
```

A file's path is its address: `concepts/teams.md` is `/docs/concepts/teams/`, and a folder's `index.md` is the folder's
page. A top-level page names its `area`, and the build refuses one that names none; pages inside a folder are listed
under its index. A `README.md` is for the writers and is not a page.

## What a site may add

- `sections`: pages the site makes itself, at a folder of their own, with the groups the tree lists them under.
- `diagrams` and `finishHtml`: engines for its own fenced diagrams (Markset draws one inside a captioned figure), and a last change to a page's HTML. A diagram that
  cannot be drawn fails the build.
- `stickyHeader` on `DocsLayout`, where the site's header stays at the top as a page scrolls.

## Styles

The stylesheets read the tokens `@coralreefventures/site` documents (`--site-text`, `--site-muted`, `--site-border`,
`--site-paper`, `--site-attention-*`), `--site-bg` for the page's own ground, and Mantine's primary color. Two are
optional: `--site-band`, a search result's ground under the pointer, and `--docs-accent`, a callout's edge.

## The search on its own

`@coralreefventures/docs/search` is the ranking: BM25 over passages held in memory with a light stemmer, and no import
at all, so a browser, a function and a script run the same one.

## Installing

Ships TypeScript and CSS modules as source with no build step, so add it to Next's `transpilePackages`. `react`,
`react-dom` and `@mantine/core` are peers; Mantine is never imported, and the peer says which variables the stylesheets
expect. One component is a client component, the search box.
