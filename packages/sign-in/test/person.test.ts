import type { PreTokenGenerationV2TriggerEvent } from "aws-lambda";
import { describe, expect, it } from "vitest";

import {
  createPreTokenHandler,
  identityKey,
  newPersonId,
  type PersonStore,
  resolvePerson,
  type SignIn,
  userPoolIssuer,
} from "../src/index";

/** A store in memory, as the table behaves: a link is made once, and the first link wins. */
const memoryStore = () => {
  const people = new Set<string>();
  const links = new Map<string, { personId: string; email?: string; verified: boolean }>();
  const store: PersonStore = {
    linkedPerson: async (identity) => links.get(identity)?.personId,
    personWithVerifiedEmail: async (email) =>
      [...links.values()].find((link) => link.verified && link.email === email)?.personId,
    addPerson: async (personId) => {
      people.add(personId);
    },
    link: async (identity, personId, signIn) => {
      const existing = links.get(identity);
      if (existing) {
        return existing.personId;
      }
      links.set(identity, {
        personId,
        ...(signIn.email && { email: signIn.email.trim().toLowerCase() }),
        verified: signIn.emailVerified,
      });
      return personId;
    },
  };
  return { store, people, links };
};

const oldPool = userPoolIssuer("us-east-2", "us-east-2_OLD");
const familyPool = userPoolIssuer("us-east-2", "us-east-2_FAMILY");
const fixed = { newId: () => "01NEWPERSON", now: () => "2026-12-16T00:00:00.000Z" };

const signIn = (issuer: string, subject: string, email?: string, emailVerified = true): SignIn => ({
  issuer,
  subject,
  ...(email && { email }),
  emailVerified,
});

describe("resolvePerson", () => {
  it("finds the person a sign-in is already linked to", async () => {
    const { store } = memoryStore();
    await store.link(identityKey(signIn(oldPool, "sub-1")), "person-1", signIn(oldPool, "sub-1"), "");
    expect(await resolvePerson(signIn(oldPool, "sub-1"), store, fixed)).toBe("person-1");
  });

  it("keeps a person who existed before: a sign-in from an adopted issuer takes its subject as its person id", async () => {
    const { store, people } = memoryStore();
    const person = await resolvePerson(signIn(oldPool, "sub-1", "ada@example.com"), store, {
      ...fixed,
      adoptSubjectFrom: [oldPool],
    });
    expect(person).toBe("sub-1");
    expect(people.has("sub-1")).toBe(true);
  });

  it("keeps two of an adopted issuer's subjects apart even when they share a vouched email", async () => {
    const { store } = memoryStore();
    const adopted = { ...fixed, adoptSubjectFrom: [oldPool] };
    expect(await resolvePerson(signIn(oldPool, "sub-1", "ada@example.com"), store, adopted)).toBe("sub-1");
    expect(await resolvePerson(signIn(oldPool, "sub-2", "ada@example.com"), store, adopted)).toBe("sub-2");
  });

  it("gives a first sign-in from any other issuer a new person", async () => {
    const { store } = memoryStore();
    expect(await resolvePerson(signIn(familyPool, "sub-9"), store, { ...fixed, adoptSubjectFrom: [oldPool] })).toBe(
      "01NEWPERSON",
    );
  });

  it("links a new sign-in to the person who has a vouched email, whatever its case or spacing", async () => {
    const { store } = memoryStore();
    await resolvePerson(signIn(oldPool, "sub-1", "Ada@Example.com"), store, { ...fixed, adoptSubjectFrom: [oldPool] });
    const person = await resolvePerson(signIn(familyPool, "new-sub", " ada@example.com "), store, fixed);
    expect(person).toBe("sub-1");
    expect(await resolvePerson(signIn(familyPool, "new-sub"), store, fixed)).toBe("sub-1");
  });

  it("never joins someone else's person on an email nobody vouched for", async () => {
    const { store } = memoryStore();
    await resolvePerson(signIn(oldPool, "sub-1", "ada@example.com"), store, { ...fixed, adoptSubjectFrom: [oldPool] });
    const unvouched = await resolvePerson(signIn(familyPool, "x", "ada@example.com", false), store, fixed);
    expect(unvouched).toBe("01NEWPERSON");
  });

  it("does not take an email that was linked unvouched as a person's", async () => {
    const { store } = memoryStore();
    await resolvePerson(signIn(oldPool, "sub-1", "ada@example.com", false), store, {
      ...fixed,
      adoptSubjectFrom: [oldPool],
    });
    expect(await resolvePerson(signIn(familyPool, "y", "ada@example.com"), store, fixed)).toBe("01NEWPERSON");
  });

  it("answers the person another sign-in linked first when two arrive at once", async () => {
    const { store } = memoryStore();
    const racing: PersonStore = {
      ...store,
      linkedPerson: async () => undefined,
      link: async (identity, _personId, given, at) => {
        await store.link(identity, "winner", given, at);
        return store.link(identity, "loser", given, at);
      },
    };
    expect(await resolvePerson(signIn(familyPool, "z"), racing, fixed)).toBe("winner");
  });
});

