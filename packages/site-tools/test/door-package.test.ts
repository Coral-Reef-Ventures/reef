import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseGateConfig, parseSignoutChain } from "../src/door/config.ts";
import { bundleDoor, checkDeployment, fetchJwks, gateFiles, readMark, readMedia } from "../src/door/package.ts";
import { jwksOf, makeKey } from "./door-fixtures.ts";

/**
 * reef-door-bundle's library half. The gate files it copies are the compiled ones; these tests hand it a stand-in
 * compiled root, because what is checked here is the deployment's shape. The real bundle is built and started by the
 * Playwright suite (e2e/door.spec.ts) and by the smoke test from the packed package.
 */
let work: string;
let out: string;
let dest: string;
let gateRoot: string;
let jwksUrl: string;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

const withMedia = async () => {
  await mkdir(path.join(out, "media"), { recursive: true });
  await writeFile(path.join(out, "media", "demo.mp4"), mp4);
  await writeFile(path.join(out, "media", "demo.jpeg"), jpeg);
  await writeFile(path.join(out, "media", "demo.vtt"), "WEBVTT\n");
};

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "reef-door-bundle-"));
  out = path.join(work, "out");
  dest = path.join(work, ".amplify-hosting");
  gateRoot = path.join(work, "dist");
  await mkdir(path.join(out, "_next", "static"), { recursive: true });
  await writeFile(path.join(out, "index.html"), "<h1>Home</h1>");
  await writeFile(path.join(out, "_next", "static", "app.js"), "app");
  for (const file of gateFiles) {
    await mkdir(path.dirname(path.join(gateRoot, file)), { recursive: true });
    await writeFile(path.join(gateRoot, file), `// ${file}\n`);
  }
  const jwksFile = path.join(work, "jwks.json");
  await writeFile(jwksFile, JSON.stringify(jwksOf(makeKey("k1"))));
  jwksUrl = pathToFileURL(jwksFile).href;
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

const bundle = (extra: Partial<Parameters<typeof bundleDoor>[0]> = {}) =>
  bundleDoor({
    site: "alpha",
    out,
    dest,
    doorUrl: "https://door.example/",
    hosts: ["Site.example", " www.site.example "],
    jwksUrl,
    signout: parseSignoutChain("alpha=site.example,beta=beta.example"),
    gateRoot,
    ...extra,
  });

