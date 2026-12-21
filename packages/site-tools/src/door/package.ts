import { cp, mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { type GateConfigFile, parseGateConfig, type SignoutStop } from "./config.ts";
import {
  extensionOf,
  type MediaKind,
  maxMarkBytes,
  media,
  mediaPath,
  type PageConfigFile,
  type PageImage,
} from "./page.ts";
import { parseJwks } from "./verify.ts";

/**
 * The gate's own files, relative to the package's compiled root, which the bundle carries beside server.mjs. They
 * import Node's modules and each other and nothing else, so the bundle needs no node_modules (a test holds the list
 * against the imports).
 */
export const gateFiles = [
  "serve.js",
  "door/server.js",
  "door/config.js",
  "door/next.js",
  "door/page.js",
  "door/verify.js",
];

/** Amplify takes a deployment of up to 220 MB; the gate refuses one over 200, which leaves room. */
export const maxBundleBytes = 200 * 1024 * 1024;

export type DeployManifest = {
  version: 1;
  routes: { path: string; target: { kind: string; src?: string; cacheControl?: string } }[];
  computeResources: { name: string; runtime: string; entrypoint: string }[];
  framework: { name: string; version: string };
};

export type BundleDoorOptions = {
  /** This site's id at the door. */
  site: string;
  /** The static export to lock: `out` by default. */
  out?: string;
  /** Where Amplify reads the deployment from: `.amplify-hosting`, which is also the only name accepted. */
  dest?: string;
  /** The door's origin. */
  doorUrl: string;
  /** The hosts the gate answers on. */
  hosts: string[];
  /** The door's JWKS: `https:`, or `file:` for a build without the network and for tests. */
  jwksUrl: string;
  /** The sign-out walk, in order. */
  signout?: SignoutStop[];
  hostHeader?: GateConfigFile["hostHeader"];
  /** The coming-soon page: the product's display name, its mark and dark mark as files in the export, its colors. */
  page?: BundlePageOptions;
  /** The compiled package root the gate's files are copied from; this package's own `dist` by default. */
  gateRoot?: string;
  maxBytes?: number;
};

/** What the bin's page flags name. The marks are paths inside the static export, which the bundle inlines. */
export type BundlePageOptions = {
  name?: string | undefined;
  mark?: string | undefined;
  markDark?: string | undefined;
  /** The tab's icon, an .svg or .png inside the export; the mark by default. */
  icon?: string | undefined;
  accent?: string | undefined;
  accentDark?: string | undefined;
  /** An .mp4 inside the export, up to 20 MB, which the page shows and the gate serves at /_door/video.mp4. */
  video?: string | undefined;
  /** The video's poster, a .png, .jpg or .webp inside the export. Only with `video`. */
  poster?: string | undefined;
  /** The video's captions, a .vtt inside the export. Only with `video`. */
  captions?: string | undefined;
};

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Reads a mark from the site's own export, for the coming-soon page to carry inline: an SVG or a PNG, inside the
 * export (a symbolic link out of it is refused), and small. It is shown through `<img>`, where an SVG runs no script.
 */
export const readMark = async (out: string, file: string): Promise<PageImage> => {
  const root = await realpath(out);
  const resolved = await realpath(path.resolve(root, file.replace(/^\/+/, ""))).catch(() => {
    throw new Error(`the mark is not in the static export: ${file}`);
  });
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error(`the mark is outside the static export: ${file}`);
  const bytes = await readFile(resolved);
  if (bytes.length > maxMarkBytes) throw new Error(`the mark is ${bytes.length} bytes, over ${maxMarkBytes}: ${file}`);
  const extension = path.extname(resolved).toLowerCase();
  if (extension === ".png") {
    if (!bytes.subarray(0, 8).equals(pngSignature)) throw new Error(`the mark is not a PNG: ${file}`);
    return { type: "image/png", data: bytes.toString("base64") };
  }
  if (extension === ".svg") {
    if (!/<svg[\s>]/.test(bytes.toString("utf8"))) throw new Error(`the mark is not an SVG: ${file}`);
    return { type: "image/svg+xml", data: bytes.toString("base64") };
  }
  throw new Error(`the mark must be an .svg or a .png: ${file}`);
};

/** A file's own signature: what its first bytes must be for its extension. */
const looksLike = (bytes: Buffer, extension: string): boolean => {
  switch (extension) {
    case ".mp4":
      // An ISO base media file opens with a box whose type is ftyp.
      return bytes.subarray(4, 8).toString("latin1") === "ftyp";
    case ".png":
      return bytes.subarray(0, 8).equals(pngSignature);
    case ".jpg":
    case ".jpeg":
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case ".webp":
      return bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
    case ".vtt":
      return /^(\uFEFF)?WEBVTT([ \t\r\n]|$)/.test(bytes.subarray(0, 16).toString("utf8"));
    default:
      return false;
  }
};

/**
 * Checks one of the page's media in the site's own export, as a mark is checked: inside the export (a symbolic link
 * out of it is refused), of an accepted extension and its signature, and under its size limit. Returns its real path
 * relative to the export's root, `/`-separated, which gate.config.json stores and the gate serves the file from.
 */
export const readMedia = async (out: string, file: string, kind: MediaKind): Promise<string> => {
  const root = await realpath(out);
  const resolved = await realpath(path.resolve(root, file.replace(/^\/+/, ""))).catch(() => {
    throw new Error(`the ${kind} is not in the static export: ${file}`);
  });
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error(`the ${kind} is outside the static export: ${file}`);
  const { extensions, maxBytes } = media[kind];
  const extension = extensionOf(resolved);
  if (!(extensions as readonly string[]).includes(extension)) {
    throw new Error(`the ${kind} must be ${extensions.join(", ")}: ${file}`);
  }
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error(`the ${kind} is not a file: ${file}`);
  if (info.size > maxBytes) throw new Error(`the ${kind} is ${info.size} bytes, over ${maxBytes}: ${file}`);
  const handle = await open(resolved, "r");
  const head = Buffer.alloc(16);
  try {
    await handle.read(head, 0, 16, 0);
  } finally {
    await handle.close();
  }
  if (!looksLike(head, extension)) throw new Error(`the ${kind} is not the ${extension} it is named: ${file}`);
  return path.relative(root, resolved).split(path.sep).join("/");
};

/** The page's configuration from the bin's flags: the marks read from the export, everything else as given. */
const pageFile = async (out: string, options: BundlePageOptions = {}): Promise<PageConfigFile> => {
  if ((options.poster !== undefined || options.captions !== undefined) && options.video === undefined) {
    throw new Error("--poster and --captions are accepted only with --video");
  }
  return {
    ...(options.name !== undefined && { name: options.name }),
    ...(options.mark !== undefined && { mark: await readMark(out, options.mark) }),
    ...(options.markDark !== undefined && { markDark: await readMark(out, options.markDark) }),
    ...(options.icon !== undefined && { icon: await readMark(out, options.icon) }),
    ...(options.accent !== undefined && { accent: options.accent }),
    ...(options.accentDark !== undefined && { accentDark: options.accentDark }),
    ...(options.video !== undefined && { video: await readMedia(out, options.video, "video") }),
    ...(options.poster !== undefined && { poster: await readMedia(out, options.poster, "poster") }),
    ...(options.captions !== undefined && { captions: await readMedia(out, options.captions, "captions") }),
  };
};

const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
const compiledRoot = fileURLToPath(new URL("../", import.meta.url));

const ownVersion = async () =>
  (JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")) as { version: string }).version;

/** Fetches the door's JWKS and checks it is P-256 public keys; a build with no usable key fails here. */
export const fetchJwks = async (jwksUrl: string): Promise<{ keys: unknown[] }> => {
  let url: URL;
  try {
    url = new URL(jwksUrl);
  } catch {
    throw new Error(`the JWKS URL is not a URL: ${jwksUrl}`);
  }
  let text: string;
  if (url.protocol === "file:") {
    text = await readFile(url, "utf8");
  } else if (url.protocol === "https:") {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) }).catch(
      (error: unknown) => {
        // fetch says only "fetch failed"; what went wrong (refused, a certificate, a timeout) is its cause.
        const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
        throw new Error(
          `the JWKS is unreachable at ${jwksUrl}: ${error instanceof Error ? error.message : error}${cause}`,
        );
      },
    );
    if (!response.ok) throw new Error(`the JWKS answered ${response.status} at ${jwksUrl}`);
    text = await response.text();
  } else {
    throw new Error(`the JWKS URL must be https: (or file:): ${jwksUrl}`);
  }
  let jwks: unknown;
  try {
    jwks = JSON.parse(text);
  } catch {
    throw new Error(`the JWKS at ${jwksUrl} is not JSON`);
  }
  parseJwks(jwks);
  return { keys: (jwks as { keys: unknown[] }).keys };
};

