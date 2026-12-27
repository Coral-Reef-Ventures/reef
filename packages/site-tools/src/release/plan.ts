/**
 * The release a product's prod deploy publishes: what to do, decided from what the repository already holds, and the
 * one request that does it. `reef-production-release` reads the repository and sends the request; everything here is
 * pure, so the tests hold every case without GitHub. Lifted from Streamlane (its ADR 0104, amended 2026-10-17 and
 * 2026-11-02 for SL-325) so that Streamlane and Driftline publish with one copy (Driftline DL-29).
 *
 * A published GitHub release is how a repository tells Streamlane it shipped: delivery binds it to the team's
 * release, records what it carries, and remembers its tag. A deploy that only moves a `deployed/` tag tells it
 * nothing, since such a tag never names a release (Streamlane SL-327).
 */

import type { Api } from "./gh.ts";
import { type VersionRule, versionRule } from "./version.ts";

/** A release as GitHub's list-releases answer gives it, the fields read here. */
export type HostRelease = {
  id: number;
  tag: string;
  name: string;
  draft: boolean;
  prerelease: boolean;
};

export type PlanInput = {
  /** The commit the deploy shipped, which `deployed/product/prod` now names. */
  commit: string;
  /** When it shipped; the default version is its date in UTC. */
  now: Date;
  /** The version or tag the product owner asked for when starting the run; empty for the date. */
  requested?: string | undefined;
  /** Whether the repository is private. A public one gets no release from here: the family's working repositories stay private, and a product is published from a repository of its own. */
  isPrivate: boolean;
  releases: readonly HostRelease[];
  /** Every tag in the repository and the commit it names. */
  tags: ReadonlyMap<string, string>;
  /** What may name a release; reef's copy of Streamlane's rule unless the product passes its own. */
  rule?: VersionRule | undefined;
};

export type ProductionReleasePlan =
  | { kind: "skip"; level: "notice" | "warning"; why: string }
  | { kind: "publishDraft"; id: number; tag: string; name: string }
  /** A release made at the commit; with a warning when the run should have published a draft and could not tell which. */
  | { kind: "create"; tag: string; name: string; warning?: string };