const listAll = async (directory: string, prefix = ""): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? listAll(path.join(directory, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`],
    ),
  );
  return nested.flat().sort();
};

describe("bundleDoor", () => {
  it("writes one route, /* to Compute, and the export inside the gate's bundle, with no static/ directory", async () => {
    const manifest = await bundle();
    const version = (
      JSON.parse(await readFile(path.resolve(import.meta.dirname, "..", "package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    expect(manifest).toEqual({
      version: 1,
      routes: [{ path: "/*", target: { kind: "Compute", src: "default" } }],
      computeResources: [{ name: "default", runtime: "nodejs24.x", entrypoint: "server.mjs" }],
      framework: { name: "crv-door-gate", version },
    });
    expect(await listAll(dest)).toEqual([
      "compute/default/gate.config.json",
      "compute/default/gate/door/config.js",
      "compute/default/gate/door/next.js",
      "compute/default/gate/door/page.js",
      "compute/default/gate/door/server.js",
      "compute/default/gate/door/verify.js",
      "compute/default/gate/package.json",
      "compute/default/gate/serve.js",
      "compute/default/server.mjs",
      "compute/default/site/_next/static/app.js",
      "compute/default/site/index.html",
      "deploy-manifest.json",
    ]);
    expect(await readFile(path.join(dest, "compute", "default", "server.mjs"), "utf8")).toContain(
      'import { startGate } from "./gate/door/server.js";',
    );
  });

  it("writes a configuration the gate accepts: the door's origin, lowercased hosts, the walk and the keys", async () => {
    await bundle();
    const written = JSON.parse(await readFile(path.join(dest, "compute", "default", "gate.config.json"), "utf8"));
    expect(written).toMatchObject({
      version: 1,
      site: "alpha",
      door: "https://door.example",
      hosts: ["site.example", "www.site.example"],
      hostHeader: "host",
      signout: [
        { id: "alpha", host: "site.example" },
        { id: "beta", host: "beta.example" },
      ],
    });
    expect(written.jwks.keys).toHaveLength(1);
    expect(written.jwks.keys[0]).not.toHaveProperty("d");
    expect(written.page).toEqual({});
    expect(parseGateConfig(written).page).toMatchObject({ name: "Alpha" });
  });

  it("writes the coming-soon page's name, colors and marks, the marks read from the export and inlined", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><circle r="1"/></svg>';
    await mkdir(path.join(out, "brand"));
    await writeFile(path.join(out, "brand", "mark.svg"), svg);
    await writeFile(path.join(out, "brand", "mark-dark.png"), png);
    await bundle({
      page: {
        name: "Alpha Site",
        mark: "/brand/mark.svg",
        markDark: "brand/mark-dark.png",
        icon: "brand/mark-dark.png",
        accent: "#2A5A8C",
        accentDark: "#A8C6E8",
      },
    });
    const written = JSON.parse(await readFile(path.join(dest, "compute", "default", "gate.config.json"), "utf8"));
    expect(written.page).toEqual({
      name: "Alpha Site",
      mark: { type: "image/svg+xml", data: Buffer.from(svg).toString("base64") },
      markDark: { type: "image/png", data: png.toString("base64") },
      icon: { type: "image/png", data: png.toString("base64") },
      accent: "#2A5A8C",
      accentDark: "#A8C6E8",
    });
    expect(parseGateConfig(written).page.accent).toBe("#2a5a8c");
  });

  it.each([
    ["a mark outside the export", { mark: "../jwks.json" }],
    ["a mark that is not there", { mark: "brand/none.svg" }],
    ["a mark that is neither .svg nor .png", { mark: "index.html" }],
    ["an accent too faint to see", { accent: "#eeeeee" }],
    ["a dark accent too dark to see", { accentDark: "#222222" }],
    ["a name with a control character", { name: "Al\u0007pha" }],
  ])("refuses the page with %s, writing nothing", async (_name, page) => {
    await expect(bundle({ page })).rejects.toThrow();
    await expect(readdir(dest)).rejects.toThrow();
  });

  it("writes the video, poster and captions as paths in the export, which the bundle carries", async () => {
    await mkdir(path.join(out, "media"));
    await writeFile(path.join(out, "media", "demo.mp4"), mp4);
    await writeFile(path.join(out, "media", "demo.png"), png);
    await writeFile(path.join(out, "media", "demo.vtt"), "WEBVTT\n");
    await bundle({ page: { video: "/media/demo.mp4", poster: "media/demo.png", captions: "media/demo.vtt" } });
    const compute = path.join(dest, "compute", "default");
    const written = JSON.parse(await readFile(path.join(compute, "gate.config.json"), "utf8"));
    expect(written.page).toEqual({ video: "media/demo.mp4", poster: "media/demo.png", captions: "media/demo.vtt" });
    expect(parseGateConfig(written).page.video).toBe("media/demo.mp4");
    expect((await readFile(path.join(compute, "site", "media", "demo.mp4"))).equals(mp4)).toBe(true);
  });

  it("puts the page's media in static/ at their public addresses, each with a Static route ahead of /* (0.11.0)", async () => {
    await withMedia();
    const manifest = await bundle({
      page: { video: "media/demo.mp4", poster: "media/demo.jpeg", captions: "media/demo.vtt" },
    });
    // Amplify's CDN applies a Range to a compute response as though it began at the file's first byte, and compute
    // refuses an answer over about 1 MiB, so a video plays behind Amplify only from static/.
    expect(manifest.routes).toEqual([
      { path: "/_door/video.mp4", target: { kind: "Static", cacheControl: "public, max-age=3600" } },
      { path: "/_door/poster.jpg", target: { kind: "Static", cacheControl: "public, max-age=3600" } },
      { path: "/_door/captions.vtt", target: { kind: "Static", cacheControl: "public, max-age=3600" } },
      { path: "/*", target: { kind: "Compute", src: "default" } },
    ]);
    expect(await listAll(path.join(dest, "static"))).toEqual([
      "_door/captions.vtt",
      "_door/poster.jpg",
      "_door/video.mp4",
    ]);
    expect((await readFile(path.join(dest, "static", "_door", "video.mp4"))).equals(mp4)).toBe(true);
    expect((await readFile(path.join(dest, "static", "_door", "poster.jpg"))).equals(jpeg)).toBe(true);
    expect(await readFile(path.join(dest, "static", "_door", "captions.vtt"), "utf8")).toBe("WEBVTT\n");
    const only = await bundle({ page: { video: "media/demo.mp4" } });
    expect(only.routes.map((route) => route.path)).toEqual(["/_door/video.mp4", "/*"]);
    expect(await listAll(path.join(dest, "static"))).toEqual(["_door/video.mp4"]);
  });

  it.each([
    ["a poster without a video", { poster: "index.html" }],
    ["captions without a video", { captions: "index.html" }],
    ["a video that is not there", { video: "none.mp4" }],
    ["a video outside the export", { video: "../jwks.json" }],
  ])("refuses the page with %s, writing nothing", async (_name, page) => {
    await expect(bundle({ page })).rejects.toThrow(/only with --video|not in the static export|outside/);
    await expect(readdir(dest)).rejects.toThrow();
  });

  it("replaces an earlier deployment rather than adding to it", async () => {
    await mkdir(path.join(dest, "static"), { recursive: true });
    await writeFile(path.join(dest, "static", "leak.html"), "old");
    await bundle();
    expect(await readdir(dest)).toEqual(["compute", "deploy-manifest.json"]);
  });

  it.each([
    [
      "a JWKS with a P-384 key",
      async () => writeFile(path.join(work, "jwks.json"), JSON.stringify(jwksOf(makeKey("p", "P-384")))),
    ],
    ["an empty JWKS", async () => writeFile(path.join(work, "jwks.json"), JSON.stringify({ keys: [] }))],
    ["a JWKS that is not JSON", async () => writeFile(path.join(work, "jwks.json"), "<html>")],
  ])("fails the build on %s", async (_name, spoil) => {
    await spoil();
    await expect(bundle()).rejects.toThrow();
    await expect(readdir(dest)).rejects.toThrow();
  });

  it.each([
    ["an http door", { doorUrl: "http://door.example" }],
    ["a door URL with a path", { doorUrl: "https://door.example/signin" }],
    ["no host", { hosts: [] }],
    ["a host with a path", { hosts: ["site.example/x"] }],
    ["a site id with capitals", { site: "Alpha" }],
    ["a deployment directory Amplify does not read", { dest: path.join("/tmp", "elsewhere") }],
    ["a missing export", { out: path.join("/tmp", "reef-no-such-export") }],
  ])("refuses %s", async (_name, extra) => {
    await expect(bundle(extra)).rejects.toThrow();
  });

  it("refuses a JWKS URL that is neither https: nor file:", async () => {
    await expect(fetchJwks("http://door.example/jwks.json")).rejects.toThrow(/https/);
    await expect(fetchJwks("not a url")).rejects.toThrow(/not a URL/);
  });

  it("fails when the JWKS is unreachable", async () => {
    await expect(fetchJwks("https://127.0.0.1:9/.well-known/crv-door-jwks.json")).rejects.toThrow(/unreachable/);
  });
});

describe("readMark", () => {
  it("refuses a link out of the export, a PNG that is not one, an SVG that is not one, and a large file", async () => {
    await writeFile(path.join(work, "secret.svg"), "<svg></svg>");
    await symlink(path.join(work, "secret.svg"), path.join(out, "linked.svg"));
    await expect(readMark(out, "linked.svg")).rejects.toThrow(/outside/);
    await writeFile(path.join(out, "fake.png"), "<svg></svg>");
    await expect(readMark(out, "fake.png")).rejects.toThrow(/not a PNG/);
    await writeFile(path.join(out, "fake.svg"), "hello");
    await expect(readMark(out, "fake.svg")).rejects.toThrow(/not an SVG/);
    await writeFile(path.join(out, "big.svg"), `<svg>${" ".repeat(70 * 1024)}</svg>`);
    await expect(readMark(out, "big.svg")).rejects.toThrow(/over/);
    await writeFile(path.join(out, "ok.svg"), "<svg viewBox='0 0 1 1'></svg>");
    expect((await readMark(out, "/ok.svg")).type).toBe("image/svg+xml");
  });
});

describe("readMedia", () => {
  it("refuses a link out of the export, a file not of its extension, a wrong extension and a video over 20 MB", async () => {
    await writeFile(path.join(work, "secret.mp4"), mp4);
    await symlink(path.join(work, "secret.mp4"), path.join(out, "linked.mp4"));
    await expect(readMedia(out, "linked.mp4", "video")).rejects.toThrow(/outside/);
    await writeFile(path.join(out, "fake.mp4"), "<html>not a video</html>");
    await expect(readMedia(out, "fake.mp4", "video")).rejects.toThrow(/not the \.mp4/);
    await writeFile(path.join(out, "clip.webm"), mp4);
    await expect(readMedia(out, "clip.webm", "video")).rejects.toThrow(/must be \.mp4/);
    await writeFile(path.join(out, "big.mp4"), Buffer.concat([mp4, Buffer.alloc(20 * 1024 * 1024)]));
    await expect(readMedia(out, "big.mp4", "video")).rejects.toThrow(/over 20971520/);
    await writeFile(path.join(out, "fake.webp"), png);
    await expect(readMedia(out, "fake.webp", "poster")).rejects.toThrow(/not the \.webp/);
    await writeFile(path.join(out, "fake.vtt"), "1\n00:00 --> 00:01\nHi\n");
    await expect(readMedia(out, "fake.vtt", "captions")).rejects.toThrow(/not the \.vtt/);
    await mkdir(path.join(out, "dir.mp4"));
    await expect(readMedia(out, "dir.mp4", "video")).rejects.toThrow(/not a file/);
  });

  it("accepts each kind by its signature and returns its real path in the export", async () => {
    await mkdir(path.join(out, "m"));
    await writeFile(path.join(out, "m", "v.mp4"), mp4);
    await symlink(path.join(out, "m", "v.mp4"), path.join(out, "alias.mp4"));
    await writeFile(path.join(out, "m", "p.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0]));
    await writeFile(path.join(out, "m", "p.webp"), Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBPVP8 ")]));
    await writeFile(path.join(out, "m", "c.vtt"), "\uFEFFWEBVTT - captions\n");
    expect(await readMedia(out, "/m/v.mp4", "video")).toBe("m/v.mp4");
    expect(await readMedia(out, "alias.mp4", "video")).toBe("m/v.mp4");
    expect(await readMedia(out, "m/p.jpg", "poster")).toBe("m/p.jpg");
    expect(await readMedia(out, "m/p.webp", "poster")).toBe("m/p.webp");
    expect(await readMedia(out, "m/c.vtt", "captions")).toBe("m/c.vtt");
  });
});

describe("checkDeployment", () => {
  const manifestFile = () => path.join(dest, "deploy-manifest.json");
  const rewrite = async (change: (manifest: Record<string, unknown>) => void) => {
    const manifest = JSON.parse(await readFile(manifestFile(), "utf8"));
    change(manifest);
    await writeFile(manifestFile(), JSON.stringify(manifest));
  };

  it("refuses a static/ directory, which Amplify would serve around the gate", async () => {
    await bundle();
    await mkdir(path.join(dest, "static"));
    await writeFile(path.join(dest, "static", "index.html"), "<h1>Home</h1>");
    await expect(checkDeployment(dest)).rejects.toThrow(/static/);
  });

  it("refuses a second route", async () => {
    await bundle();
    await rewrite((manifest) => {
      (manifest.routes as unknown[]).unshift({ path: "/_next/static/*", target: { kind: "Static" } });
    });
    await expect(checkDeployment(dest)).rejects.toThrow(/exactly the page's media addresses/);
  });

  it("refuses a route that is not /* to Compute", async () => {
    await bundle();
    await rewrite((manifest) => {
      manifest.routes = [{ path: "/*", target: { kind: "Static" } }];
    });
    await expect(checkDeployment(dest)).rejects.toThrow(/Compute/);
  });

  describe("with the page's media in static/", () => {
    beforeEach(async () => {
      await withMedia();
      await bundle({ page: { video: "media/demo.mp4", poster: "media/demo.jpeg", captions: "media/demo.vtt" } });
    });

    it("takes the deployment bundleDoor writes", async () => {
      await expect(checkDeployment(dest)).resolves.toMatchObject({ version: 1 });
    });

    it("refuses any other file in static/", async () => {
      await writeFile(path.join(dest, "static", "_door", "index.html"), "<h1>Home</h1>");
      await expect(checkDeployment(dest)).rejects.toThrow(/files other than the page's media/);
    });

    it("refuses a media file that is not the export's", async () => {
      await writeFile(path.join(dest, "static", "_door", "video.mp4"), "other");
      await expect(checkDeployment(dest)).rejects.toThrow(/is not the export's media\/demo\.mp4/);
    });

    it("refuses a missing media file", async () => {
      await rm(path.join(dest, "static", "_door", "captions.vtt"));
      await expect(checkDeployment(dest)).rejects.toThrow(/static/);
    });

    it.each([
      ["a wildcard over the gate's own paths", { path: "/_door/*", target: { kind: "Static" } }],
      ["another address", { path: "/index.html", target: { kind: "Static" } }],
    ])("refuses %s", async (_name, extra) => {
      await rewrite((manifest) => {
        (manifest.routes as unknown[]).unshift(extra);
      });
      await expect(checkDeployment(dest)).rejects.toThrow(/exactly the page's media addresses/);
    });

    it("refuses a media route that sends to Compute, and /* anywhere but last", async () => {
      await rewrite((manifest) => {
        const routes = manifest.routes as { path: string; target: Record<string, string> }[];
        routes[0] = { path: "/_door/video.mp4", target: { kind: "Compute", src: "default" } };
      });
      await expect(checkDeployment(dest)).rejects.toThrow(/must be Static/);
      await rewrite((manifest) => {
        (manifest.routes as unknown[]).reverse();
      });
      await expect(checkDeployment(dest)).rejects.toThrow(/last route must be/);
    });

    it("refuses static/ when the gate's page has no video", async () => {
      const file = path.join(dest, "compute", "default", "gate.config.json");
      const config = JSON.parse(await readFile(file, "utf8"));
      config.page = {};
      await writeFile(file, JSON.stringify(config));
      await expect(checkDeployment(dest)).rejects.toThrow(/exactly the page's media addresses/);
    });
  });

  it("refuses a bundle over the size limit", async () => {
    await bundle();
    await expect(checkDeployment(dest, 100)).rejects.toThrow(/over the 100 limit/);
  });
});

describe("the gate's files", () => {
  // The compute bundle has no node_modules: the gate may import Node's own modules and its own files, nothing else.
  it("import nothing but Node's modules and each other, and are exactly the files the bundle copies", async () => {
    const src = path.resolve(import.meta.dirname, "..", "src");
    const reached = new Set<string>();
    const visit = async (file: string) => {
      if (reached.has(file)) return;
      reached.add(file);
      const text = await readFile(path.join(src, file), "utf8");
      for (const [, specifier = ""] of text.matchAll(/^(?:import|export)[^"']*from\s+["']([^"']+)["']/gm)) {
        if (specifier.startsWith("node:")) continue;
        expect(specifier, `${file} imports ${specifier}`).toMatch(/^\.\.?\//);
        await visit(path.relative(src, path.resolve(path.dirname(path.join(src, file)), specifier)));
      }
    };
    await visit("door/server.ts");
    expect([...reached].map((file) => file.replace(/\.ts$/, ".js")).sort()).toEqual([...gateFiles].sort());
  });
});
