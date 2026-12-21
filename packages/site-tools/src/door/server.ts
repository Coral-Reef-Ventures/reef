import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type RequestListener,
  type Server,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sendFile, staticTarget } from "../serve.ts";
import { type GateConfig, readGateConfig } from "./config.ts";
import { canonicalNext, unsafe } from "./next.ts";
import { comingSoon, extensionOf, type MediaKind, mediaPath, type PageConfig } from "./page.ts";
import { verifyTicket } from "./verify.ts";

// The gate is the one thing in a locked site's compute bundle, and the bundle carries no node_modules, so this file
// and everything it imports use Node's own modules only (a test holds it).

/** The session: the door's JWS itself, for an hour at most. */
export const sessionCookie = "__Host-crv_door";
/** The nonce the gate sets before it sends a visitor to the door, which the ticket must name as `st`. */
export const stateCookie = "__Host-crv_door_state";
export const stateLifetimeSeconds = 600;
/**
 * A marker that this browser has held a session here, so that once the hour is up a page load bounces silently through
 * the door (which issues a fresh ticket while its own sign-in lives) instead of meeting the coming-soon page. It holds
 * no identity and opens nothing: without a valid session it changes only which way a page load is sent to sign in.
 */
export const seenCookie = "__Host-crv_door_seen";
export const seenLifetimeSeconds = 30 * 24 * 60 * 60;

const maxBodyBytes = 16 * 1024;
const encodedUnsafe = /%(5c|[01][0-9a-f]|7f)/i;

/** Every response, whatever its status: none of a locked site may be framed, sniffed or indexed. */
const securityHeaders = {
  "Strict-Transport-Security": "max-age=63072000",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Robots-Tag": "noindex, nofollow",
};

/** What every door cookie is set and cleared with; a `__Host-` cookie must be Secure, Path=/ and name no Domain. */
const attributes = (sameSite: "Lax" | "None") => `Path=/; Secure; HttpOnly; SameSite=${sameSite}`;
const cookie = (name: string, value: string, maxAge: number, sameSite: "Lax" | "None") =>
  `${name}=${value}; Max-Age=${maxAge}; ${attributes(sameSite)}`;
/**
 * A cookie cleared: an empty value and an Expires at the epoch, with the attributes it was set with and no Max-Age.
 * `Max-Age=0` is not enough in Firefox: it takes the expiry as the cookie's creation time plus zero, and makes each
 * creation time unique by moving it a microsecond past the last one it handed out, so a clear that lands in the next
 * millisecond is kept, empty, as a cookie expiring now rather than removed (streamlane #1081). An Expires in the past
 * is before any creation time in every browser. Max-Age would override it, so the clear sends none.
 */
const clear = (name: string, sameSite: "Lax" | "None") =>
  `${name}=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${attributes(sameSite)}`;
const clearSession = clear(sessionCookie, "Lax");
const clearState = clear(stateCookie, "None");
const markSeen = cookie(seenCookie, "1", seenLifetimeSeconds, "Lax");
const clearSeen = clear(seenCookie, "Lax");
/** The three Set-Cookie values sign-out sends, in order: exported for the browser suite's jar test. */
export const signoutCookies: readonly string[] = [clearSession, clearState, clearSeen];

