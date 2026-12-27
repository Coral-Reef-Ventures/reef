/**
 * GitHub's REST API through the `gh` CLI, as a deploy step calls it with the run's `GH_TOKEN`.
 *
 * A GET reads every page through `gh api --paginate`, without `--slurp`: `--slurp` came in gh 2.48, and Ubuntu 24.04's
 * gh (2.45), which the family's self-hosted runners install, refuses it. Streamlane's "Publish the production release"
 * failed on it in every prod deploy from 2026-12-18 (Streamlane SL-1422). Without `--slurp`, gh prints each page's JSON
 * one after the other (`[…][…]`, or `{…}{…}`), so this splits that output into its pages itself, whatever gh's version.
 */
import { spawnSync } from "node:child_process";

/** Where the string that opens at `start` (a quote) closes: the index of its closing quote. */
const endOfString = (output: string, start: number): number => {
  for (let i = start + 1; i < output.length; i++) {
    if (output[i] === "\\") {
      i++;
    } else if (output[i] === '"') {
      return i;
    }
  }
  throw new Error("gh's output ended inside a page");
};

/** Where the array or object that opens at `start` closes: the index of its closing bracket or brace. */
const endOfPage = (output: string, start: number): number => {
  let depth = 0;
  for (let i = start; i < output.length; i++) {
    const char = output[i];
    if (char === '"') {
      i = endOfString(output, i);
    } else if (char === "[" || char === "{") {
      depth++;
    } else if ((char === "]" || char === "}") && --depth === 0) {
      return i;
    }
  }
  throw new Error("gh's output ended inside a page");
};

/** Splits concatenated JSON documents, such as gh's paginated output, into the values they hold, in order. */
export const parsePages = (output: string): unknown[] => {
  const pages: unknown[] = [];
  for (let i = 0; i < output.length; i++) {
    const char = output[i];
    if (char === "[" || char === "{") {
      const end = endOfPage(output, i);
      pages.push(JSON.parse(output.slice(i, end + 1)));
      i = end;
    } else if (char !== undefined && !/\s/.test(char)) {
      throw new Error(`Unexpected ${char} at ${i} in gh's output: each page is a JSON array or object`);
    }
  }
  return pages;
};

/** One value from a GET's pages: a list's pages flattened into one list, a single object as it is. */
export const mergePages = (pages: unknown[]): unknown =>
  pages.length === 1 && !Array.isArray(pages[0]) ? pages[0] : pages.flat();

/** GETs every page of `path` with `gh api --paginate`, as the list of pages; throws when gh fails. */
export const ghPages = (path: string, gh = "gh"): unknown[] => {
  const done = spawnSync(gh, ["api", "-X", "GET", path, "--paginate"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 256 * 1024 * 1024,
  });
  if (done.status !== 0) {
    throw new Error(`gh api GET ${path} failed`);
  }
  return parsePages(done.stdout);
};

/** GitHub's REST API as the release reads and writes it: a path and an optional request, answering parsed JSON. */
export type Api = (path: string, request?: { method: string; body: unknown }) => unknown;

/** The API through `gh`: a GET reads every page and merges them, a write sends its body as JSON on stdin. */
export const ghApi =
  (gh = "gh"): Api =>
  (path, request) => {
    if (!request) {
      return mergePages(ghPages(path, gh));
    }
    const done = spawnSync(gh, ["api", path, "-X", request.method, "--input", "-"], {
      encoding: "utf8",
      input: JSON.stringify(request.body),
      stdio: ["pipe", "pipe", "inherit"],
    });
    if (done.status !== 0) {
      throw new Error(`gh api ${request.method} ${path} failed`);
    }
    return JSON.parse(done.stdout) as unknown;
  };