const sizeOf = async (target: string): Promise<number> => {
  const info = await stat(target);
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const entry of await readdir(target)) total += await sizeOf(path.join(target, entry));
  return total;
};

/** How long the CDN and the browser may keep the page's media, as the gate's own answers say. */
export const mediaCacheControl = "public, max-age=3600";

/**
 * The page's media as Amplify serves them from static/, ahead of the gate: each public address, and the file in the
 * export it is a copy of. Amplify's compute cannot carry them: it refuses a response over about 1 MiB, and its CDN
 * applies a request's Range to a compute response as though that response began at the file's first byte, so a
 * video is served from static/, where the CDN answers ranges itself.
 */
export const staticMedia = (page: PageConfigFile): { path: string; file: string }[] =>
  (["video", "poster", "captions"] as MediaKind[]).flatMap((kind) => {
    const file = page[kind];
    return file === undefined ? [] : [{ path: mediaPath(kind, file), file }];
  });

/** Every file under `root`, as `/`-joined paths relative to it. */
const filesUnder = async (root: string, prefix = ""): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await filesUnder(root, relative)));
    else found.push(relative);
  }
  return found;
};

/**
 * The static/ directory a deployment may have: none, or exactly the page's media, each at its public address with a
 * Static route of its own, byte for byte the file the gate would serve. Anything else there Amplify would serve around
 * the gate.
 */
