import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ghApi, ghPages, mergePages, parsePages } from "../src/release/gh.ts";

describe("parsePages", () => {
  it("splits gh's paginated output of a list into its pages", () => {
    expect(parsePages('[{"id":1},{"id":2}][{"id":3}]\n')).toEqual([[{ id: 1 }, { id: 2 }], [{ id: 3 }]]);
  });

  it("reads pages gh separates with whitespace or a newline", () => {
    expect(parsePages("[1,2]\n[3]\n  [ ]\n")).toEqual([[1, 2], [3], []]);
  });

  it("reads a single object as the one page", () => {
    expect(parsePages('{"private":true,"name":"product"}')).toEqual([{ private: true, name: "product" }]);
  });

  it("reads object pages one after the other, as a compare's pages come", () => {
    expect(parsePages('{"commits":[{"sha":"a"}]}{"commits":[{"sha":"b"}]}')).toEqual([
      { commits: [{ sha: "a" }] },
      { commits: [{ sha: "b" }] },
    ]);
  });

  it("is not fooled by brackets, braces and escaped quotes inside strings", () => {
    const body = 'A release note with ] and } and [ and { and a \\"quote\\" and a backslash \\\\';
    expect(parsePages(`[{"body":"${body}"}][{"body":"}{"}]`)).toEqual([
      [{ body: 'A release note with ] and } and [ and { and a "quote" and a backslash \\' }],
      [{ body: "}{" }],
    ]);
  });

  it("reads empty output as no pages", () => {
    expect(parsePages("")).toEqual([]);
    expect(parsePages("\n")).toEqual([]);
  });

  it("refuses output that is cut off inside a page", () => {
    expect(() => parsePages('[{"id":1}][{"id":')).toThrow(/ended inside a page/);
    expect(() => parsePages('[{"body":"open]')).toThrow(/ended inside a page/);
  });

  it("refuses output that is not JSON pages, such as an error message", () => {
    expect(() => parsePages("unknown flag: --slurp")).toThrow(/Unexpected u/);
    expect(() => parsePages("[1]]")).toThrow(/Unexpected \]/);
  });
});

describe("mergePages", () => {
  it("flattens a list's pages into one list", () => {
    expect(mergePages([[{ id: 1 }, { id: 2 }], [{ id: 3 }]])).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  });

  it("returns a single object as it is", () => {
    expect(mergePages([{ private: true }])).toEqual({ private: true });
  });

  it("returns an empty list for a list with no items", () => {
    expect(mergePages([[]])).toEqual([]);
  });
});

describe("ghPages", () => {
  /** A stand-in for gh that refuses --slurp as gh 2.45 does, and prints the second page only when asked to --paginate. */
  const fakeGh = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gh-pages-"));
    const file = path.join(dir, "gh");
    writeFileSync(
      file,
      [
        "#!/bin/sh",
        'for arg in "$@"; do',
        '  if [ "$arg" = "--slurp" ]; then echo "unknown flag: --slurp" >&2; exit 1; fi',
        '  if [ "$arg" = "--paginate" ]; then paginate=1; fi',
        "done",
        `printf '[{"id":1}]\\n'`,
        `if [ -n "$paginate" ]; then printf '[{"id":2}]\\n'; fi`,
      ].join("\n"),
    );
    chmodSync(file, 0o755);
    return file;
  };

  it("reads every page with --paginate and without --slurp, so an older gh can run it", () => {
    const gh = fakeGh();
    expect(mergePages(ghPages("repos/o/r/releases?per_page=100", gh))).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("throws when gh fails", () => {
    expect(() => ghPages("repos/o/r", "false")).toThrow("gh api GET repos/o/r failed");
  });
});

describe("ghApi", () => {
  /** A stand-in for gh that echoes what it was asked: the arguments, and stdin for a write. */
  const echoGh = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gh-api-"));
    const file = path.join(dir, "gh");
    writeFileSync(
      file,
      [
        "#!/bin/sh",
        'case " $* " in',
        `  *" --input - "*) body=$(cat); printf '{"args":"%s","body":%s}' "$*" "$body" ;;`,
        `  *) printf '[{"page":1}]\n[{"page":2}]\n' ;;`,
        "esac",
      ].join("\n"),
    );
    chmodSync(file, 0o755);
    return file;
  };

  it("reads a GET's pages as one list", () => {
    expect(ghApi(echoGh())("repos/o/r/releases")).toEqual([{ page: 1 }, { page: 2 }]);
  });

  it("sends a write's body as JSON on stdin, with its method", () => {
    expect(ghApi(echoGh())("repos/o/r/releases", { method: "POST", body: { tag_name: "v1" } })).toEqual({
      args: "api repos/o/r/releases -X POST --input -",
      body: { tag_name: "v1" },
    });
  });

  it("throws when a write fails", () => {
    expect(() => ghApi("false")("repos/o/r/releases", { method: "POST", body: {} })).toThrow(
      "gh api POST repos/o/r/releases failed",
    );
  });
});
