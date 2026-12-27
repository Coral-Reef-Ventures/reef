#!/usr/bin/env node
import { parseArgs } from "node:util";

import { ghApi } from "../release/gh.ts";
import { planProductionRelease, readRepository, releaseRequest } from "../release/plan.ts";

/**
 * reef-production-release <commit> [--release <version>] [--repository <owner/name>] [--dry-run]
 *
 * Publishes the GitHub release for a prod deploy, at the commit it shipped. A product's deploy calls it last, after it
 * has recorded what prod runs, in a step that cannot fail the deploy; run it by hand with --dry-run to see what it
 * would do. With no version it publishes the repository's one open draft at the commit, whatever its tag; with no
 * draft, or several, the release is the deploy's date in UTC (`v2026.10.17`, a second that day `v2026.10.17.2`), with a
 * warning. With a version, a draft with that tag or name is published, else a release is made with it. It is never a
 * pre-release. Nothing is made for a commit already released, or in a public repository.
 *
 * It reads and writes with `gh` (GH_TOKEN), and the repository is --repository or GITHUB_REPOSITORY. In a run,
 * GITHUB_RUN_ID and GITHUB_WORKFLOW name the run in the release's notes. It prints GitHub's workflow commands
 * (`::notice::`, `::warning::`) and exits 1 only when it could not read or write.
 */
const usage = "reef-production-release <commit> [--release <version>] [--repository <owner/name>] [--dry-run]";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    release: { type: "string" },
    repository: { type: "string" },
    "dry-run": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(usage);
  process.exit(0);
}

const commit = positionals[0] ?? "";
const repository = values.repository || process.env.GITHUB_REPOSITORY || "";
if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
  console.error(`Give the repository as --repository <owner/name> or GITHUB_REPOSITORY.\n${usage}`);
  process.exit(2);
}
const run = process.env.GITHUB_RUN_ID
  ? {
      url: `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}`,
      workflow: process.env.GITHUB_WORKFLOW,
    }
  : undefined;

const api = ghApi();
const plan = planProductionRelease({
  commit,
  now: new Date(),
  requested: values.release,
  ...readRepository(api, repository),
});

if (plan.kind === "skip") {
  console.log(`::${plan.level}::No production release: ${plan.why}`);
} else {
  if (plan.kind === "create" && plan.warning) {
    console.log(`::warning::${plan.warning}`);
  }
  const request = releaseRequest(plan, repository, commit, run);
  if (values["dry-run"]) {
    console.log(`Would ${request.method} ${request.path}: ${JSON.stringify(request.body)}`);
  } else {
    const made = api(request.path, request) as { html_url?: string; tag_name?: string };
    const what = plan.kind === "publishDraft" ? "Published the draft" : "Published the release";
    console.log(`::notice::${what} ${made.tag_name ?? plan.tag} at ${commit}: ${made.html_url ?? ""}`);
  }
}
