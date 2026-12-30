/**
 * Every package as a consumer imports it, bundled by the smoke test with esbuild the way Next (transpilePackages),
 * tsx, Vitest or Amplify's function bundler would: every package but site-tools ships TypeScript source, which Node will not
 * run from node_modules on its own. Each package is used once, and the results are exported for consumer.mjs to
 * check under plain Node.
 */
import { createContactHandler } from "@coralreefventures/contact";
import { createDocs } from "@coralreefventures/docs";
import { DocsLayout } from "@coralreefventures/docs/components";
import { indexPassages, searchPassages } from "@coralreefventures/docs/search";
import { createMemoryStore, createWriterHandler } from "@coralreefventures/organizations";
import { createPreTokenHandler, resolvePerson } from "@coralreefventures/sign-in";
import { AreaCards, AreaNav, createSite, page, Section, Status, SubNav } from "@coralreefventures/site";
import { clientPackages } from "@coralreefventures/site/testing";
import { canonicalNext, createStaticServer, pagesFromSitemap, serve } from "@coralreefventures/site-tools";
import { createBrandTheme, themeCss } from "@coralreefventures/theme";
import { renderToStaticMarkup } from "react-dom/server";

// theme
const theme = createBrandTheme(
  { name: "Consumer", color: { ground: "#102030" } },
  {
    colors: { ground: ["#eee", "#ddd", "#ccc", "#bbb", "#aaa", "#999", "#888", "#777", "ground", "#000"] },
    primaryColor: "ground",
    primaryShade: { light: 8, dark: 5 },
    fontVariable: "--consumer-font",
  },
);
export const css = themeCss(theme);

// contact
export const contact = createContactHandler({
  fields: { name: 10, email: 320, message: 100 },
  required: ["name", "email"],
  email: "email",
});

// sign-in
const links = new Map<string, string>();
const store = {
  linkedPerson: async (identity: string) => links.get(identity),
  personWithVerifiedEmail: async () => undefined,
  addPerson: async () => undefined,
  link: async (identity: string, personId: string) => {
    links.set(identity, links.get(identity) ?? personId);
    return links.get(identity) ?? personId;
  },
};
export const preToken = createPreTokenHandler({ store, newId: () => "01CONSUMER" });

// organizations
export const organizations = createWriterHandler({ store: createMemoryStore(), newId: () => "01ORGANIZATION" });
// site-tools
export { canonicalNext, createStaticServer, pagesFromSitemap, resolvePerson, serve };

// site
const site = createSite({
  name: "Consumer",
  url: "https://consumer.example",
  description: "A consumer of the shell.",
  nav: [{ key: "product", label: "Product", href: "/product/" }],
  lockup: <span>Consumer</span>,
  actions: [{ label: "Start", href: "/start/", kind: "primary" }],
  footer: { maker: <>Consumer · made by nobody</>, links: [], trademarks: ["Jira"] },
  cards: { "/": { headline: "Hello" } },
  socialCard: { background: "#000", text: "#fff", muted: "#eee", accent: "#f90", mark: <svg aria-hidden="true" /> },
  icons: { icon: [] },
  themeColor: "#000",
});

export const html = renderToStaticMarkup(
  <site.SiteFrame
    active="product"
    subnav={<SubNav items={[{ key: "a", label: "Area", href: "/product/a/" }]} current="a" label="Areas" />}
  >
    <Section>
      <h1 className={page.display}>Hello</h1>
      <Status tone="attention">Later</Status>
      <AreaNav areas={[{ key: "product", label: "Overview", href: "/product/" }]} current="product" />
      <AreaCards
        areas={[{ key: "a", label: "Area", href: "/product/a/", blurb: "An area", tag: "Planned" }]}
        current="b"
      />
    </Section>
  </site.SiteFrame>,
);
export const title = site.pageMetadata({ title: "Product", description: "d", path: "/product/" }).title;
export const baseCss = import.meta.resolve("@coralreefventures/site/base.css");
export const knowsMantine = clientPackages.some((pattern) => pattern.test("@mantine/core"));

// docs
const docs = createDocs({ name: "Consumer", url: "https://consumer.example", root: "docs", areas: ["Start"] });
const docPage = docs.renderDoc("index.md", "# Docs\n\n## Keys\n\nA key, in [setup](setup.md).\n");
export const docsHtml = renderToStaticMarkup(<DocsLayout page={docPage} tree={docs.navTree([])} name="Consumer" />);
export const found = searchPassages(
  indexPassages([{ id: "/docs/#keys", document: "/docs/", title: "Docs", heading: "Keys", text: "A key." }]),
  "keys",
  { limit: 1 },
);
