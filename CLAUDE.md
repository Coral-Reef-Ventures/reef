# reef

Shared packages for the Coral Reef family: Streamlane (`coral-reef-ventures/streamlane`) and Driftline
(`Coral-Reef-Ventures/driftline`). The two products stay in their own repositories; what both use lives here and is
published to npm under the `@coralreefventures` scope, public, MIT, copyright Coral Reef Ventures, LLC. The scope is
`@coralreefventures` because `@coral-reef` was taken and the company's domain is coralreefventures.com. It also holds
the conventions Markset and Intentset follow, in `docs/conventions.md`: the family's rules for commits, releases,
changelogs, decision records, READMEs, CLAUDE.md files and sites, written once. Invariant 4 governs packages, not
documents, so the conventions need no second consumer to live here.

The reason it exists: Driftline's `apps/site` was created by copying Streamlane's, and jscpd then measured 87
cross-repository clones, 2,191 lines, between the two sites (10 files byte-identical, about 40 near-identical). The
four packages of 0.1.0 are the ones that measurement pointed at. Once both sites consume them, 38 of those 87 clones
(983 lines) go; the rest are the products' own pages, pricing meters and forms, which are product copy, not shared
code.

## Design invariants

These are non-negotiable. If a proposed change conflicts with one, the change loses.

1. **Shared code is MIT.** The products carry a family source licence; nothing here does. A file that belongs under
   that licence belongs in a product repository.
2. **Nothing product-specific.** No brand asset (mark, wordmark, color), no copy, no price, no product name in anything
   that ships. A test holds that no `@streamlane/` or `@driftline/` reference appears in a package's manifest or
   source. Test fixtures may name a product, since they exist to prove a product's output is reproduced.
3. **Nothing imports a product.** A package here has no dependency on a product's package, and a product configures a
   package by passing data (a `SiteConfig`, a tokens file, a field table), never by being imported.
4. **A package exists only when both products use it, or will within a release.** One product's convenience is that
   product's code. The clone report is the evidence a package needs.
5. **Every dependency is MIT, Apache-2.0, BSD or ISC, and pinned exactly.** Lighthouse is run through `pnpm dlx`
   rather than depended on because it bundles axe-core (MPL-2.0). A test holds the pins.
6. **The public site shell ships no client component.** Nothing in `packages/site` is a "use client" module or imports
   one (`@mantine/*`, `next/link`, `next/image`, `next/script`, `next/dynamic`); its own test walks every file, and
   it exports the walk for the products' tests. Mantine is a peer for its CSS variables and is never imported.

## Layout

