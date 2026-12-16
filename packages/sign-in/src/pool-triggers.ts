import type { PostAuthenticationTriggerEvent, PreSignUpTriggerEvent } from "aws-lambda";

import { type ClientRules, emailAllowed } from "./client-rules";
import { type PersonStore, type ResolveOptions, resolvePerson, userPoolIssuer } from "./person";

/** Reads a client's rules, or undefined when the client has published none. */
export type RulesReader = (clientId: string) => Promise<ClientRules | undefined>;

/**
 * The family pool's pre-sign-up trigger. Nobody signs themselves up with a password (the pool allows only an admin to
 * make a user that way). A first sign-in through an identity provider is let in only through a client whose product has
 * published its rules, and only with an email those rules allow.
 */
export const createPreSignUpHandler =
  ({ rulesOf }: { rulesOf: RulesReader }) =>
  async (event: PreSignUpTriggerEvent): Promise<PreSignUpTriggerEvent> => {
    if (event.triggerSource === "PreSignUp_AdminCreateUser") {
      return event;
    }
    if (event.triggerSource !== "PreSignUp_ExternalProvider") {
      throw new Error("Sign up through your organization's identity provider.");
    }
    const rules = await rulesOf(event.callerContext.clientId);
    if (!rules) {
      throw new Error("This app cannot sign anyone up.");
    }
    if (!emailAllowed(event.request.userAttributes.email, rules)) {
      throw new Error("This email domain is not allowed to sign in here.");
    }
    return event;
  };

/** What a product is told of each sign-in: whose, when, and through which identity provider, if any. */
export type SignInNotice = { signIn: { personId: string; at: string; provider?: string } };

/** The provider a user's `identities` attribute names first ("Google"), or undefined for a password sign-in. */
export const providerOf = (identities: string | undefined): string | undefined => {
  if (!identities) {
    return;
  }
  try {
    const parsed = JSON.parse(identities) as unknown;
    const first = Array.isArray(parsed) ? (parsed[0] as { providerName?: unknown } | undefined) : undefined;
    return typeof first?.providerName === "string" && first.providerName !== "" ? first.providerName : undefined;
  } catch {
    return;
  }
};

export type PostAuthConfig = ResolveOptions & {
  store: PersonStore;
  rulesOf: RulesReader;
  /** Hands a notice to a function without waiting for it. */
  notify: (functionArn: string, notice: SignInNotice) => Promise<void>;
};

/**
 * The family pool's post-authentication trigger: tells the product whose client the person signed in through, when it
 * asked to be told, naming the person (found or made as the pre-token trigger does, which then finds the same one).
 * Nothing here may stop a sign-in: a failure is logged with its kind and nothing of the person.
 */
export const createPostAuthHandler =
  (config: PostAuthConfig) =>
  async (event: PostAuthenticationTriggerEvent): Promise<PostAuthenticationTriggerEvent> => {
    try {
      const rules = await config.rulesOf(event.callerContext.clientId);
      const attributes = event.request.userAttributes;
      const subject = attributes.sub;
      if (!(rules?.onSignIn && subject)) {
        return event;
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
      const provider = providerOf(attributes.identities);
      const at = (config.now ?? (() => new Date().toISOString()))();
      await config.notify(rules.onSignIn, { signIn: { personId, at, ...(provider && { provider }) } });
    } catch (error) {
      console.error(JSON.stringify({ event: "signInNotTold", status: error instanceof Error ? error.name : "error" }));
    }
    return event;
  };
