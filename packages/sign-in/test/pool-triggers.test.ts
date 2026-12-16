import type { PostAuthenticationTriggerEvent, PreSignUpTriggerEvent } from "aws-lambda";
import { describe, expect, it } from "vitest";

import { type ClientRules, emailAllowed, parseClientRules } from "../src/client-rules";
import type { PersonStore } from "../src/person";
import { createPostAuthHandler, createPreSignUpHandler, providerOf, type SignInNotice } from "../src/pool-triggers";

/** The pool's attribute names, as Cognito spells them. */
const attributes = (entries: [string, string][]) => Object.fromEntries(entries);

const rulesFor =
  (byClient: Record<string, ClientRules>) =>
  async (clientId: string): Promise<ClientRules | undefined> =>
    byClient[clientId];

const signUp = (triggerSource: string, clientId: string, email: string) =>
  ({
    triggerSource,
    callerContext: { clientId },
    request: { userAttributes: attributes([["email", email]]) },
    response: {},
  }) as unknown as PreSignUpTriggerEvent;

describe("a client's rules", () => {
  it("are read from what a product published, and nothing from what it did not", () => {
    expect(parseClientRules('{"allowedEmailDomains":["example.com"],"onSignIn":"arn:fn"}')).toEqual({
      allowedEmailDomains: ["example.com"],
      onSignIn: "arn:fn",
    });
    expect(parseClientRules(undefined)).toBeUndefined();
    expect(parseClientRules("not json")).toBeUndefined();
    expect(parseClientRules("{}")).toBeUndefined();
  });

  it("let anyone in when they list no domain, and otherwise only those domains, whatever their case", () => {
    expect(emailAllowed("ada@anywhere.org", { allowedEmailDomains: [] })).toBe(true);
    expect(emailAllowed("Ada@Example.COM", { allowedEmailDomains: ["example.com"] })).toBe(true);
    expect(emailAllowed("ada@elsewhere.com", { allowedEmailDomains: ["example.com"] })).toBe(false);
    expect(emailAllowed(undefined, { allowedEmailDomains: ["example.com"] })).toBe(false);
  });
});

describe("the family pool's sign-up", () => {
  const handler = createPreSignUpHandler({
    rulesOf: rulesFor({ open: { allowedEmailDomains: [] }, closed: { allowedEmailDomains: ["example.com"] } }),
  });

  it("lets a first sign-in through an identity provider in through a client whose rules allow its email", async () => {
    await expect(handler(signUp("PreSignUp_ExternalProvider", "open", "ada@anywhere.org"))).resolves.toBeDefined();
    await expect(handler(signUp("PreSignUp_ExternalProvider", "closed", "ada@example.com"))).resolves.toBeDefined();
  });

  it("refuses an email the client's rules do not allow, and any client that published none", async () => {
    await expect(handler(signUp("PreSignUp_ExternalProvider", "closed", "ada@else.com"))).rejects.toThrow(
      "This email domain is not allowed",
    );
    await expect(handler(signUp("PreSignUp_ExternalProvider", "unknown", "ada@example.com"))).rejects.toThrow(
      "This app cannot sign anyone up",
    );
  });

  it("refuses signing oneself up with a password, and lets an admin make a user", async () => {
    await expect(handler(signUp("PreSignUp_SignUp", "open", "ada@example.com"))).rejects.toThrow("Sign up through");
    await expect(handler(signUp("PreSignUp_AdminCreateUser", "", "ada@example.com"))).resolves.toBeDefined();
  });
});

const memoryStore = (): PersonStore => {
  const links = new Map<string, string>();
  return {
    linkedPerson: async (identity) => links.get(identity),
    personWithVerifiedEmail: async () => undefined,
    addPerson: async () => undefined,
    link: async (identity, personId) => {
      const first = links.get(identity) ?? personId;
      links.set(identity, first);
      return first;
    },
  };
};

const signedIn = (clientId: string, identities?: string) =>
  ({
    region: "us-east-2",
    userPoolId: "us-east-2_FAMILY",
    callerContext: { clientId },
    request: {
      userAttributes: attributes([
        ["sub", "sub-1"],
        ["email", "ada@example.com"],
        ["email_verified", "true"],
        ...(identities ? ([["identities", identities]] as [string, string][]) : []),
      ]),
    },
    response: {},
  }) as unknown as PostAuthenticationTriggerEvent;

describe("the family pool's sign-in notice", () => {
  const told: { arn: string; notice: SignInNotice }[] = [];
  const handler = createPostAuthHandler({
    store: memoryStore(),
    rulesOf: rulesFor({ product: { allowedEmailDomains: [], onSignIn: "arn:fn" }, quiet: { allowedEmailDomains: [] } }),
    newId: () => "person-1",
    now: () => "2026-12-16T00:00:00.000Z",
    notify: async (arn, notice) => {
      told.push({ arn, notice });
    },
  });

  it("tells the product that asked which person signed in, when, and through which provider", async () => {
    await handler(signedIn("product", '[{"providerName":"Google"}]'));
    expect(told).toEqual([
      {
        arn: "arn:fn",
        notice: { signIn: { personId: "person-1", at: "2026-12-16T00:00:00.000Z", provider: "Google" } },
      },
    ]);
  });

  it("tells nobody of a sign-in through a client that asked for nothing", async () => {
    told.length = 0;
    await handler(signedIn("quiet"));
    expect(told).toEqual([]);
  });

  it("never stops a sign-in when telling fails", async () => {
    const failing = createPostAuthHandler({
      store: memoryStore(),
      rulesOf: async () => {
        throw new Error("down");
      },
      notify: async () => undefined,
    });
    await expect(failing(signedIn("product"))).resolves.toBeDefined();
  });

  it("names the provider a federated user came through, and none for a password", () => {
    expect(providerOf('[{"providerName":"Google"}]')).toBe("Google");
    expect(providerOf(undefined)).toBeUndefined();
    expect(providerOf("nonsense")).toBeUndefined();
  });
});