```
packages/
  site/        the shell both public sites share, as server components: SiteFrame, SiteHeader, SiteFooter, Section,
               Split, CtaBand, Screenshot, Status, the page type scale (Page.module.css, exported as `page`), the
               product areas (src/areas/: AreaCards, AreaNav and the AreaPage template, since 0.6.0), SubNav (a
               section's tabs in the header's second row, and SiteConfig.stickyHeader, since 0.7.0), the
               social-card builder, pageMetadata/rootMetadata/robots/sitemap, and createSite(config), which binds
               them to one SiteConfig. `/testing` is clientReach, the server-only walk. `/base.css` is the shared
               global rules and layout tokens; a site's globals.css keeps the colors. Ships .tsx and .module.css as
               source: consumers add it to Next's transpilePackages.
  docs/        a site's docs section (0.17.0): createDocs(config), which binds the Markset loader, the page tree, the
               search index, the Markdown twins and llms.txt to one DocsConfig; `/components`, DocsLayout, DocsSearch
               (the package's one client component) and Prose; `/search`, the ranking, which imports nothing. The
               main entry imports no component or stylesheet, so a script run by tsx can load it.
  site-tools/  reef-serve, reef-lighthouse, reef-door-bundle and reef-production-release, bins. The one package with a build (tsc on prepack),
               because Node refuses to strip types from a file under node_modules, and a bin is run by Node.
               src/door/ is the gate that locks a site behind coralreefventures.com's door (0.2.0): verify.ts (ES256
               JWS against a JWKS), next.ts (canonicalNext), config.ts (gate.config.json), server.ts (the gate's
               request order), page.ts (the coming-soon page a page load without a session gets, 0.4.0, and its video, 0.10.0) and
               package.ts (bundleDoor, which writes .amplify-hosting with /* to Compute, and before it a Static route for each of the page's media, 0.11.0). The gate imports Node's modules and its own files only, because the compute bundle carries
               no node_modules: bundleDoor copies those compiled files (gateFiles, held against the imports by a
               test) beside a server.mjs entry. e2e/ runs it in three browsers (below). src/release/ is the
               production release (0.13.0): plan.ts (what a prod deploy publishes, pure), gh.ts (gh api, every page
               without --slurp) and version.ts (a copy of Streamlane's version rule, which a product may replace).
  theme/       createBrandTheme(tokens, config) and themeCss(theme, { generatedBy, resolver }). A product's
               packages/theme is its tokens file plus a call. test/fixtures/ holds both products' tokens files and
               committed theme.css, copied 2026-10-04 and named by origin, and the test regenerates each byte for
               byte. Streamlane's cssVariablesResolver is there as a fixture too: it is product code, and the
               builder takes a resolver as an option rather than defining one.
  contact/     createContactHandler(config): the form Lambda, parametrized by its fields, the required ones, the
               honeypot and `deliver`. Both sites' stubs log the message; a product that wires it somewhere passes a
               deliver function. (The brief guessed recipient, subject and origin as the parameters; the two
               handlers differed only in their field tables, and CORS lives on the function URL in each product's
               backend.ts, so those are not here.)
  sign-in/     createPreTokenHandler(config), a user pool's version-2 pre-token-generation trigger that puts the person a
               sign-in is in every token as `person_id`, and resolvePerson, which finds or makes that person: a linked
               sign-in is its person, a vouched email links a first sign-in to the person who has it, anything else is
               a new ULID, or keeps its subject where its issuer is adopted (a product's people from before). The store
               is passed in; createDynamoStore is the tables'. `./stack` is SignInStack, the tables (retained,
               deletion-protected) and the trigger, publishing its names under an SSM prefix, and
               olderVersionProblem, which a deploy chain asks first. Streamlane ADR 0147 is why: one person across
               the family's products.
  organizations/ the family's organizations (0.14.0; `importOrganization` 0.15.0; `removeProduct` 0.16.0): each company's address (slug, claimed once for the family),
               the products it uses, its people by `person_id` with their role (`admin` or `member`), and each
               product's terms it accepted. createWriterHandler is the one writer, which products invoke with IAM and
               which answers a refusal as data by its code (an address taken, the last admin, a non-admin's
               acceptance); createDynamoStore keeps every rule as a condition in one transaction, and
               createMemoryStore refuses the same for a product's tests. `./stack` is OrganizationsStack: four tables
               (retained, deletion-protected), the writer, and an EventBridge bus that pipes carry each table's
               changes to, which changeFrom reads back; it publishes its names under an SSM prefix and records its
               version, as SignInStack does. Products name themselves by key; nothing here names one. Streamlane ADR
               0167 is why: one organization across the family's products.
tools/
  sites/       `sites`, the launcher for every site on the family's port map (2026-10-05): sites (a bash shim, so a
               symlink such as ~/.local/bin/sites finds it) runs sites.ts by type stripping; config.ts is the map, and
               README.md shows it as a table a test holds to config.ts. Each run writes dekit.yaml to
               ~/.local/state/coral-reef-sites/ (one runner per machine, so no worktree can strand one) and drives
               dekit's runner with -C there. Family tooling, not a package: nothing publishes it,
               and invariant 2 does not reach it, since it names the products' repositories by necessity.
docs/
  conventions.md    the conventions Markset, Intentset and reef follow (2026-10-05); under 300 lines, a test holds it
  family.md         the family loop (three parts, products, labels), the figure in words and the product sites' shared
                    words (2026-11-25); a test holds its parts and labels to conventions.md's
test/
  tooling.test.ts   the repository's shape: scope, version, pins, licence, release order and workflow, READMEs,
                    lockfile, no product scope in src
  sites.test.ts     the launcher's map: unique ports in order, the README's table, the dekit.yaml it writes, and, where
                    the sibling repositories are present (not in CI), that each command is one its repository defines
  consumer/         smoke.ts packs every package and installs them into an empty pnpm project; consumer-entry.tsx is
                    bundled there with esbuild (as a consumer's Next, tsx or Vitest would transpile the source) and
                    consumer.mjs checks every package and runs both bins
.github/workflows/  ci.yml (lint, typecheck, test, e2e, smoke on pull requests and main) and release.yml (on a v* tag)
README.md           the pitch, Status (the version in backticks, which a test reads), Develop, Documentation, Layout
CLAUDE.md, LICENSE, SECURITY.md (report privately to security@coralreefventures.com)
package.json        the version every package is released at, the release order, the repository and homepage
pnpm-workspace.yaml, pnpm-lock.yaml   workspace, linkWorkspacePackages, minimumReleaseAge, allowBuilds
.nvmrc              24
biome.jsonc         lint and format rules (below)
tsconfig.base.json  the products' compiler settings; tsconfig.json typechecks every src/, test/ and e2e/ against it
vitest.config.ts    one test runner for every package; playwright.config.ts is the door gate's browser suite
```

## Toolchain

- Node 24 (`.nvmrc`), pnpm workspaces with `packageManager` pinned in `package.json` and `linkWorkspacePackages: true`
  in `pnpm-workspace.yaml`. `pnpm install`, then `pnpm test` (Vitest, one config at the root for every package),
  `pnpm run typecheck` (one `tsconfig.json` over every `src/` and `test/`), `pnpm run lint` and `pnpm run format`
  (Biome). `minimumReleaseAge: 3` as the products have it; the smoke test lifts it for what it has just packed.
- `biome.jsonc`, deliberately not `biome.json`: a `//` comment in a `biome.json` silently drops the members that follow
  it in that object. A test parses the config and asserts the rules survived. Biome 2.5 uses `preset: "recommended"`;
  the products' 2.4 configs say `recommended: true`, which 2.5 deprecates.
