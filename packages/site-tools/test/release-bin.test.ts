import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

const bin = path.join(import.meta.dirname, "../src/bin/reef-production-release.ts");
const shipped = "a".repeat(40);

/**
 * A stand-in for gh that answers the reads for a private repository with no releases and logs every call, failing any
 * write, so a dry run that wrote would fail.
 */
const fakeGh = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "reef-release-bin-"));
  const log = path.join(dir, "calls.log");
  writeFileSync(
    path.join(dir, "gh"),
    [
      "#!/bin/sh",
      `echo "$*" >> "${log}"`,
      'case "$*" in',
      '  *"-X GET repos/o/r --paginate"*) echo \'{"private":true}\' ;;',
      "  *releases*--paginate*) echo '[]' ;;",
      "  *matching-refs*--paginate*) echo '[]' ;;",
      "  *) exit 1 ;;",
      "esac",
    ].join("\n"),
  );
  chmodSync(path.join(dir, "gh"), 0o755);
  return { dir, log };
};

const run = (args: string[], env: Record<string, string>) =>
  execFileSync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ...env,
      GITHUB_REPOSITORY: env.GITHUB_REPOSITORY ?? "",
      GITHUB_RUN_ID: env.GITHUB_RUN_ID ?? "",
    },
  });

describe("reef-production-release", () => {
  it("prints its usage", () => {
    expect(run(["--help"], {})).toMatch(/^reef-production-release <commit> /);
  });

  it("says, on a dry run, the release it would make, naming the run and its workflow, and writes nothing", () => {
    const gh = fakeGh();
    const output = run([shipped, "--dry-run"], {
      PATH: `${gh.dir}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "9",
      GITHUB_WORKFLOW: "Deploy product",
    });
    expect(output).toContain("::warning::Found no GitHub draft");
    expect(output).toMatch(/Would POST repos\/o\/r\/releases: /);
    expect(output).toContain(`"target_commitish":"${shipped}"`);
    expect(output).toContain('"prerelease":false');
    expect(output).toContain("by Deploy product: https://github.com/o/r/actions/runs/9.");
    expect(readFileSync(gh.log, "utf8").split("\n").filter(Boolean)).toHaveLength(3);
  });

  it("refuses to run without a repository, since it names no product's", () => {
    expect(() => run([shipped, "--dry-run"], {})).toThrow(/--repository <owner\/name> or GITHUB_REPOSITORY/);
  });
});
