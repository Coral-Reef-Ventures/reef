import { describe, expect, it } from "vitest";

import type { Api } from "../src/release/gh.ts";
import {
  dateTag,
  type HostRelease,
  type PlanInput,
  planProductionRelease,
  readRepository,
  releaseRequest,
} from "../src/release/plan.ts";
import { readsAsVersion, sameVersion } from "../src/release/version.ts";

const shipped = "a".repeat(40);
const earlier = "b".repeat(40);
const now = new Date("2026-10-17T23:30:00Z");
const evidence: HostRelease = {
  id: 1,
  tag: "evidence-records",
  name: "Browser run records",
  draft: false,
  prerelease: true,
};

/** A product's repository as Streamlane's was on 2026-10-17: private, the evidence release, and the deployed tags. */
const input = (overrides: Partial<PlanInput> = {}): PlanInput => ({
  commit: shipped,
  now,
  isPrivate: true,
  releases: [evidence],
  tags: new Map([
    ["evidence-records", earlier],
    ["deployed/product/prod", shipped],
    ["deployed/product/staging", shipped],
  ]),
  ...overrides,
});

describe("the release a prod deploy publishes (Streamlane ADR 0104, amended 2026-10-17)", () => {
  it("is named for the deploy's date in UTC, and the evidence release and deployed tags are not releases", () => {
    expect(dateTag(new Date("2026-10-18T00:05:00Z"))).toBe("v2026.10.18");
    expect(planProductionRelease(input())).toMatchObject({ kind: "create", tag: "v2026.10.17", name: "2026.10.17" });
  });

  it("makes a second deploy on one day that day's next release", () => {
    const first: HostRelease = { id: 2, tag: "v2026.10.17", name: "2026.10.17", draft: false, prerelease: false };
    const tags = new Map([...input().tags, ["v2026.10.17", earlier]]);
    expect(planProductionRelease(input({ releases: [evidence, first], tags }))).toMatchObject({
      kind: "create",
      tag: "v2026.10.17.2",
    });
  });

  it("makes nothing for a commit already released, as when prod is run again at it", () => {
    const first: HostRelease = { id: 2, tag: "v2026.10.16", name: "2026.10.16", draft: false, prerelease: false };
    const tags = new Map([...input().tags, ["v2026.10.16", shipped]]);
    expect(planProductionRelease(input({ releases: [evidence, first], tags, requested: "1.0" }))).toEqual({
      kind: "skip",
      level: "notice",
      why: `${shipped} is already released as v2026.10.16`,
    });
    // The evidence release's tag naming the commit is not a release of it.
    const evidenceHere = new Map([...input().tags, ["evidence-records", shipped]]);
    expect(planProductionRelease(input({ tags: evidenceHere }))).toMatchObject({ kind: "create" });
  });

  it("makes nothing in a public repository: the family's working repositories stay private", () => {
    expect(planProductionRelease(input({ isPrivate: false }))).toMatchObject({ kind: "skip", level: "warning" });
  });

  it("tags the version the product owner asked for, with the v delivery's drafts use", () => {
    expect(planProductionRelease(input({ requested: " 1.0 " }))).toEqual({ kind: "create", tag: "v1.0", name: "1.0" });
    expect(planProductionRelease(input({ requested: "v1.0" }))).toEqual({ kind: "create", tag: "v1.0", name: "1.0" });
  });

  it("publishes the draft Create GitHub draft… made for that version, at the deployed commit, rather than a second release", () => {
    const draft: HostRelease = { id: 7, tag: "v1.0", name: "1.0", draft: true, prerelease: false };
    expect(planProductionRelease(input({ releases: [evidence, draft], requested: "1.0" }))).toEqual({
      kind: "publishDraft",
      id: 7,
      tag: "v1.0",
      name: "1.0",
    });
    const dated: HostRelease = { id: 8, tag: "v2026.10.17", name: "", draft: true, prerelease: false };
    expect(planProductionRelease(input({ releases: [evidence, dated] }))).toEqual({
      kind: "publishDraft",
      id: 8,
      tag: "v2026.10.17",
      name: "2026.10.17",
    });
  });

  it("publishes the repository's one open draft whatever its tag, and with none or several makes the dated release with a warning (SL-325)", () => {
    // The planned release v1.4, drafted with Create GitHub draft…: published at the commit, under its own tag.
    const planned: HostRelease = { id: 9, tag: "v1.4", name: "1.4", draft: true, prerelease: false };
    expect(planProductionRelease(input({ releases: [evidence, planned] }))).toEqual({
      kind: "publishDraft",
      id: 9,
      tag: "v1.4",
      name: "1.4",
    });
    // No draft: the dated release, and the run says why.
    const none = planProductionRelease(input());
    expect(none).toMatchObject({ kind: "create", tag: "v2026.10.17" });
    expect(none.kind === "create" && none.warning).toContain("Found no GitHub draft");
    // Several: none is published, the dated release is made, and the warning names the drafts and the input to give.
    const other: HostRelease = { id: 10, tag: "v1.5", name: "1.5", draft: true, prerelease: false };
    const several = planProductionRelease(input({ releases: [evidence, planned, other] }));
    expect(several).toMatchObject({ kind: "create", tag: "v2026.10.17" });
    expect(several.kind === "create" && several.warning).toContain("Found 2 GitHub drafts (v1.4, v1.5)");
    expect(several.kind === "create" && several.warning).toContain("release input naming the draft");
    // The input names one of them, by its tag or its name, with or without the v.
    for (const requested of ["1.5", "v1.5", "V1.5"]) {
      expect(planProductionRelease(input({ releases: [evidence, planned, other], requested }))).toMatchObject({
        kind: "publishDraft",
        id: 10,
      });
    }
    const renamed: HostRelease = { id: 11, tag: "v2026.11.02", name: "1.6", draft: true, prerelease: false };
    expect(planProductionRelease(input({ releases: [evidence, planned, renamed], requested: "1.6" }))).toMatchObject({
      kind: "publishDraft",
      id: 11,
      tag: "v2026.11.02",
    });
    // A pre-release draft is not one to publish.
    const pre: HostRelease = { id: 12, tag: "v1.7-rc", name: "", draft: true, prerelease: true };
    expect(planProductionRelease(input({ releases: [evidence, pre] }))).toMatchObject({ kind: "create" });
    // The only draft's tag already names another commit: it is left for a person, as before.
    const tags = new Map([...input().tags, ["v1.4", earlier]]);
    expect(planProductionRelease(input({ releases: [evidence, planned], tags }))).toMatchObject({
      kind: "skip",
      level: "warning",
    });
  });

  it("refuses, with a warning and nothing made, a version whose tag or release already names another commit", () => {
    const old: HostRelease = { id: 3, tag: "v1.0", name: "1.0", draft: false, prerelease: false };
    const tags = new Map([...input().tags, ["v1.0", earlier]]);
    expect(planProductionRelease(input({ releases: [evidence, old], tags, requested: "1.0" }))).toMatchObject({
      kind: "skip",
      level: "warning",
    });
    expect(planProductionRelease(input({ tags, requested: "1.0" }))).toMatchObject({ kind: "skip", level: "warning" });
    const draft: HostRelease = { id: 7, tag: "v1.0", name: "1.0", draft: true, prerelease: false };
    expect(planProductionRelease(input({ releases: [evidence, draft], tags, requested: "1.0" }))).toMatchObject({
      kind: "skip",
      level: "warning",
    });
  });

  it("refuses a version that is not a tag, or names the evidence release or a deployed tag", () => {
    for (const requested of ["1 0", "evidence-records", "deployed/product/prod", "a:b"]) {
      expect(planProductionRelease(input({ requested }))).toMatchObject({ kind: "skip", level: "warning" });
    }
  });
});