- `tsconfig.base.json` is the products' compiler settings, word for word, with `jsx: react-jsx` added. This matters
  more than usual: three packages ship TypeScript source, and a consumer's `tsc` type-checks that source with the
  consumer's settings (`skipLibCheck` skips only `.d.ts`), so the source has to be clean under `exactOptionalPropertyTypes`
  and `noUncheckedIndexedAccess`. Imports in those packages are extensionless, because a consumer without
  `allowImportingTsExtensions` would refuse `./x.ts`; `site-tools` uses `.ts` specifiers, which its build rewrites.
- **No build step in development.** `site-tools` compiles to `dist/` on `prepack`, so `pnpm pack` and `pnpm publish`
  build it, and nothing else does. Its tests import `src/`.
- Every dependency is pinned exactly and listed under Approved dependencies, with what it is for.
- **`sites`** (`tools/sites/`, `pnpm sites` here, `~/.local/bin/sites` on Gary's machine) runs every site on the port
  map, 3000 Atlas to 3006 driftline.app (and Streamlane's https side on 3443, in its label and a row of `sites status`), under **dekit** (Homebrew's `mprocs` formula, renamed in 0.10), which is a
  machine tool and not a dependency. It uses dekit's own runner mode rather than `dekit mprocs`: stop signals go to
  each task's whole process group, a TCP ready check on each port shows in `sites status` (the TUI shows `UP` either
  way), every action has a command by task name, and the sites outlive the terminal (`q` detaches and says how many
  are still running, `Q` or `sites stop` stops them; one runner per machine). Tried both on 2026-10-05; the README has
  the reasons. A preflight skips a site, never kills anything: missing repository or install (it prints the `pnpm
  install`), old Node, a port held by another process (reported with pid, command and directory), or a Next app whose
  own `dev` script names another port. A restart makes the same checks before it stops a running site, and a site that
  dies within two seconds of starting is reported with its last output and counted as failed. `SITES_ROOT` overrides where the repositories are (default: reef's parent,
  worktrees included). The map changes in config.ts and the README table together; each repository's own default
  port follows it.
- `pnpm run e2e` (once: `pnpm exec playwright install chromium firefox webkit`) runs `packages/site-tools/e2e/` in
  Chromium, Firefox and WebKit. Global setup builds site-tools, runs the real `reef-door-bundle` twice into a
  temporary directory (fetching the JWKS over https from a stand-in door, trusted through `NODE_EXTRA_CA_CERTS`),
  starts each bundle's `server.mjs` there with no node_modules above it, and puts TLS in front of each, as Amplify's
  CDN does. The two gates are `localhost` and `127.0.0.1` and the door is `127.0.0.1` on another port: the two names
  are different sites to a browser, so the door's POST is cross-site, and cookies ignore ports, so two gates need two
  names. The certificate is made with `openssl` per run. Firefox reports an empty response to a navigation as a
  network error, so a test of an empty 400 or 403 asserts the status through `page.request` and only that a
  navigation went nowhere else. Global setup must not block its event loop while the bin runs (`execFile`, not
  `execFileSync`): the door answering the bin's JWKS fetch is in the same process. Alpha's bundle is made with the
  coming-soon page's flags (a name, a mark from its own export, both accents) and beta's with none, so the suite sees
  both a configured page and the defaults; a sign-in in the suite is the honest walk, through the page's button.
- Vitest's `css.modules.classNameStrategy: "non-scoped"` keeps a CSS module's class names as written, so a rendering
  test reads `class="section"` off the markup. React 19 puts a `<link rel="preload">` before an eager, high-priority
  `<img>`; a test that pins the Screenshot's markup expects it.
