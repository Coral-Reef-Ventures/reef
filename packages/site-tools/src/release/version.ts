/**
 * What may name a release, as the family's delivery reads one (Streamlane's RULE-RELEASES-NOT-A-RELEASE, SL-327, and
 * RULE-RELEASES-ONE-VERSION, SL-325). Streamlane's core owns the rule; this is a copy, because nothing here imports a
 * product. A product that holds the rule itself passes its own to `planProductionRelease`, so delivery and the deploy
 * never disagree about it.
 */

/** The two questions the release plan asks of a name. */
export type VersionRule = {
  /** Whether a tag's name reads as a version: an optional `v` or `V`, then a digit (v2026.10.19, 1.4, V2.0.1). */
  readsAsVersion: (tag: string) => boolean;
  /** Whether two versions or tags name the same release (2.4, v2.4, V2.4). */
  sameVersion: (a: string, b: string) => boolean;
};

const versionShape = /^[vV]?\d/;

/** Trimmed, without a leading `v` or `V`, and without case. */
const versionKey = (version: string): string => version.trim().replace(/^v/i, "").toLowerCase();

/** Whether a tag's name reads as a version; `cli-v1.0.0`, `evidence-records`, `deployed/product/dev` and `latest` do not. */
export const readsAsVersion = (tag: string): boolean => versionShape.test(tag);

/** Whether two versions or tags name the same release, compared without case or a leading v. */
export const sameVersion = (a: string, b: string): boolean => versionKey(a) === versionKey(b);

/** The rule as Streamlane's core states it on 2026-12-26. */
export const versionRule: VersionRule = { readsAsVersion, sameVersion };
