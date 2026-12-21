import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseGateConfig } from "../src/door/config.ts";
import { createGate, mediaChunkBytes, parseRange } from "../src/door/server.ts";
import { jwksOf, makeKey } from "./door-fixtures.ts";

/**
 * The coming-soon page's media (0.10.0): the video, poster and captions the bundle named, which the gate gives any
 * visitor on an allowed host at fixed addresses, by range, and nothing else of the export.
 */
const door = "https://door.example";
const host = "site.example";
const video = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(1000, 7)]);
const poster = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
/** A video over two chunks long, as a real one is: Amplify refuses an answer over about 1 MiB. */
const long = Buffer.concat([video.subarray(0, 12), Buffer.alloc(2 * mediaChunkBytes + 5000, 9)]);
long.writeUInt32BE(0x01020304, mediaChunkBytes);
const captions = "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n";

const configOf = (page: Record<string, unknown> | undefined) =>
  parseGateConfig({
    version: 1,
    site: "alpha",
    door,
    hosts: [host],
    hostHeader: "host",
    signout: [],
    jwks: jwksOf(makeKey("k1")),
    ...(page && { page }),
  });

let root: string;
const servers: Server[] = [];
let port: number;
let plainPort: number;
let longPort: number;

const listen = async (page: Record<string, unknown> | undefined) => {
  const server = createServer(createGate({ config: configOf(page), site: root, now: () => 1_900_000_000 }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return (server.address() as AddressInfo).port;
};

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "reef-gate-media-"));
  await mkdir(path.join(root, "media"), { recursive: true });
  await writeFile(path.join(root, "index.html"), "<h1>Home</h1>");
  await writeFile(path.join(root, "media", "demo.mp4"), video);
  await writeFile(path.join(root, "media", "demo.jpeg"), poster);
  await writeFile(path.join(root, "media", "demo.vtt"), captions);
  await writeFile(path.join(root, "media", "long.mp4"), long);
  port = await listen({ video: "media/demo.mp4", poster: "media/demo.jpeg", captions: "media/demo.vtt" });
  longPort = await listen({ video: "media/long.mp4" });
  plainPort = await listen(undefined);
});

afterAll(async () => {
  for (const server of servers) server.close();
  await rm(root, { recursive: true, force: true });
});

type Reply = { status: number; headers: IncomingHttpHeaders; body: Buffer };

const send = (method: string, target: string, headers: Record<string, string> = {}, to = port): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: to, method, path: target, headers: { host, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });

describe("parseRange", () => {
  it.each([
    ["bytes=0-99", { start: 0, end: 99 }],
    ["bytes=0-1", { start: 0, end: 1 }],
    ["bytes=500-", { start: 500, end: 999 }],
    ["bytes=900-5000", { start: 900, end: 999 }],
    ["bytes=-100", { start: 900, end: 999 }],
    ["bytes=-5000", { start: 0, end: 999 }],
    [" bytes=10-20 ", { start: 10, end: 20 }],
  ])("reads %s on 1,000 bytes", (header, range) => {
    expect(parseRange(header, 1000)).toEqual(range);
  });

  it.each([["bytes=1000-"], ["bytes=5000-6000"], ["bytes=-0"]])("finds %s unsatisfiable on 1,000 bytes", (header) => {
    expect(parseRange(header, 1000)).toBe("unsatisfiable");
  });

  it.each([[undefined], ["bytes=-"], ["bytes=20-10"], ["bytes=0-1,5-9"], ["items=0-9"], ["bytes=a-b"], ["bytes 0-9"]])(
    "ignores %s, which gets the whole file",
    (header) => {
      expect(parseRange(header, 1000)).toBeUndefined();
    },
  );
});

