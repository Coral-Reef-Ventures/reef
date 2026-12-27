# @coralreefventures/site-tools

Command-line tools for a Coral Reef product. Three are for its public site, which is a Next.js static export served by
Amplify Hosting. Both sites carried the first two as `scripts/serve.ts` and `scripts/lighthouse.ts`; they are bins now,
and the products' scripts go. The third locks a site behind the door. The fourth, `reef-production-release`, publishes
the GitHub release for a product's prod deploy (0.13.0).

```sh
reef-serve [--root out] [--port 3140]
reef-lighthouse [--root out] [--reports lighthouse] [--port 3160] [--threshold 90] [--retries 2] [--shard 1/3] [--chrome <path>] [path ...]
reef-door-bundle --site <id> [--out out] --door-url <url> --hosts <h1,h2> --jwks-url <url> [--signout-chain id=host,...]
                 [--name <display name>] [--mark <file>] [--mark-dark <file>] [--accent #rrggbb] [--accent-dark #rrggbb]
                 [--video <file.mp4> [--poster <file>] [--captions <file.vtt>]]
reef-production-release <commit> [--release <version>] [--repository <owner/name>] [--dry-run]
```

`reef-serve` serves the export the way Amplify does, for Playwright and Lighthouse: a directory answers with its
`index.html`, a directory path without its slash redirects to it, anything else is the 404 page with status 404,
and text is compressed as the CDN compresses it. `PORT` is read when `--port` is not given, so a Playwright
`webServer` command can pass either:

```ts
webServer: { command: `pnpm exec reef-serve --port ${port}`, port },
```