/** A tag GitHub and git accept: no spaces or the characters a ref name may not hold. */
const refName = /^[^\s~^:?*[\\]+$/;

/** The default version: the deploy's date in UTC, as `v2026.10.17`. */
export const dateTag = (now: Date): string => `v${now.toISOString().slice(0, 10).replaceAll("-", ".")}`;

/** A release's name: its version, the tag without a leading v. */
const nameOf = (tag: string) => tag.replace(/^v/i, "");

const ruleOf = (input: PlanInput): VersionRule => input.rule ?? versionRule;

const skip = (level: "notice" | "warning", why: string): ProductionReleasePlan => ({ kind: "skip", level, why });

/**
 * The repository's open drafts: what Create GitHub draft… makes from a planned release (Streamlane ADR 0085). A pre-release draft
 * is not one, since publishing it as a release would change what it is.
 */
const openDrafts = (input: PlanInput) => input.releases.filter((release) => release.draft && !release.prerelease);

/** Publishes a draft at the deployed commit, unless its tag already names another commit. */
const publishing = (input: PlanInput, draft: HostRelease): ProductionReleasePlan => {
  const named = input.tags.get(draft.tag);
  if (named !== undefined && named !== input.commit) {
    return skip(
      "warning",
      `The draft ${draft.tag}'s tag already names ${named}, not ${input.commit}: publish it by hand`,
    );
  }
  return { kind: "publishDraft", id: draft.id, tag: draft.tag, name: draft.name || nameOf(draft.tag) };
};

/** A draft whose tag or name is the version asked for, which the deploy publishes rather than make a second release. */
const draftFor = (input: PlanInput, version: string): ProductionReleasePlan | undefined => {
  const { sameVersion } = ruleOf(input);
  const draft = openDrafts(input).find(
    (release) => sameVersion(release.tag, version) || (release.name !== "" && sameVersion(release.name, version)),
  );
  return draft ? publishing(input, draft) : undefined;
};

/** Whether a release, draft or published, or a tag already holds the name. */
const taken = (input: PlanInput, tag: string) =>
  input.tags.has(tag) || input.releases.some((release) => ruleOf(input).sameVersion(release.tag, tag));

const requestedPlan = (input: PlanInput, requested: string): ProductionReleasePlan => {
  const { readsAsVersion, sameVersion } = ruleOf(input);
  // The version rule (Streamlane's RULE-RELEASES-NOT-A-RELEASE): a name that does not read as a version, such as `evidence-records` or a
  // `deployed/` tag, never names a release.
  if (!(refName.test(requested) && readsAsVersion(requested))) {
    return skip("warning", `${requested} cannot name a release: give a version such as 2026.10.17 or 1.0`);
  }
  const draft = draftFor(input, requested);
  if (draft) {
    return draft;
  }
  const tag = /^v/i.test(requested) ? requested : `v${requested}`;
  if (input.releases.some((release) => !release.draft && sameVersion(release.tag, tag))) {
    return skip(
      "warning",
      `A release tagged ${tag} already exists at another commit: start the run with another version`,
    );
  }
  const named = input.tags.get(tag);
  if (named !== undefined && named !== input.commit) {
    return skip("warning", `The tag ${tag} already names ${named}: start the run with another version`);
  }
  return { kind: "create", tag, name: nameOf(tag) };
};

/**
 * With no version asked for (Streamlane ADR 0104, amended 2026-11-02 for SL-325): the repository's one open draft, made from the
 * planned release with Create GitHub draft…, whatever its tag (one that does not read as a version makes no release,
 * SL-546), which then binds to that release by its id. With none,
 * or several, the deploy's date, with a warning that says why no draft was published.
 */
const unnamedPlan = (input: PlanInput): ProductionReleasePlan => {
  const drafts = openDrafts(input);
  if (drafts.length === 1 && drafts[0]) {
    return publishing(input, drafts[0]);
  }
  const warning =
    drafts.length === 0
      ? "Found no GitHub draft to publish, so the release is named for the date: plan the release and make its GitHub draft (Create GitHub draft…) before deploying"
      : `Found ${drafts.length} GitHub drafts (${drafts.map((draft) => draft.tag).join(", ")}), so none was published and the release is named for the date: start the run with a release input naming the draft to publish`;
  return datedPlan(input, warning);
};

const datedPlan = (input: PlanInput, warning: string): ProductionReleasePlan => {
  const base = dateTag(input.now);
  // A second deploy on one day is that day's next release: v2026.10.17, then v2026.10.17.2.
  for (let n = 1; n < 100; n += 1) {
    const tag = n === 1 ? base : `${base}.${n}`;
    if (!taken(input, tag)) {
      return { kind: "create", tag, name: nameOf(tag), warning };
    }
  }
  return skip("warning", `Every release name for ${nameOf(base)} is taken: start the run with a version`);
};

/** What the deploy does about its release. */
export const planProductionRelease = (input: PlanInput): ProductionReleasePlan => {
  if (!input.isPrivate) {
    return skip("warning", "The repository is public, so the prod deploy publishes no release");
  }
  if (!/^[0-9a-f]{40}$/.test(input.commit)) {
    return skip("warning", `${input.commit} is not a full commit`);
  }
  // A published release, not a pre-release, whose tag reads as a version: what delivery takes for a release.
  const shipped = input.releases.find(
    (release) =>
      !(release.draft || release.prerelease) &&
      ruleOf(input).readsAsVersion(release.tag) &&
      input.tags.get(release.tag) === input.commit,
  );
  if (shipped) {
    return skip("notice", `${input.commit} is already released as ${shipped.tag}`);
  }
  const requested = input.requested?.trim() ?? "";
  return requested ? requestedPlan(input, requested) : unnamedPlan(input);
};

/** The one request to GitHub's REST API that carries out a plan that is not a skip. */
export const releaseRequest = (
  plan: Exclude<ProductionReleasePlan, { kind: "skip" }>,
  repository: string,
  commit: string,
  /** The deploy run that shipped it, and its workflow's name; absent when run by hand. */
  run?: { url: string; workflow?: string | undefined },
): { method: "POST" | "PATCH"; path: string; body: Record<string, unknown> } => {
  // Latest, so GitHub's own view agrees with delivery's last tag; never a prerelease, which Streamlane does not take
  // for a release (its RULE-RELEASES-NOT-A-RELEASE), so the planned release would stay planned.
  const published = { target_commitish: commit, draft: false, prerelease: false, make_latest: "true" };
  if (plan.kind === "publishDraft") {
    // The draft keeps its name and notes, which the person who drafted it wrote or the planning tool generated (Streamlane ADR 0085).
    return { method: "PATCH", path: `repos/${repository}/releases/${plan.id}`, body: published };
  }
  return {
    method: "POST",
    path: `repos/${repository}/releases`,
    body: {
      tag_name: plan.tag,
      name: plan.name,
      body: `Deployed to production at ${commit}${run ? ` by ${run.workflow || "its deploy"}: ${run.url}` : ""}.`,
      ...published,
    },
  };
};

type RefObject = { ref: string; object: { type: string; sha: string } };

/**
 * What the plan reads: whether the repository is private, its releases (drafts included, which the deploy's token sees
 * because it can write contents), and every tag with the commit it names, an annotated tag read through to its commit.
 * `api` pages through a list itself.
 */
export const readRepository = (api: Api, repository: string): Pick<PlanInput, "isPrivate" | "releases" | "tags"> => {
  const repo = api(`repos/${repository}`) as { private?: boolean };
  const releases = (api(`repos/${repository}/releases?per_page=100`) as Record<string, unknown>[]).map((release) => ({
    id: Number(release.id),
    tag: String(release.tag_name ?? ""),
    name: String(release.name ?? ""),
    draft: release.draft === true,
    prerelease: release.prerelease === true,
  }));
  const tags = new Map<string, string>();
  for (const ref of api(`repos/${repository}/git/matching-refs/tags/`) as RefObject[]) {
    const tag = ref.ref.replace(/^refs\/tags\//, "");
    const commit =
      ref.object.type === "tag"
        ? (api(`repos/${repository}/git/tags/${ref.object.sha}`) as { object: { sha: string } }).object.sha
        : ref.object.sha;
    tags.set(tag, commit);
  }
  return { isPrivate: repo.private === true, releases, tags };
};