describe("the page's media", () => {
  it("serves the video whole to a visitor without a session: public for an hour, by range, with the gate's headers", async () => {
    const reply = await send("GET", "/_door/video.mp4");
    expect(reply.status).toBe(200);
    expect(reply.body.equals(video)).toBe(true);
    expect(reply.headers["content-type"]).toBe("video/mp4");
    expect(reply.headers["content-length"]).toBe(String(video.length));
    expect(reply.headers["accept-ranges"]).toBe("bytes");
    expect(reply.headers["cache-control"]).toBe("public, max-age=3600");
    expect(reply.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["x-frame-options"]).toBe("DENY");
    expect(reply.headers["strict-transport-security"]).toMatch(/^max-age=\d+/);
    expect(reply.headers["content-encoding"]).toBeUndefined();
    expect(reply.headers["set-cookie"]).toBeUndefined();
    expect(reply.headers.etag).toMatch(/^"[\w-]{27}"$/);
  });

  it("answers a range with 206 and exactly those bytes, as Safari asks for them", async () => {
    const probe = await send("GET", "/_door/video.mp4", { range: "bytes=0-1" });
    expect(probe.status).toBe(206);
    expect(probe.headers["content-range"]).toBe(`bytes 0-1/${video.length}`);
    expect(probe.headers["content-length"]).toBe("2");
    expect(probe.body.equals(video.subarray(0, 2))).toBe(true);

    const tail = await send("GET", "/_door/video.mp4", { range: "bytes=1000-" });
    expect(tail.status).toBe(206);
    expect(tail.headers["content-range"]).toBe(`bytes 1000-${video.length - 1}/${video.length}`);
    expect(tail.body.equals(video.subarray(1000))).toBe(true);

    const suffix = await send("GET", "/_door/video.mp4", { range: "bytes=-8" });
    expect(suffix.body.equals(video.subarray(-8))).toBe(true);
    expect(suffix.headers["cache-control"]).toBe("public, max-age=3600");
  });

  it("answers a range past the end with 416 and the file's size", async () => {
    const reply = await send("GET", "/_door/video.mp4", { range: `bytes=${video.length}-` });
    expect(reply.status).toBe(416);
    expect(reply.headers["content-range"]).toBe(`bytes */${video.length}`);
    expect(reply.body.length).toBe(0);
    expect(reply.headers["x-robots-tag"]).toBe("noindex, nofollow");
  });

  it("serves the whole file for several ranges, and for an If-Range that names another version", async () => {
    const several = await send("GET", "/_door/video.mp4", { range: "bytes=0-1,4-5" });
    expect(several.status).toBe(200);
    expect(several.body.length).toBe(video.length);
    const { headers } = await send("HEAD", "/_door/video.mp4");
    const stale = await send("GET", "/_door/video.mp4", { range: "bytes=0-1", "if-range": '"0-0"' });
    expect(stale.status).toBe(200);
    const current = await send("GET", "/_door/video.mp4", { range: "bytes=0-1", "if-range": String(headers.etag) });
    expect(current.status).toBe(206);
  });

  it("cuts a range to one chunk, under Amplify's limit, and the browser asks for the rest", async () => {
    expect(mediaChunkBytes).toBeLessThan(1_000_000);
    const first = await send("GET", "/_door/video.mp4", { range: "bytes=0-" }, longPort);
    expect(first.status).toBe(206);
    expect(first.headers["content-range"]).toBe(`bytes 0-${mediaChunkBytes - 1}/${long.length}`);
    expect(first.headers["content-length"]).toBe(String(mediaChunkBytes));
    expect(first.body.equals(long.subarray(0, mediaChunkBytes))).toBe(true);

    const next = await send("GET", "/_door/video.mp4", { range: `bytes=${mediaChunkBytes}-` }, longPort);
    expect(next.status).toBe(206);
    expect(next.headers["content-range"]).toBe(`bytes ${mediaChunkBytes}-${2 * mediaChunkBytes - 1}/${long.length}`);
    expect(next.body.readUInt32BE(0)).toBe(0x01020304);

    const asked = await send("GET", "/_door/video.mp4", { range: `bytes=100-${long.length - 1}` }, longPort);
    expect(asked.headers["content-range"]).toBe(`bytes 100-${mediaChunkBytes + 99}/${long.length}`);
    const last = await send("GET", "/_door/video.mp4", { range: `bytes=${2 * mediaChunkBytes}-` }, longPort);
    expect(last.headers["content-range"]).toBe(`bytes ${2 * mediaChunkBytes}-${long.length - 1}/${long.length}`);
    expect(last.body.length).toBe(long.length - 2 * mediaChunkBytes);
    const suffix = await send("HEAD", "/_door/video.mp4", { range: `bytes=-${long.length}` }, longPort);
    expect(suffix.headers["content-range"]).toBe(`bytes 0-${mediaChunkBytes - 1}/${long.length}`);
    expect(suffix.headers["content-length"]).toBe(String(mediaChunkBytes));
  });

  it("keeps the ETag when the same bytes come back with a new date, so a resumed range is still a range", async () => {
    const before = await send("HEAD", "/_door/video.mp4", {}, longPort);
    const later = new Date(Date.now() + 86_400_000);
    await utimes(path.join(root, "media", "long.mp4"), later, later);
    const after = await send("HEAD", "/_door/video.mp4", {}, longPort);
    expect(after.headers["last-modified"]).not.toBe(before.headers["last-modified"]);
    expect(after.headers.etag).toBe(before.headers.etag);
    const resumed = await send(
      "GET",
      "/_door/video.mp4",
      { range: "bytes=10-19", "if-range": String(before.headers.etag) },
      longPort,
    );
    expect(resumed.status).toBe(206);
  });

  it("answers HEAD with the same headers and no body, for the whole file and for a range", async () => {
    const whole = await send("HEAD", "/_door/video.mp4");
    expect(whole.status).toBe(200);
    expect(whole.headers["content-length"]).toBe(String(video.length));
    expect(whole.body.length).toBe(0);
    const part = await send("HEAD", "/_door/video.mp4", { range: "bytes=0-9" });
    expect(part.status).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 0-9/${video.length}`);
    expect(part.body.length).toBe(0);
  });

  it("serves the poster at its extension (a .jpeg as .jpg) and the captions as WebVTT", async () => {
    const image = await send("GET", "/_door/poster.jpg");
    expect(image.status).toBe(200);
    expect(image.headers["content-type"]).toBe("image/jpeg");
    expect(image.body.equals(poster)).toBe(true);
    expect(image.headers["cache-control"]).toBe("public, max-age=3600");
    const track = await send("GET", "/_door/captions.vtt", { "accept-encoding": "gzip, br" });
    expect(track.status).toBe(200);
    expect(track.headers["content-type"]).toBe("text/vtt; charset=utf-8");
    expect(track.headers["content-encoding"]).toBeUndefined();
    expect(track.body.toString("utf8")).toBe(captions);
    expect((await send("GET", "/_door/poster.jpeg")).status).toBe(404);
    expect((await send("GET", "/_door/poster.png")).status).toBe(404);
  });

  it("serves them only on an allowed host, only by GET or HEAD, and nothing else of the export", async () => {
    expect((await send("GET", "/_door/video.mp4", { host: "evil.example" })).status).toBe(403);
    expect((await send("POST", "/_door/video.mp4")).status).toBe(405);
    expect((await send("GET", "/media/demo.mp4")).status).toBe(401);
    expect((await send("GET", "/_door/media/demo.mp4")).status).toBe(404);
    expect((await send("GET", "/_door/video.mp4/")).status).toBe(404);
    expect((await send("GET", "/_door/../media/demo.mp4")).status).toBe(400);
  });

  it("answers a gate with no video at those addresses with the empty 404 it gave before", async () => {
    for (const target of ["/_door/video.mp4", "/_door/poster.jpg", "/_door/captions.vtt"]) {
      const reply = await send("GET", target, {}, plainPort);
      expect(reply.status).toBe(404);
      expect(reply.body.length).toBe(0);
      expect(reply.headers["cache-control"]).toBe("no-store");
    }
  });

  it("puts the video on the coming-soon page and widens the page's policy only for it", async () => {
    const reply = await send("GET", "/", { "sec-fetch-mode": "navigate", accept: "text/html" });
    expect(reply.status).toBe(401);
    const html = reply.body.toString("utf8");
    expect(html).toContain('<source src="/_door/video.mp4" type="video/mp4">');
    expect(html).toContain('poster="/_door/poster.jpg"');
    expect(html).toContain('<track kind="captions" src="/_door/captions.vtt"');
    expect(reply.headers["content-security-policy"]).toContain("img-src 'self'; media-src 'self'");
    const plain = await send("GET", "/", { "sec-fetch-mode": "navigate", accept: "text/html" }, plainPort);
    expect(plain.body.toString("utf8")).not.toContain("<video");
    expect(plain.headers["content-security-policy"]).not.toMatch(/media-src|img-src/);
  });
});