const checkStatics = async (dest: string, routes: DeployManifest["routes"]) => {
  const config = parseGateConfig(
    JSON.parse(await readFile(path.join(dest, "compute", "default", "gate.config.json"), "utf8")),
  );
  const allowed = staticMedia(config.page);
  const expected = allowed.map((entry) => entry.path).sort();
  const routed = routes.map((route) => route.path).sort();
  if (JSON.stringify(routed) !== JSON.stringify(expected)) {
    throw new Error("the deployment's static routes must be exactly the page's media addresses");
  }
  for (const route of routes) {
    if (route.target?.kind !== "Static" || route.target.src !== undefined) {
      throw new Error(`the route ${route.path} must be Static, or /* to Compute last`);
    }
  }
  const entries = await readdir(dest);
  const files = entries.includes("static") ? (await filesUnder(path.join(dest, "static"))).sort() : [];
  if (JSON.stringify(files.map((file) => `/${file}`)) !== JSON.stringify(expected)) {
    throw new Error(
      "the deployment has a static/ directory with files other than the page's media, which bypasses the gate",
    );
  }
  for (const entry of allowed) {
    const served = await readFile(path.join(dest, "static", ...entry.path.slice(1).split("/")));
    const source = await readFile(path.join(dest, "compute", "default", "site", ...entry.file.split("/")));
    if (!served.equals(source)) throw new Error(`the deployment's ${entry.path} is not the export's ${entry.file}`);
  }
};

/**
 * Checks a written deployment the way the lock depends on it: its last route `/*` to Compute, and before it only a
 * Static route for each of the page's media, with static/ holding exactly those files and nothing else for Amplify to
 * serve around the gate; the gate's entry point present; and the whole under the size limit. Throws naming the first
 * thing wrong.
 */
export const checkDeployment = async (dest: string, maxBytes = maxBundleBytes): Promise<DeployManifest> => {
  const manifest = JSON.parse(await readFile(path.join(dest, "deploy-manifest.json"), "utf8")) as DeployManifest;
  const routes = manifest.routes ?? [];
  const route = routes.at(-1);
  if (route?.path !== "/*" || route.target?.kind !== "Compute" || route.target.src !== "default") {
    throw new Error("the deployment's last route must be /* to Compute default");
  }
  const [compute, ...moreCompute] = manifest.computeResources ?? [];
  if (moreCompute.length > 0 || compute?.name !== "default" || compute.entrypoint !== "server.mjs") {
    throw new Error("the deployment must have one compute resource, default, entered at server.mjs");
  }
  await stat(path.join(dest, "compute", "default", "server.mjs"));
  await checkStatics(dest, routes.slice(0, -1));
  const size = await sizeOf(dest);
  if (size > maxBytes) throw new Error(`the deployment is ${size} bytes, over the ${maxBytes} limit`);
  return manifest;
};