- The release publishes with `pnpm publish --provenance` over npm trusted publishing: no secret anywhere. The job asks
  for `id-token: write` and configures no credential, because an `.npmrc` with an empty `_authToken` makes the npm
  client try it, get refused, and never reach the OIDC path. It walks the packages in the `release` script's order,
  skipping each version the registry already has (checked over plain HTTPS, so a credential problem cannot read as
  "not published"), and a test holds that the order is dependency order and complete. Since 0.14.0 `organizations`
  depends on `sign-in` (`^<version>`, for the family's id maker), so it comes after it in that list; the smoke test's
  packed mode points each family package at its own tarball, since the registry has no version not yet released.

## Publishing, and the trap

The family's release procedure and the trap are in `docs/conventions.md`; this section is reef's own values.

**A package npm has never seen cannot be published by CI.** Trusted publishing is configured per package on
npmjs.com, a package that does not exist cannot have a publisher configured, and the first publish of a new package
therefore has to be done by hand, in a terminal, with the passkey: `pnpm --filter @coralreefventures/<name> publish`
(`--no-git-checks` if the tree is not clean; `--provenance` is CI-only and fails locally). Then configure the trusted
publisher for that package on npmjs.com: repository `Coral-Reef-Ventures/reef`, workflow `release.yml`, no
environment. Only after both steps does a `v*` tag release it with the rest. Markset met this three times, on every
new package, because the release step stops at the first `ENEEDAUTH` and the packages after it wait for a re-run.
Stopping at the first failure is the right design as long as the list is in dependency order: everything published
points only at versions that exist.

For 0.1.0 none of the four exists on npm, so the whole first release is by hand, in this order:

1. Create the npm organization `coralreefventures` (npmjs.com, Add Organization, free), and `npm login --auth-type=web`.
2. `pnpm install && pnpm test && pnpm run smoke:packed` on the tagged commit.
3. `pnpm --filter @coralreefventures/theme publish`, then `contact`, `site-tools`, `site` (the `release` script's order).
4. On npmjs.com, for each of the four: Settings, Publishing access, add a trusted publisher (GitHub Actions,
   `Coral-Reef-Ventures/reef`, `release.yml`), and require 2FA with no bypass tokens.
5. `pnpm run smoke:registry 0.1.0`, which installs the release from the registry and uses it.
6. From then on: bump the version in every manifest (a test holds that they agree), tag `v<version>`, push the tag.

Registry reads lag publication by minutes: the workflow log printing `+ name@version` is the signal, and
`dist-tags` saying the old version right after is nothing.

## Consuming a package from a product

- `site`: `transpilePackages: [..., "@coralreefventures/site"]` in `next.config.ts`; one `lib/site.tsx` that calls
  `createSite(config)` and exports what the pages import; `import "@coralreefventures/site/base.css"` in the root
  layout before `globals.css`, which keeps the color tokens (`--site-text`, `--site-muted`, `--site-border`,
  `--site-paper`, `--site-link-underline`, `--site-shadow`, `--site-attention-{tint,edge,text}`). `app/og/[...card]/
  route.tsx` keeps `dynamic` and `dynamicParams` as literals (Next reads them statically) and takes
  `generateStaticParams` and `GET` from `site.socialCardRoute()`.
- `site-tools`: `"serve": "reef-serve"`, `"lighthouse": "reef-lighthouse"`; Playwright's `webServer.command` becomes
  `pnpm exec reef-serve --port N`.
- `theme`: `transpilePackages` where the product theme already is; `theme.ts` becomes tokens plus `createBrandTheme`,
  `generate-css.ts` becomes `writeFile(file, themeCss(theme, { generatedBy, resolver }))` with Node's own
  `writeFile`. The committed `theme.css` does not change.
- `contact`: `handler.ts` becomes `export const handler = createContactHandler({ fields, required, email })`.
- A product whose `pnpm-workspace.yaml` sets `minimumReleaseAge` (both do, 3 days) cannot install a release made
  today without `minimumReleaseAgeExclude: ["@coralreefventures/*"]`; the packages are the family's own, so the
  exclusion is right, not a workaround.

## Working rules

Family conventions: reef's `docs/conventions.md`. Departures, each with its reason:

- **No CHANGELOG or decision records yet**, so release history is the Status list below until the first of either, and
  the version test checks the manifests and the README's Status line but not a CHANGELOG heading.
- **No site**, so the site rules do not apply.
- **No spec**, so CLAUDE.md has no source-of-truth line and no Conventions section: the packages' contracts are their
  tests. It has two sections of its own instead, Publishing and Consuming a package, because its consumers are the
  products.
- **No source export condition.** Three packages ship TypeScript source as their entry point and site-tools' tests
  import `src/`, so nothing resolves `dist/` in development and there is nothing for a condition to choose between.
- **No conformance suite**: `docs` renders with `@markset-lang/parser` and `render-html` as any consumer does, and
  Markset holds their conformance itself.
- **Not yet ported:** the manifests are not checked against the form npm would rewrite them into. site-tools' bins lead
  with `./`, which `npm pkg fix` drops, and its tooling test pins that form; changing it is a package change with a
  release, for its own pull request.

Every other tooling test in the conventions is in `test/tooling.test.ts`.

- Commit messages are one plain sentence saying what changed and why.
- A change to a package and the test that pins it land in the same commit. When a shared component changes in a way a
  site would see, both sites are the ones to check; `packages/site/README.md` lists what was settled where they had
  drifted.
- Don't add dependencies without asking, and never one outside the licence allowlist.

### Approved dependencies

All pinned exactly, all MIT, Apache-2.0, BSD or ISC. The first group came with the reef plan, 2026-10-04.

- `@biomejs/biome` 2.5.15 (dev, root), 2026-10-04: lint and format.
- `typescript` 5.9.3 (dev, root), 2026-10-04: typecheck, and site-tools' build on prepack.
- `vitest` 4.1.11 (dev, root), 2026-10-04: every package's tests and the repository's own.
- `@types/node` 24.19.0 (dev, root), 2026-10-04: Node's types for the tools and tests.
- `esbuild` 0.28.2 (dev, root), 2026-10-04: the smoke test's consumer bundle only; nothing else imports it.
- `react`, `react-dom`, `@types/react`, `@types/react-dom` 19.3.0, `next` 16.3.6, `@mantine/core` and
  `@mantine/hooks` 9.6.3 (dev and peer, in the packages), 2026-10-04: the versions both sites use. Mantine is a peer
  for its CSS variables and is never imported by `site`.
- `@types/aws-lambda` 8.10.163 (dependency, `contact`), 2026-10-04: its handler's signature is typed with it.
- `@playwright/test` 1.63.0 (optional peer, `site-tools`, for Chromium's path at run time; dev, root, since 0.2.0),
  2026-10-04: the door gate's browser suite in three browsers (the door plan names it).
- `@aws-sdk/client-dynamodb` 3.1141.0 (dependency, `sign-in`), 2026-12-16: the store that keeps people and their
  sign-ins. Apache-2.0.
- `aws-cdk-lib` 2.266.0 and `constructs` 10.8.1 (optional peer and dev, `sign-in`), 2026-12-16: the family sign-in's
  stack, from `@coralreefventures/sign-in/stack`; each product brings its own at these versions. Apache-2.0. Approved
  by Gary for Streamlane SL-1331.
- `@aws-sdk/client-ssm` and `@aws-sdk/client-lambda` 3.1141.0 (dependency, `sign-in`), 2026-12-16: the family pool's
  triggers read each product's client rules from SSM and tell a product of a sign-in with an Event invoke. Apache-2.0.
  Approved by Gary for Streamlane SL-1361.
- `@aws-sdk/client-dynamodb` 3.1141.0 and `aws-cdk-lib` 2.266.0 and `constructs` 10.8.1 (dependency, and optional peer
  and dev, `organizations`), 2026-12-29: the same pins as `sign-in`'s, for the family organizations' store and stack
  (Streamlane SL-1959). No new package: the events need no SDK, since pipes carry the tables' streams to the bus.
- `@markset-lang/parser` and `@markset-lang/render-html` 0.3.4 (dependency, `docs`), 2026-12-29: the family's own
  Markset, at the version Streamlane's site already renders its docs with. MIT.

## Status

- [x] 0.17.0, 2026-12-29: `docs`, a site's docs section, lifted from Streamlane's `apps/site` for Driftline's to share
      (DL-124): Markset files rendered at build, the page tree and outline, the search box and its ranking (a copy of
      the BM25 in Streamlane's `packages/core`, now MIT; Gary approved the move on 2026-12-29), Markdown twins and
      `llms.txt`. What was Streamlane's own comes in as data (`DocsConfig`): its help section, its diagrams, its name.
      Published 2026-12-30: `docs` by hand with the passkey, the other six from CI on `v0.17.0`. For minutes after a
      first publish the registry's install metadata still answers 404 while its full record is live; wait for it before
      installing. Used by both products' sites (Streamlane SL-1991, Driftline DL-124). Additive; lockstep.
- [x] 0.1.0 built, 2026-10-04: the four packages, their tests (the theme fixture test proves both products' theme.css
      byte for byte; the site package renders every component through react-dom/server and walks its own source
      for client components), the smoke test, CI and release workflows. **Not published**: the npm organization does
      not exist yet, and the first publish is by hand (above).
- [x] First publish by hand, 2026-10-04: all four at 0.1.0, trusted publishers configured, `smoke:registry 0.1.0` passed.
      Both sites consume them (Streamlane #319, Driftline #2): 21 files and about 1,400 lines gone from each, theme.css
      unchanged by a byte, pages pixel-identical but for one Status pill and one folded-menu entry.
- [x] 0.1.1, 2026-10-04: the contact handler infers its fields from `fields` alone (Driftline met the inference bug),
      `reef-lighthouse` serves on a free port unless `--port` pins one (Streamlane met EADDRINUSE on 3160), and the
      release-age note for consumers. The first release through `release.yml` and trusted publishing.
- [x] 0.2.0, the door gate in `site-tools` (`reef-door-bundle`, `src/door/`), 2026-10-04: unit tests for every
      step of the gate's request order, the bundle's shape and the canonical-next cases; the browser suite in three
      browsers; the smoke test runs the packed bin and starts the bundle it writes away from any node_modules. Released
      from CI on the `v0.2.0` tag after merge: `site-tools` already has its trusted publisher, so no hand publish.
- [x] 0.3.0, 2026-10-05: `SiteConfig.headerTools`, an optional slot in the header for something that is not a link
      (coralreefventures.com's color-scheme control), after the actions and before the menu button at every width.
      Additive, so a minor bump in 0.x, and lockstep: every package moves to 0.3.0. Released from CI on `v0.3.0`.
- [x] 0.4.0, 2026-10-05: the coming-soon page (`src/door/page.ts`). A page load without a session no longer goes
      straight to the door: it gets a small page on the product's own domain, the product's mark and name, "<Name> is
      coming soon." and "Open for now to invited guests.", a "Have an invitation? Sign in" button and a "Get involved"
      link to the door's `/get-involved/?site=<id>` (Gary's choice, 2026-10-05). The button goes to
      `GET /_door/signin?next=<canonical next>`, which does what step 7 did: Canonical next on the query's `next`, a
      fresh state cookie and the 302 to the door. The page is the gate's own HTML (one inline stylesheet allowed by
      hash, the mark as a data URI, no script, no request) and is the same bytes for every path but its next. It is a
      **401**, with a `WWW-Authenticate` challenge as RFC 9110 requires: no request without a session ever gets a 2xx,
      so the leak check and any probe tell locked from open by status alone; a 200 would read as the site to a crawler
      or a monitor, and a 503 would read as an outage. Its name, marks and colors are `reef-door-bundle` flags
      (`--name`, `--mark`, `--mark-dark`, `--accent`, `--accent-dark`) stored as `gate.config.json`'s `page`, checked at
      bundle time (an accent under 3:1 on the page is refused), with defaults that still render a correct page.
      Lockstep: every package moves to 0.4.0. **The security review** found the session's end now met the
      coming-soon page rather than the silent bounce the door plan promises (the browser drops the cookie at its
      Max-Age, so the gate cannot tell a lapsed invitee from a stranger): a ticket now also sets
      `__Host-crv_door_seen=1` (30 days, no identity), sign-out clears it, and a top-level page load carrying it goes
      straight to the door instead of the page. It also found `/_door/signin` set the `SameSite=None` state cookie for
      any GET, so another site's `<img>` could overwrite a visitor's state mid-sign-in; it now answers only a top-level
      navigation (`isTopLevelNavigation`: a document request whose `Sec-Fetch-Dest`, when sent, is `document`). Released
      from CI on the `v0.4.0` tag after merge.
- [x] 0.4.1, 2026-10-12: `reef-lighthouse` measures a page under the threshold again, up to `--retries` more times (2
      by default), and the median of its runs decides. A performance score swings a few points between runs of the
      same page on a shared runner: Streamlane's gate failed a different page by one or two points on about a third
      of its runs that day (streamlane #830), with nothing in the page changed, and each cost a re-run of the whole
      job. One low run no longer fails a gate three runs would pass; a page every run finds low still fails, with its
      last report kept. `median` and `judge` are exported and unit-tested. Lockstep: every package moves to 0.4.1.
- [x] 0.4.2, 2026-10-13: `reef-lighthouse` takes a category's own floor (`--performance 85`, and the other three
      likewise) in place of the threshold for that category alone. Streamlane's product pages measure 89 to 95 on the
      CI runner with the largest paint at 3.5 s from the shell's scripts and stylesheets (streamlane #844), locally 98:
      the gate keeps performance at 85 there and the rest at 90 until the shell is lighter. Lockstep: 0.4.2.
- [x] 0.4.3, 2026-10-17: the gate clears a cookie with an empty value and `Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
      the attributes it was set with and no `Max-Age`. `Max-Age=0` left Firefox holding the cleared cookie, empty, as one
      expiring now (streamlane #1081): Firefox counts Max-Age from the cookie's creation time, which it makes unique by
      stepping a microsecond past the last one it handed out, so a clear that crossed into the next millisecond was kept
      instead of removed; and Max-Age overrides Expires, so adding an Expires beside it changes nothing. The browser
      suite's jar test serves sign-out's own Set-Cookie values after 1,500 refused cookies, which runs Firefox's clock
      ahead every time: it failed in Firefox with the old clear and passes in all three. Its certificate now names its
      curve (`ec_param_enc:named_curve`): macOS's LibreSSL wrote the curve's parameters out, which every browser
      refuses, so the suite could not run there. Lockstep: 0.4.3.
- [x] 0.5.0, 2026-10-18: `reef-lighthouse --shard <index>/<count>` measures one share of the pages, every `count`-th
      from the `index`-th, 1-based as Playwright's `--shard`, so a site splits its gate across a CI matrix. Streamlane's
      Help section put 94 more pages in its sitemap (streamlane #1068, #1090): 138 pages at about 14 seconds each, one
      at a time, ran past the Site job's 30 minutes and then took 24 of its 60 (streamlane #1083). Measuring pages side
      by side on one runner would skew the performance scores the gate holds at 85; separate runners do not. Additive,
      so a minor bump; `shardOf` and `parseShard` are exported and unit-tested. Lockstep: 0.5.0.
- [x] 0.6.0, 2026-10-18: the product areas in `site` (`src/areas/`): `AreaCards`, the overview's cards, `AreaNav`, the
      row of pills on each area page, and `AreaPage`, the area page template, lifted from both sites' `components/product`
      (Driftline #42), where their stylesheets were byte-identical and their markup differed only in the closing band,
      the screen, the status and Streamlane's Planned tag. Each is
      generic: the areas come in as data (`AreaLink`, `AreaCard` with an optional `tag`, Streamlane's "Planned"), and
      `AreaPage` takes the copy (`AreaCopy`), the row and the closing band as elements, and a site's own `status` and
      `screen` renderers, defaulting to the attention-toned `Status` and the labelled `Screenshot`. The sites' copies
      used Mantine's `Title` and `Text`; here they are plain elements with the page type scale and margins set in full,
      as invariant 6 asks. Tests render each through react-dom/server, and the smoke test bundles two. Additive, so a
      minor bump; lockstep: 0.6.0. Until it is published, both sites keep their copies; each switches in a pull request
      of its own.
- [x] 0.7.0, 2026-10-19: the sticky header and a section's tabs in `site`. `SiteConfig.stickyHeader` keeps the header
      at the top as a page scrolls (56 px on a phone, let go under 30em tall, anchors and focus landing below it through
      `scroll-padding-top`, the folded menu scrolling inside the screen, the skip link above it). `SubNav` is a
      section's pages as one row of tabs that never wraps and scrolls sideways where it is wider than the screen, fading
      at the edge with more (a scroll timeline, so a row that fits never fades) and scrolled to the current tab by one
      inline line of script as it is parsed; `SiteFrame`'s `subnav` puts it inside the header, so it sticks with it.
      `AreaPage`'s `nav` is optional, for a site whose areas are in that row. Asked for by Streamlane's site, whose
      area pills wrapped to six rows (242 px) on a phone. Additive, and a site without either renders as before;
      lockstep: 0.7.0.
- [x] 0.8.0, 2026-11-19: `theme` no longer exports `writeThemeCss`. It imported `node:fs/promises` into the
      package's only entry, which a client page imports for the theme, so `next dev` failed those pages unless the
      product listed the package in `optimizePackageImports` (streamlane #346, SL-262). A product's `generate-css.ts`
      calls Node's `writeFile` itself, and a test holds that nothing in the theme's `src/` imports from Node.
      **Breaking** for the two generate scripts that called it, so a minor bump in 0.x; lockstep: 0.8.0.
- [x] 0.8.1, 2026-12-16: `sign-in`'s `resolvePerson` adopts an adopted issuer's subject before it compares any
      email, so two of that issuer's subjects that share a vouched email stay two people, each keeping the id their
      records name (Streamlane SL-1333, found writing its backfill). Before, the second was linked to the first.
      Lockstep: 0.8.1.
- [x] 0.9.0, 2026-12-16: `sign-in`'s stack can hold the family's own user pool (`pool`, settings from one published
      value, `parsePoolSettings`): on Essentials, retained and deletion-protected, signing in by email and signed up
      only by admins or an identity provider, at a custom domain or a Cognito address, with Google from a Secrets
      Manager secret. It runs the person trigger and two of its own: sign-up, which lets a first sign-in in only through
      a client whose product published its rules (`clientRulesParameter`, `ClientRules`) and only with an email they
      allow, and post-authentication, which tells a product of each sign-in through its client, naming the person.
      Each product makes its own app clients against the published pool id, so neither product's deploy changes the
      other's (Streamlane ADR 0147, amended; SL-1361). The sign-ins table gains the index `byPerson`, which
      `createSignInReader` reads, so a product finds a person's sign-ins by their id. Additive; lockstep: 0.9.0.
- [x] 0.10.0, 2026-12-20: the coming-soon page can show a video. `reef-door-bundle --video <.mp4> [--poster <.png|.jpg|
      .webp>] [--captions <.vtt>]` checks each as `--mark` is checked (inside the export, a link out of it refused, by
      its signature; the video at most 20 MB, the poster and captions only with a video) and stores its path in
      `gate.config.json`'s `page`. The gate serves exactly those files to anyone on an allowed host at
      `/_door/video.mp4`, `/_door/poster.<ext>` and `/_door/captions.vtt`, by range (206, 416 past the end), with its
      security headers, noindex and `public, max-age=3600`: the only public bytes besides the page, because a visitor
      without a session is who the page is for, and a YouTube or Vimeo embed would bring third-party script onto it.
      The page gains `<video controls preload="none" playsinline>` between its message and its button, and its CSP
      `media-src 'self'` and, for a poster, `img-src 'self'`; without `--video` the page and its headers are byte for
      byte as before. The browser suite plays a two-second H.264 fixture with its poster and captions in Chromium,
      Firefox and WebKit, on macOS and in Playwright's Linux image. Asked for by streamlane.app's coming-soon page
      (streamlane #2038). Additive; lockstep: 0.10.0. Released from CI on the `v0.10.0` tag after merge: `site-tools`
      already has its trusted publisher, so no hand publish.
- [x] 0.10.1, 2026-12-21: the gate answers a media range with at most 768 KiB (`mediaChunkBytes`), and its 206 says
      so in `Content-Range`. On streamlane.app every request for the 5 MB video got a 413 from Amplify's CDN: Amplify
      Hosting's compute refuses a response over about 1 MiB (1,048,528 bytes of body passed, 1,048,576 did not), and
      Chromium asks for `bytes=0-`, which the gate answered with the whole file. A browser takes the shorter part and
      asks for the rest as it plays. The ETag now comes from the file's bytes rather than its date, so a redeploy of
      the same video keeps it and a resumed `If-Range` still gets a range. A request with no range (WebKitGTK's
      GStreamer sends none) still gets the whole file, which Amplify refuses past its limit. The browser suite's fixture
      is a padded 1 MB video whose media data sits past the first chunk, played to its end in all three browsers;
      lockstep: 0.10.1.
- [x] 0.11.0, 2026-12-21: behind Amplify the page's video, poster and captions are served from `static/`.
      `reef-door-bundle` copies each to `.amplify-hosting/static/_door/…` and writes a Static route for exactly its
      address (`cacheControl` `public, max-age=3600`) ahead of `/*` to Compute. 0.10.1's chunks did not survive
      Amplify: its CDN applies a request's Range to a compute response as though that response began at byte 0, so on
      dev.streamlane.app `bytes=0-` came back as the first 768 KiB labelled as the whole file and `bytes=786432-`
      came back empty, and compute cannot send more than about 1 MiB. Amplify's static storage answers ranges itself
      (a 206 from S3 on coralreefventures.com). `checkDeployment` now takes `/*` to Compute last and before it only a
      Static route per media address, with `static/` holding exactly those files, byte for byte the export's; anything
      else there is still refused. Those answers carry Amplify's headers, not the gate's, so a site sets `/_door/*`'s
      noindex and nosniff in its custom headers. Lockstep: 0.11.0.
- [x] 0.12.0, 2026-12-21: the coming-soon page has a tab icon. It had none, and the gate answers `/favicon.ico`
      and the site's own icons with the empty 401, so a locked site's tab showed the browser's blank page (SL-1776,
      DL-59). The page now carries `<link rel="icon">` as a `data:` URI: `--icon` (an .svg or .png in the export,
      checked as `--mark`) or, without it, the mark. A transparent dark mark does not read on a dark tab bar, so a
      site whose mark is one names its favicon. Lockstep: 0.12.0.
- [x] 0.13.0, 2026-12-26: `reef-production-release`, a site-tools bin, publishes the GitHub release for a product's
      prod deploy. It is lifted from Streamlane's `scripts/release/production-release{,-plan}.ts` and `gh-pages.ts`,
      with SL-325's draft publishing and SL-1422's paging without `--slurp`, so Streamlane and Driftline publish
      with one copy. Driftline asked for it (DL-29) and Gary chose site-tools over a new package on 2026-12-26: CI
      releases it with the rest, with no hand publish. Streamlane's version rule is copied as `versionRule`, which a
      product may replace (`rule`), because nothing here imports a product. The repository is required, not
      defaulted, and the release's notes name the run's own workflow. Additive; lockstep: 0.13.0. Streamlane
      switching to it is Streamlane's own item.
- [ ] 0.16.0, 2026-12-30: `organizations`' `removeProduct`, which takes a product off an organization and removes one
      left using none, releasing its address, then its people and terms. Streamlane needs it to undo a family
      organization when its own create fails after the family's claimed the address (SL-1961), and to remove one
      (SL-1962). The removal is refused while any product is on, so one product never takes an organization another
      still uses. Proved on the writer in crv-sandbox: removed, its address taken again. Additive; lockstep: 0.16.0.
- [x] 0.15.1, 2026-12-30: `organizations`' pipes are created only after their role's policy, since a pipe checks
      at creation that its role can read its stream: deploying Streamlane's (SL-1960) failed that check and rolled the
      stack back, leaving its four tables, retained and empty. 0.14.0's proof deploy had passed by timing. A test holds
      each pipe to depend on the policy, and a fresh create in crv-sandbox passed. A fix; lockstep: 0.15.1.
- [x] 0.15.0, 2026-12-29: `organizations`' `importOrganization`, which brings in an organization a product already
      has as it stands, each date and past acceptance kept, for Streamlane's backfill (SL-1960; ADR 0167, decisions 2
      and 5). `acceptTerms` could not: it stamps the time of the call and refuses anyone not an admin now, which would
      rewrite when, and drop by whom, an organization accepted Streamlane's terms. Idempotent, so the backfill runs on
      every deploy until retired. Additive; lockstep: 0.15.0. CI published it all, `organizations` through its trusted
      publisher, whose first publish this was.
- [x] 0.14.0, 2026-12-29: `organizations`, the family's organizations (Streamlane ADR 0167, SL-1959), the first
      package that depends on a sibling (`sign-in`). Tested against the memory store and DynamoDB's conditions,
      smoke-tested packed, and deployed in crv-sandbox as `family-organizations-sl1959` (prefix
      `/family/organizations/sandbox/sl1959`), where the writer refused a taken address, a member's acceptance and the
      last admin's demotion, and each change reached the bus within about 12 seconds. **Not published**: npm has never
      seen the package, so its first publish is by hand with the passkey and then its trusted publisher (Publishing,
      above); the rest release from CI on `v0.14.0` after that. Additive; lockstep: 0.14.0. Released the same day:
      Gary's hand publish was staged by npm (a `0.0.0-stage` placeholder holding `latest` until 0.14.0 was approved),
      and CI published the other five.
- [x] `sites`, the launcher, 2026-10-05: one dekit TUI for the seven sites on Gary's port map of that
      day (3000 Atlas, 3001 Streamlane, 3002 the CRV app, 3003 markset.org, 3004 intentset.org, 3005
      streamlane.app, 3006 driftline.app), with a preflight, `status`, `restart <name>` and `stop`. Family tooling in
      `tools/sites/`, not a package and not released.
- [ ] Streamlane and Driftline consume the four packages; their copies go.
- [ ] Candidates the report also pointed at and this version leaves in the products: the Playwright specs
      (`pages.spec.ts`, `mobile.spec.ts`), `playwright.config.ts`, `PricingMeter` and the two forms. The meter and the
      forms are product UI with product copy; the specs would need the site's page list as data.
