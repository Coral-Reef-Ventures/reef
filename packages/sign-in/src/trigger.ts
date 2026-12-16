import type { PreTokenGenerationV2TriggerEvent } from "aws-lambda";

import { type PersonStore, type ResolveOptions, resolvePerson, userPoolIssuer } from "./person";

/** The claim a token carries its person in, unless the configuration names another. */
export const personClaim = "person_id";

export type PreTokenConfig = ResolveOptions & {
  /** Where people and their sign-ins are kept. */
  store: PersonStore;
  /** The claim to add; `person_id` by default. */
  claim?: string;
};

/**
 * A user pool's pre-token-generation trigger (event version 2): finds or makes the person the signing-in user is and
 * adds their id to the ID token and the access token, so nothing that reads a token has to look the person up. It runs
 * at every sign-in and refresh. A failure refuses the sign-in, which is the safe way to fail: a token without a person
 * would be one nothing can attribute.
 */
export const createPreTokenHandler =
  (config: PreTokenConfig) =>
  async (event: PreTokenGenerationV2TriggerEvent): Promise<PreTokenGenerationV2TriggerEvent> => {
    const attributes = event.request.userAttributes;
    const subject = attributes.sub;
    if (!subject) {
      throw new Error("The sign-in has no subject");
    }
    const email = attributes.email;
    const personId = await resolvePerson(
      {
        issuer: userPoolIssuer(event.region, event.userPoolId),
        subject,
        ...(email && { email }),
        emailVerified: attributes.email_verified === "true",
      },
      config.store,
      config,
    );
    const claims = { [config.claim ?? personClaim]: personId };
    const details = event.response.claimsAndScopeOverrideDetails ?? {};
    event.response.claimsAndScopeOverrideDetails = {
      ...details,
      idTokenGeneration: {
        ...details.idTokenGeneration,
        claimsToAddOrOverride: { ...details.idTokenGeneration?.claimsToAddOrOverride, ...claims },
      },
      accessTokenGeneration: {
        ...details.accessTokenGeneration,
        claimsToAddOrOverride: { ...details.accessTokenGeneration?.claimsToAddOrOverride, ...claims },
      },
    };
    return event;
  };