const entryPoint = (
  version: string,
) => `// Written by reef-door-bundle (@coralreefventures/site-tools ${version}). Do not edit.
// Every request to this site passes through the gate; nothing is served around it.
import { startGate } from "./gate/door/server.js";

await startGate({
  config: new URL("./gate.config.json", import.meta.url),
  site: new URL("./site/", import.meta.url),
  port: Number(process.env.PORT || 3000),
});
`;

/**
 * Writes `.amplify-hosting` for a locked site: the static export under compute/default/site, the gate beside it with
 * its configuration, and a deployment manifest whose last route is `/*` to Compute, so Amplify serves every byte
 * through the gate but the page's media, which static/ carries at their public addresses ahead of it (0.11.0). The JWKS is fetched and checked first, and the result is checked after, so a build that would ship an open
 * or unusable gate fails instead.
 */
export const bundleDoor = async (options: BundleDoorOptions): Promise<DeployManifest> => {
  const out = path.resolve(options.out ?? "out");
  const dest = path.resolve(options.dest ?? ".amplify-hosting");
  if (path.basename(dest) !== ".amplify-hosting") {
    throw new Error(`the deployment directory must be named .amplify-hosting, which Amplify reads: ${dest}`);
  }
  if (!(await stat(out).catch(() => null))?.isDirectory()) throw new Error(`the static export is missing: ${out}`);
  if (out === dest || out.startsWith(`${dest}${path.sep}`) || dest.startsWith(`${out}${path.sep}`)) {
    throw new Error("the static export and the deployment directory must not contain each other");
  }
  const jwks = await fetchJwks(options.jwksUrl);
  const configFile: GateConfigFile = {
    version: 1,
    site: options.site,
    door: options.doorUrl.replace(/\/$/, ""),
    hosts: options.hosts.map((host) => host.trim().toLowerCase()).filter(Boolean),
    hostHeader: options.hostHeader ?? "host",
    signout: options.signout ?? [],
    jwks,
    page: await pageFile(out, options.page),
  };
  const config = parseGateConfig(configFile);
  configFile.door = config.door;

  const gateRoot = options.gateRoot ?? compiledRoot;
  const version = await ownVersion();
  const compute = path.join(dest, "compute", "default");
  await rm(dest, { recursive: true, force: true });
  await mkdir(path.join(compute, "gate"), { recursive: true });
  for (const file of gateFiles) {
    await mkdir(path.dirname(path.join(compute, "gate", file)), { recursive: true });
    await cp(path.join(gateRoot, file), path.join(compute, "gate", file));
  }
  // The gate's files are ES modules named .js, and nothing above them in the bundle says so.
  await writeFile(path.join(compute, "gate", "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  await writeFile(path.join(compute, "server.mjs"), entryPoint(version));
  await writeFile(path.join(compute, "gate.config.json"), `${JSON.stringify(configFile, null, 2)}\n`);
  await cp(out, path.join(compute, "site"), { recursive: true });
  const statics = staticMedia(configFile.page ?? {});
  for (const entry of statics) {
    const target = path.join(dest, "static", ...entry.path.slice(1).split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(compute, "site", ...entry.file.split("/")), target);
  }
  const manifest: DeployManifest = {
    version: 1,
    routes: [
      ...statics.map((entry) => ({ path: entry.path, target: { kind: "Static", cacheControl: mediaCacheControl } })),
      { path: "/*", target: { kind: "Compute", src: "default" } },
    ],
    computeResources: [{ name: "default", runtime: "nodejs24.x", entrypoint: "server.mjs" }],
    framework: { name: "crv-door-gate", version },
  };
  await writeFile(path.join(dest, "deploy-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return checkDeployment(dest, options.maxBytes);
};
