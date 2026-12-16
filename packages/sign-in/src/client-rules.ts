/**
 * What a product decides for its own app clients in the family's pool, published by the product under the family
 * sign-in's prefix, one SSM parameter per client: `<prefix>/clients/<clientId>`, a JSON `ClientRules`. The pool's
 * triggers read it, so the family stack names no product and each product's deploy changes only its own clients.
 */
export type ClientRules = {
  /**
   * The email domains that may sign up through this client, compared without case. Empty lets anyone sign up; a client
   * with no rules at all signs nobody up.
   */
  allowedEmailDomains: readonly string[];
  /** A function to tell of each sign-in through this client, invoked without waiting, if the product wants one. */
  onSignIn?: string;
};

/** The parameter a client's rules are published in. */
export const clientRulesParameter = (prefix: string, clientId: string) => `${prefix}/clients/${clientId}`;

/** The rules a published parameter holds, or undefined when it holds none that can be read. */
export const parseClientRules = (value: string | undefined): ClientRules | undefined => {
  if (!value) {
    return;
  }
  try {
    const parsed = JSON.parse(value) as Partial<ClientRules>;
    if (!Array.isArray(parsed.allowedEmailDomains)) {
      return;
    }
    const allowedEmailDomains = parsed.allowedEmailDomains.filter((domain) => typeof domain === "string");
    return {
      allowedEmailDomains,
      ...(typeof parsed.onSignIn === "string" && parsed.onSignIn !== "" && { onSignIn: parsed.onSignIn }),
    };
  } catch {
    return;
  }
};

/** Whether an email may sign up under rules: any, when they list no domain. */
export const emailAllowed = (email: string | undefined, rules: ClientRules): boolean => {
  if (rules.allowedEmailDomains.length === 0) {
    return true;
  }
  const domain = email?.trim().toLowerCase().split("@")[1];
  return domain !== undefined && rules.allowedEmailDomains.some((allowed) => allowed.toLowerCase() === domain);
};