describe("newPersonId", () => {
  it("is 26 characters of Crockford's base 32, time first, so ids sort by when they were made", () => {
    const zeros = new Uint8Array(10);
    const earlier = newPersonId(1_700_000_000_000, zeros);
    const later = newPersonId(1_700_000_000_001, zeros);
    expect(earlier).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(earlier < later).toBe(true);
    expect(newPersonId(0, new Uint8Array(10).fill(255))).toBe(`0000000000${"Z".repeat(16)}`);
  });
});

describe("createPreTokenHandler", () => {
  /** Claims and attributes are named in snake case, as tokens and Cognito name them. */
  const named = (entries: [string, string][]) => Object.fromEntries(entries);
  const event = (attributes: Record<string, string>, existing?: Record<string, string>) =>
    ({
      version: "2",
      triggerSource: "TokenGeneration_HostedAuth",
      region: "us-east-2",
      userPoolId: "us-east-2_OLD",
      userName: "google_1",
      callerContext: { awsSdkVersion: "x", clientId: "client" },
      request: { userAttributes: attributes, groupConfiguration: {} },
      response: {
        claimsAndScopeOverrideDetails: existing
          ? { accessTokenGeneration: { claimsToAddOrOverride: existing } }
          : (undefined as never),
      },
    }) as PreTokenGenerationV2TriggerEvent;

  it("adds the person to both tokens, keeping claims another step added", async () => {
    const { store } = memoryStore();
    const handler = createPreTokenHandler({ store, ...fixed, adoptSubjectFrom: [oldPool] });
    const result = await handler(
      event(
        named([
          ["sub", "sub-1"],
          ["email", "ada@example.com"],
          ["email_verified", "true"],
        ]),
        { a: "1" },
      ),
    );
    const details = result.response.claimsAndScopeOverrideDetails;
    expect(details.idTokenGeneration?.claimsToAddOrOverride).toEqual(named([["person_id", "sub-1"]]));
    expect(details.accessTokenGeneration?.claimsToAddOrOverride).toEqual(
      named([
        ["a", "1"],
        ["person_id", "sub-1"],
      ]),
    );
  });

  it("names the claim the configuration gives", async () => {
    const { store } = memoryStore();
    const handler = createPreTokenHandler({ store, ...fixed, claim: "family_person" });
    const result = await handler(event({ sub: "s" }));
    expect(result.response.claimsAndScopeOverrideDetails.accessTokenGeneration?.claimsToAddOrOverride).toEqual(
      named([["family_person", "01NEWPERSON"]]),
    );
  });

  it("refuses a sign-in with no subject rather than issue a token with no person", async () => {
    const { store } = memoryStore();
    await expect(createPreTokenHandler({ store })(event({}))).rejects.toThrow("no subject");
  });
});