`reef-lighthouse` is the merge gate: Lighthouse on every page in the export's sitemap (or the paths given), with its
default mobile emulation, each of performance, accessibility, best practices and SEO at the threshold or above. A
page under it is measured again, up to `--retries` more times (2 by default), and the median of its runs decides:
a performance score swings a few points between runs of the same page on a shared runner, and one low run should
not fail a gate three runs would pass, while a page every run finds low still fails. A page under it then fails the
run and leaves its last report in `--reports`. A category's own floor (`--performance 85`) stands in for the
threshold for that category alone, where a site's shell puts every page a few points under 90 on a shared runner
while the other three categories hold at 90. `--shard <index>/<count>` measures one share of the pages, every
`count`-th from the `index`-th (1-based, as Playwright's `--shard`), so a site whose gate outgrows one runner splits it
across a CI matrix: Lighthouse measures one page at a time, about 14 seconds each on a CI runner, and pages measured side
by side on one runner would skew each other's performance scores. Lighthouse itself is not a dependency, because it
bundles axe-core (MPL-2.0), which is outside the family's licence allowlist; it runs through `pnpm dlx`, pinned
(`--lighthouse-version`). Chrome is Playwright's Chromium when `@playwright/test` is installed beside this package,
or `--chrome`.

## The door gate

`reef-door-bundle` turns a static export into an Amplify deployment that serves nothing without a session from the
door. It writes `.amplify-hosting/` with the export inside the gate's compute bundle and a deployment manifest whose
last route is `/*` to Compute, so every byte (pages, RSC payloads, `_next/static` chunks, images, social cards, the
404 page) is answered by the gate. The only routes before it are the coming-soon page's video, poster and captions,
when it has them (below). The app runs on platform `WEB_COMPUTE` with the cache
type `AMPLIFY_MANAGED`, so cookies are in the CDN's cache key.

```sh
reef-door-bundle --site <id> --door-url https://<door> --hosts <host> --jwks-url https://<door>/.well-known/crv-door-jwks.json \
  --signout-chain <id>=<host>,<id>=<host>
```

Each flag falls back to an environment variable, so a build spec can set them per app: `CRV_DOOR_URL`,
`CRV_DOOR_HOSTS`, `CRV_DOOR_JWKS_URL`, `CRV_DOOR_SIGNOUT_CHAIN` and `CRV_DOOR_HOST_HEADER` (`host`, the default, or
`x-forwarded-host` if the platform rewrites Host). The bin fetches the JWKS and fails the build if it is unreachable,
empty, or anything but P-256 public keys; it refuses a route other than the page's media before `/*`, a `static/`
directory holding anything but those files as the export has them, and a bundle over 200 MB.

The gate is a Node server with no dependencies (it imports Node's own modules and nothing else, which a test holds),
listening on port 3000. For every request, in order:

1. A path with `..`, a backslash or a control character, raw or percent-encoded, is a 400; a method other than GET,
   HEAD or POST is a 405.
2. A Host not in `--hosts` is an empty 403.
3. `/robots.txt` disallows everything; `/_door/health` answers `ok`. With `--video`, `/_door/video.mp4`,
   `/_door/poster.<ext>` and `/_door/captions.vtt` answer the coming-soon page's media to anyone, below.
4. `POST /_door` takes the door's ticket from a form body: an ES256 JWS whose `kid` is in the JWKS, issued by the door
   for this exact host, unexpired and living at most an hour, bound to the `__Host-crv_door_state` cookie, and naming
   the same canonical `next` as the form. It becomes the `__Host-crv_door` cookie (`HttpOnly; Secure; SameSite=Lax`,
   for the ticket's remaining life) and a 303 to `next`, and sets `__Host-crv_door_seen=1` (`HttpOnly; Secure;
   SameSite=Lax`, 30 days), a marker with no identity in it that this browser has had a session here. Anything wrong is a 303 back to the door with `?error=ticket`.
   `GET /_door/signin?next=<path>` starts a sign-in: it runs `next` through Canonical next (a missing, repeated or
   refused one becomes `/`), sets a fresh 32-byte `__Host-crv_door_state` cookie (`SameSite=None`, ten minutes) and
   answers a 302 to the door with `site`, `host`, `next` and `state`. The coming-soon page's button links here. Only a
   top-level navigation starts one (a navigation, or a request without `Sec-Fetch-*` headers that accepts HTML, and
   `Sec-Fetch-Dest: document` when sent); an image, a frame or a fetch gets an empty 401 and no cookie, so another
   site cannot overwrite a visitor's state mid-sign-in.
5. `/_door/signout?then=<id>` clears all three cookies (an empty value and an `Expires` at the epoch, with the attributes
   each was set with and no `Max-Age`, which Firefox can keep for a moment as a cookie expiring now) and goes on by a fixed map: to the gate of the site `<id>` in
   `--signout-chain`, naming the site after it, or, for anything else (`door`, the last stop), to the door's
   `/signout/`. It never redirects to a URL from the query.
6. With a valid session the export is served as Amplify maps it, HTML and `.txt` as `private, no-store` and
   `/_next/static/**` as `private, max-age=31536000, immutable`.
7. Without one, a page load (a navigation, or a request without `Sec-Fetch-*` headers that accepts HTML) gets the
   coming-soon page, below, as a 401; anything else gets an empty 401. Neither sets a cookie. The exception is a
   top-level page load carrying the seen marker: an invitee whose hour is up is sent straight to the door (a fresh
   state cookie and the 302 `/_door/signin` gives), which issues a new ticket at once while its own sign-in lives, so
   renewal stays silent. The marker opens nothing; a fetch carrying it still gets the empty 401. Both 401s carry
   `WWW-Authenticate: Cookie realm="<id>", form-action="/_door/signin", cookie-name="__Host-crv_door"`.
8. An exception is an empty 500. The gate fails closed.

Every response carries `X-Robots-Tag: noindex, nofollow`, HSTS, `nosniff`, `X-Frame-Options: DENY` and a
`Cache-Control` with `no-store` or `private`, but for the page's media, which are `public, max-age=3600`. `next` is canonicalised by parsing it against the host, re-serialising
it as path and query, and refusing it if it leaves the origin or holds a backslash or control character
(`canonicalNext`, exported, so the door's ticket issuer can run the same steps).

### The coming-soon page

What a visitor without a session sees on the product's own domain: the product's mark and name, "<Name> is coming
soon.", "Open for now to invited guests.", a "Have an invitation? Sign in" button to `/_door/signin` carrying the
request's canonical next (so sign-in happens at the door and the ticket brings the invitee back to the page they asked
for), and a "Get involved" link to `<door>/get-involved/?site=<id>`.

It is the gate's own HTML and carries nothing of the site: one inline stylesheet, the mark as a `data:` URI, and the
browser tab's icon as one more (`--icon`, or the mark), no script, no request to anywhere. It is built once when the gate starts and is the same bytes for every path except the
`next` its button carries. Its headers are the gate's security headers, `X-Robots-Tag: noindex, nofollow`,
`Cache-Control: no-store`, and a Content-Security-Policy that allows exactly that: `default-src 'none'; style-src
'sha256-<its stylesheet>'; img-src data:` (the last only with a mark or an icon), and `base-uri`, `form-action` and
`frame-ancestors` all `'none'`. HEAD gets the same headers and no body. It follows `prefers-color-scheme`, reads at
320px, and every color pair meets WCAG AA.

**Why 401.** No request without a session gets a 2xx, so the leak check and any probe can tell a locked site from an
open one by status alone. A 200 would read as the site itself to a crawler or an uptime monitor, and a 503 reads as an
outage. RFC 9110 requires a 401 to carry a `WWW-Authenticate` challenge, and no registered scheme describes a session
cookie from a sign-in page, so the gate uses the shape drafted for exactly that (draft-broyer-http-cookie-auth).
Browsers prompt only for schemes they implement, so for this one they render the body, which the browser suite proves
in Chromium, Firefox and WebKit.

Its content comes from the bin's flags, stored in `gate.config.json` as `page` and checked when the bundle is made:

| Flag | Default | Checked |
|---|---|---|
| `--name` | the site id, capitalized | 1 to 60 characters, no control character, no space at either end |
| `--mark` | none: the name stands alone | an `.svg` or `.png` path inside the export (a link out of it is refused), at most 64 KB, inlined as base64 |
| `--mark-dark` | none: the dark scheme shows `--mark` on a light tile | as `--mark`; only with `--mark` |
| `--icon` | `--mark`, and none without one | as `--mark`; the browser tab's icon (0.12.0), since the gate answers `/favicon.ico` and the site's own icons with the empty 401. Give the site's favicon when the mark would not read on a dark tab bar |
| `--accent` | `#1f2933` | `#rrggbb`, at least 3:1 on the light page (`#ffffff`) |
| `--accent-dark` | `#d5dbe1` | `#rrggbb`, at least 3:1 on the dark page (`#11161b`) |

| `--video` | none: the page has no video | an `.mp4` path inside the export (a link out of it is refused), an ISO media file (`ftyp`), at most 20 MB |
| `--poster` | none: the browser draws the first frame once played | a `.png`, `.jpg` (or `.jpeg`) or `.webp` inside the export, by its signature, at most 1 MB; only with `--video` |
| `--captions` | none | a `.vtt` inside the export beginning `WEBVTT`, at most 256 KB; only with `--video` |

The button's label is white or black, whichever reads better on the accent; one of the two always reaches 4.5:1. The
mark is a file of the site that every visitor then sees, so name only a file meant to be public: the logo, never
anything from behind the door. If the Amplify app's custom headers also set a Content-Security-Policy, Amplify's wins
or both apply; the products' policy allows inline styles and `data:` images, so the page renders either way.

### The video

With `--video`, the page shows `<video controls preload="none" playsinline>` between "Open for now to invited
guests." and the sign-in button, with `--poster` as its poster and `--captions` as a `<track kind="captions"
default>`. It fills the page's column at any width (288 px across at 320, 16:9 until the video says otherwise) and
plays nothing until asked, so a visitor who does not press play fetches the poster and nothing more.
`gate.config.json`'s `page` stores each as its real path inside the export (`video`, `poster`, `captions`), and the
gate serves exactly those three files, by GET or HEAD, at fixed addresses:

| Route | File | Content-Type |
|---|---|---|
| `/_door/video.mp4` | `--video` | `video/mp4` |
| `/_door/poster.png`, `.jpg` or `.webp` | `--poster` (a `.jpeg` is served as `.jpg`) | its image type |
| `/_door/captions.vtt` | `--captions` | `text/vtt; charset=utf-8` |

**Why these routes are public.** The page is for a visitor without a session, so whatever it shows has to reach one:
the mark can ride inside the page as a `data:` URI, but a video cannot. A third-party host (YouTube, Vimeo) would
bring its scripts and trackers onto a page that has none, so the gate serves the video itself, from the site's own
origin. These are the only bytes of the export the gate gives without a session, alongside the page itself: the
routes are fixed, they name the three files the bundle was given, and a request for the same file at its own path in
the export still gets the 401. As with the mark, name only files meant to be public. A gate built without `--video`
answers those addresses with the empty 404 it always has, and its page and headers are byte for byte what they were
before 0.10.0.

**Behind Amplify, the media are served from `static/`** (0.11.0). `reef-door-bundle` copies each to
`.amplify-hosting/static/` at its address and puts a Static route for exactly that path, `cacheControl` `public,
max-age=3600`, ahead of `/*`, so Amplify's CDN serves the bytes from its own storage and answers ranges itself. The
gate cannot serve a video there: Amplify's compute refuses a response over about 1 MiB with a 413, and its CDN applies
a request's Range to a compute response as though that response began at the file's first byte, so a gate's 206 for
`bytes=786432-` reached the browser empty (dev.streamlane.app, 2026-12-21). Those three answers therefore carry
Amplify's headers, not the gate's: a site gives `/_door/*` at least `X-Robots-Tag: noindex, nofollow` and
`X-Content-Type-Options: nosniff` in its Amplify custom headers. They are also served on every domain of the branch,
not only the gate's hosts, which changes nothing for bytes that are public anyway. The gate's own routes, below, still
answer them wherever server.mjs runs without Amplify (the browser suite, a local run).

Each answers with `Accept-Ranges: bytes` and supports one range (`bytes=a-b`, `bytes=a-`, `bytes=-n`), as Safari
needs to play a video at all: a 206 with `Content-Range`, or a 416 with `Content-Range: bytes */<size>` for a range
that starts past the end. A 206 carries at most 768 KiB (`mediaChunkBytes`), whatever the range asked for, and its
`Content-Range` says which bytes it holds: Amplify Hosting's compute refuses a response over about 1 MiB with a 413,
and a browser asks for `bytes=0-` and then for the rest as it plays. Several ranges, or an `If-Range` naming another
version (an `ETag`, taken from the file's bytes so a redeploy keeps it, and `Last-Modified` come with each answer), get
the whole file, as does a request with no range: behind Amplify, a video over 1 MiB reaches only a player that asks by
range, which Chromium, Firefox and Safari do (WebKitGTK's GStreamer does not). Nothing is compressed. The headers are the gate's security headers,
`X-Robots-Tag: noindex, nofollow` and `Cache-Control: public, max-age=3600`: the same bytes for everyone, which the
CDN and the browser may keep for an hour. HEAD gets the headers and no body.

The page's Content-Security-Policy widens only as far as the media need: `media-src 'self'` (the video and the
captions track), and `'self'` beside `data:` in `img-src` when there is a poster. The page still runs no script and
makes no request off its own origin. The browser suite plays the video, loads its captions and poster, and sees the
browser's own range requests answered 206 in Chromium, Firefox and WebKit.

The gate holds only public keys, takes all of its configuration as data and names no product. The ticket issuer, the
door and the site registry are the door's own.

## The production release

`reef-production-release` publishes the GitHub release for a prod deploy, at the commit it shipped. A published release
is how a repository tells Streamlane it shipped: delivery binds it to the team's release and marks the items it carries
delivered. A deploy that only moves a `deployed/` tag tells it nothing, because such a tag never names a release.
Streamlane wrote it (its ADR 0104, amended for SL-325) and Driftline needed the same (DL-29), so it lives here, as one
copy.

```sh
GH_TOKEN=... reef-production-release "$SHA" --release "$RELEASE"
```

- **No version given:** it publishes the repository's one open draft at the commit, whatever its tag. That is the draft
  Create GitHub draft… makes from a planned release. With no draft, or several, it makes a release named for the deploy's
  date in UTC (`v2026.12.26`, and a second that day `v2026.12.26.2`), with a `::warning::` that says why.
- **A version given:** a draft whose tag or name is that version is published; else a release is made, tagged with a
  leading `v`. A name that does not read as a version (an optional `v`, then a digit) is refused. So is a version
  whose tag or release already names another commit.
- **Nothing is made** for a commit a release already names, or in a public repository.
- **Every release it publishes** is published, never a pre-release, and marked latest. Delivery takes no pre-release for
  a release.

It reads and writes with `gh` and `GH_TOKEN`. The token needs `contents: write`, so it sees drafts. A GET reads every
page without `--slurp`, which the gh of Ubuntu 24.04 (2.45) lacks. The repository is `--repository` or
`GITHUB_REPOSITORY`. In a run, `GITHUB_RUN_ID` and `GITHUB_WORKFLOW` name the run in the release's notes. It prints
GitHub's workflow commands and exits 1 only when it could not read or write. So a deploy calls it last, in a step with
`continue-on-error` and a timeout of its own, and says a failure out loud with the command to run by hand, first with
`--dry-run`.

What may name a release is Streamlane's rule (RULE-RELEASES-NOT-A-RELEASE, RULE-RELEASES-ONE-VERSION). `versionRule` is
a copy of it, because nothing here imports a product. `planProductionRelease` takes a product's own rule as `rule`, and
the library exports the plan, the request and the reads.

## The library

The library entry exports `serve`, `createStaticServer`, `runLighthouse` and `pagesFromSitemap` for a script that
wants them in-process, and the gate's parts: `createGate`, `startGate`, `verifyTicket`, `parseJwks`,
`canonicalNext`, `parseGateConfig`, `bundleDoor`, and the coming-soon page's `comingSoon` and `parsePageConfig`.

This is the one package in the repository with a build: a bin has to be JavaScript, because Node refuses to strip
types from a file under `node_modules`. `tsc` writes `dist/` on `prepack`, and the door bundle copies the gate's
compiled files from there.
