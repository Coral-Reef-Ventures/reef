import type { AttributeValue } from "@aws-sdk/client-dynamodb";

import { organizationFrom, personFrom, termsFrom } from "./dynamo-store";
import type { Organization, OrganizationPerson, OrganizationTerms } from "./organization";

/** The `source` of every event the family's organizations publish on their bus. */
export const eventSource = "family.organizations";

/** Each table's events' `detail-type`. */
export const detailTypes = {
  organization: "Organization changed",
  person: "Organization person changed",
  terms: "Organization terms changed",
} as const;

/**
 * One change to the family's organizations, as a product applies it to its own copy. `removed` is true when the row
 * was deleted, and the row is then the one that was.
 */
export type OrganizationChange =
  | { kind: "organization"; removed: boolean; organization: Organization }
  | { kind: "person"; removed: boolean; person: OrganizationPerson }
  | { kind: "terms"; removed: boolean; terms: OrganizationTerms };

/** A table's stream record, as the bus carries it in an event's `detail`. */
type StreamRecord = {
  eventName?: string;
  dynamodb?: {
    // biome-ignore lint/style/useNamingConvention: DynamoDB's stream record format
    NewImage?: Record<string, AttributeValue>;
    // biome-ignore lint/style/useNamingConvention: DynamoDB's stream record format
    OldImage?: Record<string, AttributeValue>;
  };
};

/** An event from the bus, as a product's function receives it through its rule. */
export type OrganizationEvent = { source?: string; "detail-type"?: string; detail?: StreamRecord };

/**
 * The change an event from the family's bus carries, or undefined for one that is not the family organizations' (a
 * product's rule should not send those, but a function should not trust its rule).
 */
export const changeFrom = (event: OrganizationEvent): OrganizationChange | undefined => {
  if (event.source !== eventSource) {
    return;
  }
  const removed = event.detail?.eventName === "REMOVE";
  const image = removed ? event.detail?.dynamodb?.OldImage : event.detail?.dynamodb?.NewImage;
  if (!image) {
    return;
  }
  switch (event["detail-type"]) {
    case detailTypes.organization:
      return { kind: "organization", removed, organization: organizationFrom(image) };
    case detailTypes.person:
      return { kind: "person", removed, person: personFrom(image) };
    case detailTypes.terms:
      return { kind: "terms", removed, terms: termsFrom(image) };
    default:
      return;
  }
};