/** One value of a cookie, or undefined when it is absent or sent twice (which a `__Host-` cookie never is). */
export const readCookie = (header: string | undefined, name: string): string | undefined => {
  const values = (header ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${name}=`))
    .map((pair) => pair.slice(name.length + 1));
  return values.length === 1 ? values[0] : undefined;
};

/**
 * Step 1 of every request: the raw path, refused (null) if it holds a backslash, a control character, or a `.` or
 * `..` segment, whether raw or percent-encoded, or does not decode. Otherwise the decoded path.
 */
export const normalizePath = (rawPath: string): string | null => {
  if (!rawPath.startsWith("/") || unsafe(rawPath) || encodedUnsafe.test(rawPath)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (unsafe(decoded)) return null;
  if (decoded.split("/").some((segment) => segment === "." || segment === "..")) return null;
  return decoded;
};

/** The request target as received, split at its first `?`: the raw path, and the query with its `?`. */
export const splitTarget = (target: string): { rawPath: string; rawQuery: string } => {
  const at = target.indexOf("?");
  return at === -1 ? { rawPath: target, rawQuery: "" } : { rawPath: target.slice(0, at), rawQuery: target.slice(at) };
};

/**
 * The most a media answer carries. Amplify Hosting's compute refuses a response over about 1 MiB with a 413 from its
 * CDN (measured on streamlane.app, 2026-12-21: 1,048,528 bytes of body passed and 1,048,576 did not), so a range is cut
 * to this many bytes and the 206 says so in its `Content-Range`. A browser asking `bytes=0-` for a video takes the
 * part it gets and asks for the rest as it plays.
 */
export const mediaChunkBytes = 768 * 1024;

/** One byte range of a file, inclusive at both ends. */
export type ByteRange = { start: number; end: number };

/**
 * A Range header against a file of `size` bytes, as RFC 9110 reads one: `undefined` when there is none to honour (no
 * header, a unit other than bytes, a syntax error, or more than one range, which the gate answers whole rather than
 * as multipart), `"unsatisfiable"` when the one range asked for starts past the end, and the range otherwise, its end
 * clamped to the last byte. `bytes=-n` is the last n bytes.
 */
export const parseRange = (header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined => {
  if (header === undefined) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return undefined;
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return undefined;
  if (first === "") {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) return undefined;
  if (start >= size) return "unsatisfiable";
  return { start, end: last === "" ? size - 1 : Math.min(Number(last), size - 1) };
};

/**
 * The request's range cut to `mediaChunkBytes`, but none when an `If-Range` names a version other than `current` (its
 * ETag or date).
 */
const rangeOf = (request: IncomingMessage, size: number, current: string[]) => {
  const ifRange = request.headers["if-range"];
  if (ifRange !== undefined && !current.includes(String(ifRange))) return undefined;
  const range = parseRange(request.headers.range, size);
  if (range === undefined || range === "unsatisfiable") return range;
  return { start: range.start, end: Math.min(range.end, range.start + mediaChunkBytes - 1) };
};

const mediaTypes: Record<string, string> = {
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".vtt": "text/vtt; charset=utf-8",
};

/** The page's media by the public address each is served at: its file in the export and its type. */
export const mediaRoutes = (page: PageConfig, site: string): Map<string, { file: string; type: string }> => {
  const routes = new Map<string, { file: string; type: string }>();
  for (const kind of ["video", "poster", "captions"] as MediaKind[]) {
    const file = page[kind];
    if (file === undefined) continue;
    routes.set(mediaPath(kind, file), {
      file: path.join(site, ...file.split("/")),
      type: mediaTypes[extensionOf(file)] ?? "application/octet-stream",
    });
  }
  return routes;
};

/** GET, HEAD and POST; the gate answers anything else with 405. */
const isGatedMethod = (method: string | undefined) => method === "GET" || method === "HEAD" || method === "POST";

/**
 * The challenge every 401 carries, as RFC 9110 requires of one. No registered scheme describes a session cookie from a
 * sign-in page, so this is the shape of the Cookie scheme drafted for exactly that (draft-broyer-http-cookie-auth):
 * where the sign-in starts, and the cookie it ends in. Browsers prompt only for the schemes they implement (Basic,
 * Digest, Negotiate, NTLM), so for this one they render the body, which for a page load is the coming-soon page.
 */
export const challenge = (site: string) =>
  `Cookie realm="${site}", form-action="/_door/signin", cookie-name="${sessionCookie}"`;

/** The paths the gate answers itself, with or without a session: robots.txt and its own /_door/ endpoints. */
const isOwnPath = (path: string) => path === "/robots.txt" || path.startsWith("/_door/");

/** Whether a request is a page load, which gets the door, rather than a fetch, which gets a bare 401. */
export const isDocumentRequest = (request: IncomingMessage): boolean => {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const mode = request.headers["sec-fetch-mode"];
  if (mode !== undefined) return mode === "navigate";
  return String(request.headers.accept ?? "").includes("text/html");
};

/**
 * A page load in the window itself: a document request whose `Sec-Fetch-Dest`, when sent, is `document`. Only this
 * may start a sign-in, so an image, a frame or a fetch from another site cannot overwrite a visitor's state cookie.
 */
export const isTopLevelNavigation = (request: IncomingMessage): boolean => {
  if (!isDocumentRequest(request)) return false;
  const dest = request.headers["sec-fetch-dest"];
  return dest === undefined || dest === "document";
};

/**
 * The form body, or null once it passes 16 KB. The rest of an oversized body is read and thrown away rather than the
 * socket destroyed, so the visitor still gets the redirect back to the door; that response closes the connection.
 */
const readBody = (request: IncomingMessage): Promise<string | null> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const collect = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBodyBytes) {
        request.off("data", collect);
        chunks.length = 0;
        request.resume();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    };
    request.on("data", collect);
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });

/** One form field, present exactly once. */
const field = (form: URLSearchParams, name: string): string | undefined => {
  const values = form.getAll(name);
  return values.length === 1 ? values[0] : undefined;
};

export type GateOptions = {
  config: GateConfig;
  /** The static export the gate serves from. */
  site: string;
  /** Seconds since the epoch; the clock by default. */
  now?: () => number;
};

/**
 * The gate: every request to a locked site, in this order. (1) A path with a backslash, a control character or a dot
 * segment, raw or encoded, is a 400; a method other than GET, HEAD or POST is a 405. (2) A host not on the list is a
 * 403. (3) robots.txt disallows everything, and /_door/health answers ok. (4) POST /_door verifies a ticket from the
 * door and sets the session; /_door/signin starts a sign-in at the door. (5) /_door/signout clears the door's cookies and walks
 * a fixed map. (6) A request with a valid session is served from the export. (7) Without one, a page load gets the
 * coming-soon page, a 401 whose sign-in link carries the canonical next (or, from a browser that has had a session
 * here, a silent bounce through the door), and anything else gets an empty 401. (8) An
 * exception is a 500 with nothing in it: the gate fails closed.
 */
export const createGate = ({
  config,
  site,
  now = () => Math.floor(Date.now() / 1000),
}: GateOptions): RequestListener => {
  const empty = (response: ServerResponse, status: number, headers: Record<string, string | string[]> = {}) => {
    response.writeHead(status, { ...securityHeaders, "Cache-Control": "no-store", "Content-Length": "0", ...headers });
    response.end();
  };
  const redirect = (response: ServerResponse, status: number, location: string, cookies: string[] = []) =>
    empty(response, status, { Location: location, ...(cookies.length > 0 && { "Set-Cookie": cookies }) });
  const text = (response: ServerResponse, request: IncomingMessage, body: string) => {
    response.writeHead(200, {
      ...securityHeaders,
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
    });
    response.end(request.method === "HEAD" ? undefined : body);
  };
  const doorSignout = `${config.door}/signout/`;
  const page = comingSoon(config.page, config.door, config.site);
  const unauthorized = challenge(config.site);

  /** Where `then` leads: the next stop's gate, or the door's sign-out page. Never a URL from the query. */
  const signoutTarget = (then: string | null): string => {
    const index = config.signout.findIndex((stop) => stop.id === then);
    const stop = config.signout[index];
    if (!stop) return doorSignout;
    const following = config.signout[index + 1]?.id ?? "door";
    return `https://${stop.host}/_door/signout?then=${following}`;
  };

  const toDoorWithError = (response: ServerResponse, close = false) =>
    empty(response, 303, {
      Location: `${config.door}/?error=ticket`,
      "Set-Cookie": [clearState],
      ...(close && { Connection: "close" }),
    });

  /** Step 4: a ticket the door posted, which becomes the session, or a refusal that sends the visitor back. */
  const acceptTicket = async (request: IncomingMessage, response: ServerResponse, host: string) => {
    if (request.method !== "POST") return empty(response, 405, { Allow: "POST" });
    if (!String(request.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) {
      return toDoorWithError(response);
    }
    const body = await readBody(request);
    if (body === null) return toDoorWithError(response, true);
    const form = new URLSearchParams(body);
    const state = readCookie(request.headers.cookie, stateCookie);
    if (!state) return toDoorWithError(response);
    const ticket = field(form, "ticket");
    const verdict = verifyTicket(ticket, {
      keys: config.keys,
      issuer: config.issuer,
      audience: host,
      now: now(),
      state,
    });
    if (!verdict.ok) return toDoorWithError(response);
    const formNext = canonicalNext(field(form, "next"), host);
    const claimNext = canonicalNext(verdict.claims.next, host);
    if (formNext === null || claimNext === null || formNext !== claimNext) return toDoorWithError(response);
    const maxAge = verdict.claims.exp - now();
    return redirect(response, 303, claimNext, [
      cookie(sessionCookie, ticket ?? "", maxAge, "Lax"),
      clearState,
      markSeen,
    ]);
  };

  /**
   * Step 4's sign-in start, which the coming-soon page's button links to: a fresh state cookie and a 302 to the door,
   * naming this site, this host and where to come back to. `next` is taken from the query only after *Canonical next*;
   * one that fails, or is missing or sent twice, becomes `/`. Only a top-level navigation starts one; anything else
   * gets an empty 401 and no cookie.
   */
  const startSignin = (request: IncomingMessage, response: ServerResponse, rawQuery: string, host: string) => {
    if (!isTopLevelNavigation(request)) return empty(response, 401, { "WWW-Authenticate": unauthorized });
    const asked = new URLSearchParams(rawQuery).getAll("next");
    const next = (asked.length === 1 ? canonicalNext(asked[0], host) : null) ?? "/";
    return toDoor(response, next, host);
  };

  /** A fresh state cookie and a 302 to the door, for an already canonical `next`. */
  const toDoor = (response: ServerResponse, next: string, host: string) => {
    const nonce = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({ site: config.site, host, next, state: nonce });
    return redirect(response, 302, `${config.door}/?${query}`, [
      cookie(stateCookie, nonce, stateLifetimeSeconds, "None"),
    ]);
  };

  /**
   * Step 7: no session. A page load gets the coming-soon page, which is the gate's own and holds none of the site;
   * its sign-in link carries the raw request target after *Canonical next*, or `/`. Anything else is a bare 401.
   * Both are 401, so a request without a session never gets a 2xx with anything of the site's in it, and a probe can
   * tell locked from open by the status alone. A page load from a browser that has held a session here (the seen
   * cookie) is sent straight to the door instead, which renews the session silently while the door's sign-in lives.
   */
  const refuse = (request: IncomingMessage, response: ServerResponse, target: string, host: string) => {
    if (!isDocumentRequest(request)) return empty(response, 401, { "WWW-Authenticate": unauthorized });
    const next = canonicalNext(target, host) ?? "/";
    if (readCookie(request.headers.cookie, seenCookie) === "1" && isTopLevelNavigation(request)) {
      return toDoor(response, next, host);
    }
    const body = page.html(next);
    response.writeHead(401, {
      ...securityHeaders,
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "Content-Security-Policy": page.csp,
      "WWW-Authenticate": unauthorized,
    });
    response.end(request.method === "HEAD" ? undefined : body);
  };

  /** Step 6: the export, as Amplify maps it, private to the browser that holds the session. */
  const serveSite = async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    location: { rawPath: string; rawQuery: string; host: string },
  ) => {
    const found = await staticTarget(site, path);
    if (found.kind === "outside") return empty(response, 400);
    if (found.kind === "directory") {
      const withSlash = canonicalNext(`${location.rawPath}/${location.rawQuery}`, location.host);
      return withSlash === null ? empty(response, 404) : redirect(response, 308, withSlash);
    }
    if (found.kind === "missing") {
      return sendFile(request, response, found.notFound, 404, {
        ...securityHeaders,
        "Cache-Control": "private, no-store",
      });
    }
    const cacheControl = path.startsWith("/_next/static/")
      ? "private, max-age=31536000, immutable"
      : "private, no-store";
    return sendFile(request, response, found.file, 200, { ...securityHeaders, "Cache-Control": cacheControl });
  };

  const media = mediaRoutes(config.page, site);
  const etags = new Map<string, Promise<string>>();

  /**
   * A media file's ETag, from its bytes rather than its date, so that a redeploy of the same video keeps it: a browser
   * resuming with an `If-Range` from before the deploy still gets its range, not the whole file, which Amplify would
   * refuse as too large.
   */
  const etagOf = (file: string, size: number, mtimeMs: number): Promise<string> => {
    const key = `${file}\0${size}\0${mtimeMs}`;
    let etag = etags.get(key);
    if (etag === undefined) {
      etag = new Promise((resolve, reject) => {
        const hash = createHash("sha256");
        createReadStream(file)
          .on("data", (chunk) => hash.update(chunk))
          .on("error", reject)
          .on("end", () => resolve(`"${hash.digest("base64url").slice(0, 27)}"`));
      });
      etags.set(key, etag);
      etag.catch(() => etags.delete(key));
    }
    return etag;
  };

  /**
   * Step 3's media: the coming-soon page's video, poster and captions, the only bytes of the export the gate gives a
   * visitor without a session, and only the files the bundle named. Public for an hour, never compressed, and served
   * by range, which Safari needs to play a video at all: one range is a 206 of at most `mediaChunkBytes`, a range past
   * the end a 416, anything else the whole file. An `If-Range` that names another version gets the whole file.
   */
  const serveMedia = async (
    request: IncomingMessage,
    response: ServerResponse,
    found: { file: string; type: string },
  ) => {
    const info = await stat(found.file).catch(() => null);
    if (!info?.isFile()) return empty(response, 404);
    const size = info.size;
    const etag = await etagOf(found.file, size, info.mtimeMs).catch(() => null);
    if (etag === null) return empty(response, 404);
    const lastModified = info.mtime.toUTCString();
    const headers: OutgoingHttpHeaders = {
      ...securityHeaders,
      "Cache-Control": "public, max-age=3600",
      "Content-Type": found.type,
      "Accept-Ranges": "bytes",
      ETag: etag,
      "Last-Modified": lastModified,
    };
    const range = rangeOf(request, size, [etag, lastModified]);
    if (range === "unsatisfiable") {
      response.writeHead(416, { ...headers, "Content-Range": `bytes */${size}`, "Content-Length": "0" });
      response.end();
      return;
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    const length = size === 0 ? 0 : end - start + 1;
    response.writeHead(range ? 206 : 200, {
      ...headers,
      "Content-Length": String(length),
      ...(range && { "Content-Range": `bytes ${start}-${end}/${size}` }),
    });
    if (request.method === "HEAD" || length === 0) {
      response.end();
      return;
    }
    const body = createReadStream(found.file, { start, end });
    body.on("error", () => response.destroy());
    body.pipe(response);
  };

  /** Steps 3, 4's sign-in start and 5: what the gate answers itself, which holds nothing of the site. */
  const answerOwn = async (
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
    rawQuery: string,
    host: string,
  ) => {
    if (path === "/robots.txt") return text(response, request, "User-agent: *\nDisallow: /\n");
    if (path === "/_door/health") return text(response, request, "ok");
    const found = media.get(path);
    if (found) return serveMedia(request, response, found);
    if (path === "/_door/signin") return startSignin(request, response, rawQuery, host);
    if (path === "/_door/signout") {
      const then = new URLSearchParams(rawQuery).get("then");
      return redirect(response, 303, signoutTarget(then), [...signoutCookies]);
    }
    return empty(response, 404);
  };

  /** The host the request names, lowercased, if it is one this gate answers on. */
  const allowedHost = (request: IncomingMessage): string | undefined => {
    const value = request.headers[config.hostHeader];
    const host = typeof value === "string" ? value.toLowerCase() : "";
    return config.hosts.includes(host) ? host : undefined;
  };

  /** Whether the request carries a session the door issued for this host, still live. */
  const hasSession = (request: IncomingMessage, host: string) => {
    const session = readCookie(request.headers.cookie, sessionCookie);
    return (
      session !== undefined &&
      verifyTicket(session, { keys: config.keys, issuer: config.issuer, audience: host, now: now() }).ok
    );
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const target = request.url ?? "";
    const { rawPath, rawQuery } = splitTarget(target);
    const path = normalizePath(rawPath);
    if (path === null) return empty(response, 400);
    if (!isGatedMethod(request.method)) return empty(response, 405, { Allow: "GET, HEAD, POST" });
    const host = allowedHost(request);
    if (host === undefined) return empty(response, 403);

    if (path === "/_door") return acceptTicket(request, response, host);
    if (request.method === "POST") return empty(response, 405, { Allow: "GET, HEAD" });
    if (isOwnPath(path)) return answerOwn(request, response, path, rawQuery, host);

    if (!hasSession(request, host)) return refuse(request, response, target, host);
    return serveSite(request, response, path, { rawPath, rawQuery, host });
  };

  return (request, response) => {
    handle(request, response).catch((error: unknown) => {
      console.error("gate: request failed", error instanceof Error ? error.name : typeof error);
      if (response.headersSent) {
        response.destroy();
      } else {
        empty(response, 500);
      }
    });
  };
};

export type StartGateOptions = {
  /** gate.config.json. */
  config: string | URL;
  /** The static export. */
  site: string | URL;
  /** 3000 by default, the port Amplify's deployment specification names. */
  port?: number;
};

/** Reads the configuration, refusing to start on a bad one, and listens. The bundle's server.mjs calls this. */
export const startGate = async ({ config, site, port = 3000 }: StartGateOptions): Promise<Server> => {
  const parsed = await readGateConfig(config);
  const root = typeof site === "string" ? site : fileURLToPath(site);
  const server = createServer(createGate({ config: parsed, site: root }));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => resolve());
  });
  console.log(`gate: ${parsed.site} listening on ${port}`);
  return server;
};
