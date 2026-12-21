import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  comingSoon,
  contrast,
  defaultAccent,
  defaultAccentDark,
  parsePageConfig,
  surfaces,
  textOn,
} from "../src/door/page.ts";

/**
 * The coming-soon page on its own: what it says, what it may load, and the colors it accepts. The gate's tests drive
 * it over HTTP; these pin the page's bytes and its configuration.
 */
const door = "https://door.example";
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>');
const mark = { type: "image/svg+xml" as const, data: svg.toString("base64") };
const markDark = { type: "image/svg+xml" as const, data: Buffer.from("<svg dark></svg>").toString("base64") };

const styleOf = (html: string) => /<style>([^<]*)<\/style>/.exec(html)?.[1] ?? "";

describe("comingSoon", () => {
  const page = comingSoon(
    parsePageConfig({ name: "Driftline", mark, accent: "#2a5a8c" }, "driftline"),
    door,
    "driftline",
  );
  const html = page.html("/docs/?tab=api&x=1");

  it("says its words: the name, coming soon, invited guests, a sign-in button and Get involved", () => {
    expect(html).toContain("<title>Driftline is coming soon</title>");
    expect(html).toContain("<h1>Driftline is coming soon.</h1>");
    expect(html).toContain('<p class="lede">Open for now to invited guests.</p>');
    expect(html).toContain(
      '<a class="button" href="/_door/signin?next=%2Fdocs%2F%3Ftab%3Dapi%26x%3D1">Have an invitation? Sign in</a>',
    );
    expect(html).toContain('<a class="link" href="https://door.example/get-involved/?site=driftline">Get involved</a>');
    expect(html).toMatch(/^<!doctype html><html lang="en">/);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
  });

  it("carries the mark inline and runs nothing: no script, no stylesheet link, no URL it would fetch", () => {
    expect(html).toContain(`<img class="mark-light" src="data:image/svg+xml;base64,${mark.data}" alt="">`);
    // The one link is the tab's icon, inline as well.
    expect([...html.matchAll(/<link[^>]*>/g)].map(([tag]) => tag)).toEqual([
      `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${mark.data}">`,
    ]);
    expect(html.replace(/<link rel="icon"[^>]*>/, "")).not.toMatch(
      /<script|<link|<iframe|<object|<embed|<form|\son\w+=/i,
    );
    expect(html).not.toMatch(/style="/);
    // Every src is a data URI, and the only absolute URL is the door's Get involved link, which is a navigation.
    for (const [, src] of html.matchAll(/\ssrc="([^"]*)"/g)) expect(src).toMatch(/^data:image\//);
    expect([...html.matchAll(/https?:\/\/[^"<\s]+/g)].map(([url]) => url)).toEqual([
      "https://door.example/get-involved/?site=driftline",
    ]);
    expect(styleOf(html)).not.toMatch(/url\(|@import/);
  });

  it("allows exactly its own stylesheet, by hash, and data: images, and nothing else", () => {
    const hash = createHash("sha256").update(styleOf(html)).digest("base64");
    expect(page.csp).toBe(
      `default-src 'none'; style-src 'sha256-${hash}'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );
    const plain = comingSoon(parsePageConfig(undefined, "alpha"), door, "alpha");
    expect(plain.csp).not.toContain("img-src");
  });

  it("is the same bytes for every next but the link that carries it", () => {
    const placeholder = (text: string) => text.replace(/href="\/_door\/signin\?next=[^"]*"/, 'href="NEXT"');
    expect(placeholder(page.html("/"))).toBe(placeholder(page.html("/a/b/?c=d")));
    expect(page.html("/")).not.toBe(page.html("/a/"));
  });

  it("escapes the name and the next it is given", () => {
    const odd = comingSoon(parsePageConfig({ name: `A<b> & "c"` }, "alpha"), door, "alpha");
    const text = odd.html(`/"><script>x</script>`);
    expect(text).toContain("<h1>A&lt;b&gt; &amp; &quot;c&quot; is coming soon.</h1>");
    expect(text).not.toContain("<script>");
    expect(text).toContain('href="/_door/signin?next=%2F%22%3E%3Cscript%3Ex%3C%2Fscript%3E"');
  });

  it("follows the reader's scheme, with the product's color in each, and a dark mark when there is one", () => {
    const css = styleOf(html);
    expect(css).toContain("color-scheme:light dark");
    expect(css).toContain("--accent:#2a5a8c;--on-accent:#ffffff");
    expect(css).toContain("@media (prefers-color-scheme:dark)");
    expect(css).toContain(`--accent:${defaultAccentDark};--on-accent:#000000`);
    // No dark mark: the one mark sits on a light tile in the dark scheme.
    expect(css).toContain(".mark-light{background:#ffffff;");
    const both = comingSoon(parsePageConfig({ mark, markDark }, "alpha"), door, "alpha").html("/");
    expect(both).toContain(`<img class="mark-dark" src="data:image/svg+xml;base64,${markDark.data}" alt="">`);
    expect(styleOf(both)).toContain(".mark-light{display:none}.mark-dark{display:block}");
  });

  it("gives the tab the site's icon when it has one, and the mark otherwise", () => {
    const icon = { type: "image/png" as const, data: Buffer.from("\x89PNG icon").toString("base64") };
    const withIcon = comingSoon(parsePageConfig({ mark, icon }, "alpha"), door, "alpha");
    const iconHtml = withIcon.html("/");
    expect(iconHtml).toContain(`<link rel="icon" type="image/png" href="data:image/png;base64,${icon.data}">`);
    expect(iconHtml).toContain(`<img class="mark-light" src="data:image/svg+xml;base64,${mark.data}" alt="">`);
    expect(iconHtml.indexOf("<link")).toBeLessThan(iconHtml.indexOf("</head>"));
    // An icon alone, with no mark, still lets data: images through.
    const iconOnly = comingSoon(parsePageConfig({ icon }, "alpha"), door, "alpha");
    expect(iconOnly.csp).toContain("img-src data:");
    expect(iconOnly.html("/")).not.toContain("<img");
  });

  it("renders a correct page with no configuration at all: the site id as the name, no mark, a neutral button", () => {
    const plain = comingSoon(parsePageConfig(undefined, "alpha"), door, "alpha").html("/");
    expect(plain).toContain("<h1>Alpha is coming soon.</h1>");
    expect(plain).toContain('<p class="lockup"><span>Alpha</span></p>');
    expect(plain).not.toContain("<img");
    expect(plain).not.toContain("<link");
    expect(styleOf(plain)).toContain(`--accent:${defaultAccent};--on-accent:#ffffff`);
  });
});

describe("the page's colors", () => {
  it("measures contrast as WCAG 2 does", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  it("puts the button's label at 4.5:1 or better on any accent", () => {
    for (let gray = 0; gray < 256; gray += 1) {
      const hex = `#${gray.toString(16).padStart(2, "0").repeat(3)}`;
      expect(contrast(hex, textOn(hex)), hex).toBeGreaterThanOrEqual(4.5);
    }
    for (const hex of ["#2a5a8c", "#123a3c", "#f2a93b", "#a8c6e8", "#ff0000", "#00ff00", "#0000ff", "#808000"]) {
      expect(contrast(hex, textOn(hex)), hex).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the page's own text at AA in both schemes", () => {
    for (const scheme of [surfaces.light, surfaces.dark]) {
      expect(contrast(scheme.text, scheme.background)).toBeGreaterThanOrEqual(7);
      expect(contrast(scheme.muted, scheme.background)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(defaultAccent, surfaces.light.background)).toBeGreaterThanOrEqual(3);
    expect(contrast(defaultAccentDark, surfaces.dark.background)).toBeGreaterThanOrEqual(3);
  });
});

describe("parsePageConfig", () => {
  it("fills in the defaults and keeps what a site sets", () => {
    expect(parsePageConfig(undefined, "driftline")).toEqual({
      name: "Driftline",
      accent: defaultAccent,
      accentDark: defaultAccentDark,
    });
    expect(parsePageConfig({ name: "Streamlane", accent: "#123A3C", accentDark: "#F2A93B", mark }, "s")).toEqual({
      name: "Streamlane",
      accent: "#123a3c",
      accentDark: "#f2a93b",
      mark,
    });
  });

  it.each([
    ["no object", "x"],
    ["an empty name", { name: "" }],
    ["a name padded with spaces", { name: " Alpha " }],
    ["a name over 60 characters", { name: "a".repeat(61) }],
    ["a name with a newline", { name: "Al\npha" }],
    ["a color that is not #rrggbb", { accent: "red" }],
    ["a short hex color", { accent: "#123" }],
    ["an accent too faint on white", { accent: "#f2a93b" }],
    ["a dark accent too faint on the dark page", { accentDark: "#123a3c" }],
    ["a mark of another type", { mark: { type: "image/jpeg", data: "AAAA" } }],
    ["a mark that is not base64", { mark: { type: "image/png", data: "<svg>" } }],
    ["a mark over 64 KB", { mark: { type: "image/png", data: Buffer.alloc(65 * 1024).toString("base64") } }],
    ["a dark mark with no mark", { markDark }],
    ["an icon of another type", { icon: { type: "image/x-icon", data: "AAAA" } }],
    ["an icon over 64 KB", { icon: { type: "image/png", data: Buffer.alloc(65 * 1024).toString("base64") } }],
  ])("refuses %s", (_name, value) => {
    expect(() => parsePageConfig(value, "alpha")).toThrow();
  });
});

describe("the page's video", () => {
  const withVideo = (extra: Record<string, unknown> = {}) =>
    comingSoon(
      parsePageConfig({ name: "Driftline", video: "media/demo.mp4", ...extra }, "driftline"),
      door,
      "driftline",
    );

  it("sits between the message and the sign-in button, plays nothing until asked, inline on a phone", () => {
    const html = withVideo({ poster: "media/demo.webp", captions: "media/demo.vtt" }).html("/");
    expect(html).toContain(
      '<p class="lede">Open for now to invited guests.</p>' +
        '<video class="video" controls preload="none" playsinline aria-label="Driftline, a short video" ' +
        'poster="/_door/poster.webp"><source src="/_door/video.mp4" type="video/mp4">' +
        '<track kind="captions" src="/_door/captions.vtt" srclang="en" label="English" default></video>' +
        '<p class="actions">',
    );
    expect(html).not.toMatch(/autoplay|<script/);
  });

  it("names no poster or track it was not given", () => {
    const html = withVideo().html("/");
    expect(html).toContain('aria-label="Driftline, a short video"><source src="/_door/video.mp4"');
    expect(html).not.toMatch(/poster=|<track/);
  });

  it("fills the column at any width and keeps the focus ring in the accent", () => {
    const css = styleOf(withVideo().html("/"));
    expect(css).toContain(".video{display:block;width:100%;height:auto;aspect-ratio:auto 16/9;");
    expect(css).toContain(".video:focus-visible{outline:3px solid var(--accent)");
  });

  it("widens the policy only as far as the media need: media-src 'self', and img-src 'self' for a poster", () => {
    const policy = (page: ReturnType<typeof comingSoon>) => page.csp.replace(/'sha256-[^']*'/, "'sha256-HASH'");
    expect(policy(withVideo())).toBe(
      "default-src 'none'; style-src 'sha256-HASH'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    expect(policy(withVideo({ poster: "p.png" }))).toContain("; img-src 'self'; media-src 'self'; ");
    expect(policy(withVideo({ poster: "p.png", mark }))).toContain("; img-src 'self' data:; media-src 'self'; ");
    expect(policy(withVideo({ mark }))).toContain("; img-src data:; media-src 'self'; ");
    for (const [, src] of withVideo({ poster: "p.png", captions: "c.vtt" })
      .html("/")
      .matchAll(/\s(?:src|poster)="([^"]*)"/g)) {
      expect(src).toMatch(/^\/_door\/(video\.mp4|poster\.png|captions\.vtt)$/);
    }
  });

  it("changes nothing on a page without one: the same stylesheet and policy as before", () => {
    const plain = comingSoon(parsePageConfig({ name: "Driftline", mark }, "driftline"), door, "driftline");
    expect(plain.html("/")).not.toMatch(/<video|\.video/);
    expect(plain.csp).not.toContain("media-src");
  });

  it.each([
    ["a poster without a video", { poster: "p.png" }, /no video/],
    ["captions without a video", { captions: "c.vtt" }, /no video/],
    ["a video that is not .mp4", { video: "demo.webm" }, /\.mp4/],
    ["a poster that is a GIF", { video: "v.mp4", poster: "p.gif" }, /\.png/],
    ["captions that are .srt", { video: "v.mp4", captions: "c.srt" }, /\.vtt/],
    ["a video path that climbs out", { video: "../v.mp4" }, /plain relative path/],
    ["a video path from the root", { video: "/v.mp4" }, /plain relative path/],
    ["a video path with a backslash", { video: "a\\v.mp4" }, /plain relative path/],
    ["a video path with a dot segment", { video: "a/./v.mp4" }, /plain relative path/],
    ["a video that is not a string", { video: 1 }, /not a path/],
  ])("refuses %s", (_name, page, message) => {
    expect(() => parsePageConfig(page, "alpha")).toThrow(message);
  });

  it("keeps the media paths it accepts", () => {
    expect(parsePageConfig({ video: "a/v.MP4", poster: "a/p.JPG", captions: "c.vtt" }, "alpha")).toMatchObject({
      video: "a/v.MP4",
      poster: "a/p.JPG",
      captions: "c.vtt",
    });
  });
});