describe("the request that publishes it, as GitHub's REST API takes it", () => {
  const run = { url: "https://github.com/o/r/actions/runs/9", workflow: "Deploy product" };

  it("creates a published, latest, non-prerelease release at the deployed commit", () => {
    expect(releaseRequest({ kind: "create", tag: "v2026.10.17", name: "2026.10.17" }, "o/r", shipped, run)).toEqual({
      method: "POST",
      path: "repos/o/r/releases",
      body: {
        tag_name: "v2026.10.17",
        name: "2026.10.17",
        body: `Deployed to production at ${shipped} by Deploy product: ${run.url}.`,
        target_commitish: shipped,
        draft: false,
        prerelease: false,
        make_latest: "true",
      },
    });
  });

  it("names no run when run by hand, and the deploy when its workflow has no name", () => {
    const made = (r?: { url: string; workflow?: string }) =>
      releaseRequest({ kind: "create", tag: "v1", name: "1" }, "o/r", shipped, r).body.body;
    expect(made()).toBe(`Deployed to production at ${shipped}.`);
    expect(made({ url: run.url })).toBe(`Deployed to production at ${shipped} by its deploy: ${run.url}.`);
  });

  it("publishes a draft at the deployed commit and leaves its tag, name and notes as they were", () => {
    expect(releaseRequest({ kind: "publishDraft", id: 7, tag: "v1.0", name: "1.0" }, "o/r", shipped)).toEqual({
      method: "PATCH",
      path: "repos/o/r/releases/7",
      body: { target_commitish: shipped, draft: false, prerelease: false, make_latest: "true" },
    });
  });
});

describe("what it reads from the repository", () => {
  it("reads drafts and prereleases, and an annotated tag through to its commit", () => {
    const calls: string[] = [];
    const answers: Record<string, unknown> = {
      "repos/o/r": { private: true },
      "repos/o/r/releases?per_page=100": [
        { id: 1, tag_name: "evidence-records", name: "Browser run records", draft: false, prerelease: true },
        { id: 7, tag_name: "v1.0", name: null, draft: true, prerelease: false },
      ],
      "repos/o/r/git/matching-refs/tags/": [
        { ref: "refs/tags/deployed/product/prod", object: { type: "commit", sha: shipped } },
        { ref: "refs/tags/v0.9", object: { type: "tag", sha: "c".repeat(40) } },
      ],
      [`repos/o/r/git/tags/${"c".repeat(40)}`]: { object: { sha: earlier, type: "commit" } },
    };
    const api: Api = (p, request) => {
      expect(request).toBeUndefined();
      calls.push(p);
      return answers[p];
    };
    expect(readRepository(api, "o/r")).toEqual({
      isPrivate: true,
      releases: [
        { id: 1, tag: "evidence-records", name: "Browser run records", draft: false, prerelease: true },
        { id: 7, tag: "v1.0", name: "", draft: true, prerelease: false },
      ],
      tags: new Map([
        ["deployed/product/prod", shipped],
        ["v0.9", earlier],
      ]),
    });
    expect(calls).toHaveLength(4);
  });
});

describe("the version rule it asks", () => {
  it("is Streamlane's: an optional v, then a digit, compared without case or the v (SL-327, SL-325)", () => {
    for (const tag of ["v2026.10.19", "1.4", "V2.0.1"]) {
      expect(readsAsVersion(tag)).toBe(true);
    }
    for (const tag of ["cli-v1.0.0", "evidence-records", "deployed/product/dev", "latest"]) {
      expect(readsAsVersion(tag)).toBe(false);
    }
    expect(sameVersion("v2.4", " V2.4 ")).toBe(true);
    expect(sameVersion("2.4", "2.5")).toBe(false);
  });

  it("can be the product's own, so delivery and the deploy never disagree", () => {
    // A rule that takes only calendar versions refuses 1.0, which the default would tag.
    const calendar = { readsAsVersion: (tag: string) => /^v?\d{4}\./.test(tag), sameVersion };
    expect(planProductionRelease(input({ requested: "1.0", rule: calendar }))).toMatchObject({
      kind: "skip",
      level: "warning",
    });
    expect(planProductionRelease(input({ requested: "2026.12.26", rule: calendar }))).toMatchObject({
      kind: "create",
      tag: "v2026.12.26",
    });
    // A release whose tag the rule does not take is not one the commit already has.
    const old: HostRelease = { id: 2, tag: "v1.0", name: "1.0", draft: false, prerelease: false };
    const tags = new Map([...input().tags, ["v1.0", shipped]]);
    expect(planProductionRelease(input({ releases: [evidence, old], tags }))).toMatchObject({ kind: "skip" });
    expect(planProductionRelease(input({ releases: [evidence, old], tags, rule: calendar }))).toMatchObject({
      kind: "create",
    });
  });
});
