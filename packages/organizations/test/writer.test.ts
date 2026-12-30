import { describe, expect, it } from "vitest";

import { createMemoryStore } from "../src/memory-store";
import { reservedSlugs, slugProblem } from "../src/organization";
import { createWriterHandler, type OrganizationCommand } from "../src/writer";

const at = new Date("2026-12-29T12:00:00.000Z");

const writer = () => {
  const store = createMemoryStore();
  let next = 0;
  const newId = () => {
    next += 1;
    return `ORG${next}`;
  };
  const handle = createWriterHandler({ store, now: () => at, newId });
  return { store, handle };
};

type Create = Extract<OrganizationCommand, { action: "createOrganization" }>;
type Import = Extract<OrganizationCommand, { action: "importOrganization" }>;

const create = (slug = "acme", extra: Partial<Create> = {}): Create => ({
  action: "createOrganization",
  name: " Acme ",
  slug,
  products: ["streamlane"],
  firstAdmin: "ada",
  ...extra,
});

describe("the family writer", () => {
  it("creates an organization with its first admin and the products it uses, under a new id", async () => {
    const { handle } = writer();
    const answer = await handle(create());
    expect(answer).toMatchObject({
      ok: true,
      organization: { organizationId: "ORG1", name: "Acme", slug: "acme", products: { streamlane: at.toISOString() } },
      people: [{ personId: "ada", role: "admin" }],
    });
  });

  it("keeps an id the organization already has in a product", async () => {
    const { handle } = writer();
    expect(await handle(create("acme", { organizationId: "01OLDID" }))).toMatchObject({
      organization: { organizationId: "01OLDID" },
    });
  });

  it("gives no two organizations the same address", async () => {
    const { handle } = writer();
    await handle(create());
    expect(await handle(create())).toEqual({ ok: false, refusal: "slugTaken", message: "The address acme is taken" });
  });

  it("refuses an address that is malformed or reserved, and a missing name", async () => {
    const { handle } = writer();
    expect(await handle(create("a"))).toMatchObject({ ok: false, refusal: "invalid" });
    expect(await handle(create("a--b"))).toMatchObject({ ok: false, refusal: "invalid" });
    expect(await handle(create("www"))).toMatchObject({ ok: false, refusal: "invalid", message: "www is reserved" });
    expect(await handle({ ...create(), name: " " })).toMatchObject({ ok: false, refusal: "invalid" });
    expect(await handle({ ...create(), products: ["Not A Key"] })).toMatchObject({ ok: false, refusal: "invalid" });
  });

  it("names no product among the reserved addresses, which each product refuses for itself", () => {
    expect(reservedSlugs).not.toContain("streamlane");
    expect(slugProblem("streamlane")).toBeUndefined();
  });

  it("adds a person once, as a member or an admin, and finds a person's organizations", async () => {
    const { handle } = writer();
    await handle(create());
    expect(
      await handle({ action: "addPerson", organizationId: "ORG1", personId: "bea", role: "member" }),
    ).toMatchObject({
      ok: true,
      organization: { admins: 1 },
    });
    expect(await handle({ action: "addPerson", organizationId: "ORG1", personId: "bea", role: "admin" })).toMatchObject(
      {
        ok: false,
        refusal: "alreadyInOrganization",
      },
    );
    expect(
      await handle({ action: "addPerson", organizationId: "NOPE", personId: "bea", role: "member" }),
    ).toMatchObject({
      ok: false,
      refusal: "noOrganization",
    });
    expect(await handle({ action: "organizationsOf", personId: "bea" })).toEqual({
      ok: true,
      memberships: [{ organizationId: "ORG1", personId: "bea", role: "member", addedAt: at.toISOString() }],
    });
  });

  it("never leaves an organization without an admin", async () => {
    const { handle } = writer();
    await handle(create());
    expect(await handle({ action: "removePerson", organizationId: "ORG1", personId: "ada" })).toMatchObject({
      ok: false,
      refusal: "lastAdmin",
    });
    expect(
      await handle({ action: "changeRole", organizationId: "ORG1", personId: "ada", role: "member" }),
    ).toMatchObject({
      ok: false,
      refusal: "lastAdmin",
    });
    await handle({ action: "addPerson", organizationId: "ORG1", personId: "bea", role: "admin" });
    expect(
      await handle({ action: "changeRole", organizationId: "ORG1", personId: "ada", role: "member" }),
    ).toMatchObject({
      ok: true,
      organization: { admins: 1 },
    });
    expect(await handle({ action: "removePerson", organizationId: "ORG1", personId: "ada" })).toMatchObject({
      ok: true,
      people: [{ personId: "bea", role: "admin" }],
    });
  });

  it("changes nothing when a person already has the role", async () => {
    const { handle } = writer();
    await handle(create());
    expect(
      await handle({ action: "changeRole", organizationId: "ORG1", personId: "ada", role: "admin" }),
    ).toMatchObject({
      ok: true,
      organization: { admins: 1 },
    });
  });

  it("records an admin's acceptance of a product's terms, each version kept, and refuses anyone else's", async () => {
    const { handle } = writer();
    await handle(create());
    await handle({ action: "addPerson", organizationId: "ORG1", personId: "bea", role: "member" });
    const accept = (personId: string, product: string, version: string) =>
      handle({ action: "acceptTerms", organizationId: "ORG1", personId, product, version });
    expect(await accept("bea", "streamlane", "2026-12-01")).toMatchObject({ ok: false, refusal: "notAnAdmin" });
    expect(await accept("ada", "driftline", "2026-12-27")).toMatchObject({ ok: false, refusal: "productOff" });
    await accept("ada", "streamlane", "2026-12-01");
    expect(await accept("ada", "streamlane", "2027-01-15")).toMatchObject({
      ok: true,
      terms: [
        { product: "streamlane", version: "2026-12-01", acceptedBy: "ada" },
        { product: "streamlane", version: "2027-01-15", acceptedBy: "ada" },
      ],
    });
  });

  it("turns a product on once, keeping when it was first turned on", async () => {
    const store = createMemoryStore();
    const times = ["2026-12-29T12:00:00.000Z", "2027-01-02T09:00:00.000Z"];
    const handle = (command: OrganizationCommand) =>
      createWriterHandler({ store, now: () => new Date(times.shift() ?? ""), newId: () => "ORG1" })(command);
    await handle(create());
    await handle({ action: "turnOnProduct", organizationId: "ORG1", product: "driftline" });
    expect((await store.organization("ORG1"))?.products).toEqual({
      streamlane: "2026-12-29T12:00:00.000Z",
      driftline: "2027-01-02T09:00:00.000Z",
    });
  });

  it("reads an organization by its id or its address, and answers nothing for one there is not", async () => {
    const { handle } = writer();
    await handle(create());
    expect(await handle({ action: "organization", slug: "acme" })).toMatchObject({
      organization: { organizationId: "ORG1" },
    });
    expect(await handle({ action: "organization", organizationId: "NOPE" })).toEqual({ ok: true });
  });

  it("imports an organization a product already has as it stands, its dates and past acceptances kept", async () => {
    const { handle, store } = writer();
    const command: Import = {
      action: "importOrganization",
      organizationId: "01STREAMLANEORG",
      name: "Crv",
      slug: "crv",
      createdAt: "2026-10-01T08:00:00.000Z",
      products: { streamlane: "2026-10-01T08:00:00.000Z" },
      people: [
        { personId: "ada", role: "admin", addedAt: "2026-10-01T08:00:00.000Z" },
        { personId: "bea", role: "member", addedAt: "2026-10-05T08:00:00.000Z" },
      ],
      // Accepted by someone who is no longer an admin there, which an import records as it happened.
      terms: [
        { product: "streamlane", version: "2026-12-19", acceptedAt: "2026-12-20T10:00:00.000Z", acceptedBy: "cy" },
      ],
    };
    const answer = await handle(command);
    expect(answer).toMatchObject({
      ok: true,
      organization: {
        organizationId: "01STREAMLANEORG",
        slug: "crv",
        admins: 1,
        createdAt: "2026-10-01T08:00:00.000Z",
      },
      terms: [{ version: "2026-12-19", acceptedAt: "2026-12-20T10:00:00.000Z", acceptedBy: "cy" }],
    });
    expect(
      ("people" in answer ? answer.people : []).map(({ personId, role, addedAt }) => [personId, role, addedAt]),
    ).toEqual([
      ["ada", "admin", "2026-10-01T08:00:00.000Z"],
      ["bea", "member", "2026-10-05T08:00:00.000Z"],
    ]);

    // Run again with a person added since, it adds them and leaves alone what the family holds.
    const again = await handle({
      ...command,
      people: [...command.people, { personId: "dan", role: "member", addedAt: "2026-12-28T08:00:00.000Z" }],
    });
    expect(("people" in again ? again.people : []).map((person) => person.personId).sort()).toEqual([
      "ada",
      "bea",
      "dan",
    ]);
    expect("terms" in again ? again.terms : []).toHaveLength(1);
    expect((await store.organization("01STREAMLANEORG"))?.admins).toBe(1);
  });

  it("refuses an import at an address another organization holds, or at another address than its own", async () => {
    const { handle } = writer();
    await handle(create("crv"));
    const command: Import = {
      action: "importOrganization",
      organizationId: "01STREAMLANEORG",
      name: "Crv",
      slug: "crv",
      createdAt: "2026-10-01T08:00:00.000Z",
      products: { streamlane: "2026-10-01T08:00:00.000Z" },
      people: [],
      terms: [],
    };
    expect(await handle(command)).toMatchObject({ ok: false, refusal: "slugTaken" });
    expect(await handle({ ...command, slug: "crv-two" })).toMatchObject({ ok: true });
    expect(await handle({ ...command, slug: "crv-three" })).toMatchObject({
      ok: false,
      refusal: "invalid",
      message: "01STREAMLANEORG is already in the family at crv-two",
    });
  });

  it("refuses an import with a bad time, a role it does not know, or terms of a product the organization does not use", async () => {
    const { handle } = writer();
    const command: Import = {
      action: "importOrganization",
      organizationId: "01STREAMLANEORG",
      name: "Crv",
      slug: "crv",
      createdAt: "yesterday-ish",
      products: { streamlane: "2026-10-01T08:00:00.000Z" },
      people: [{ personId: "ada", role: "viewer" as "member", addedAt: "2026-10-01T08:00:00.000Z" }],
      terms: [{ product: "driftline", version: "1", acceptedAt: "2026-10-01T08:00:00.000Z", acceptedBy: "ada" }],
    };
    const when = "2026-10-01T08:00:00.000Z";
    const people = [{ personId: "ada", role: "member" as const, addedAt: when }];
    const refusals = await Promise.all([
      handle(command),
      handle({ ...command, createdAt: when }),
      handle({ ...command, createdAt: when, people }),
      handle({ ...command, createdAt: when, people, terms: [], products: {} }),
    ]);
    expect(refusals.map((answer) => !answer.ok && [answer.refusal, answer.message])).toEqual([
      ["invalid", "When it was created is missing or not a time"],
      ["invalid", expect.stringContaining("viewer")],
      ["invalid", "It does not use driftline"],
      ["invalid", "An organization uses at least one product"],
    ]);
  });

  it("takes a product off an organization, and removes one left using none, its address free again", async () => {
    const { handle, store } = writer();
    await handle(create("acme", { products: ["streamlane", "driftline"] }));
    await handle({ action: "addPerson", organizationId: "ORG1", personId: "bea", role: "member" });
    await handle({
      action: "acceptTerms",
      organizationId: "ORG1",
      product: "streamlane",
      version: "1",
      personId: "ada",
    });

    expect(await handle({ action: "removeProduct", organizationId: "ORG1", product: "driftline" })).toMatchObject({
      ok: true,
      organization: { products: { streamlane: at.toISOString() } },
    });
    expect(await handle({ action: "removeProduct", organizationId: "ORG1", product: "driftline" })).toMatchObject({
      ok: false,
      refusal: "productOff",
    });

    expect(await handle({ action: "removeProduct", organizationId: "ORG1", product: "streamlane" })).toEqual({
      ok: true,
    });
    expect(await store.organization("ORG1")).toBeUndefined();
    expect(await store.peopleOf("ORG1")).toEqual([]);
    expect(await store.termsOf("ORG1")).toEqual([]);
    expect(await store.organizationsOf("bea")).toEqual([]);
    expect(await handle(create("acme"))).toMatchObject({ ok: true, organization: { slug: "acme" } });
    expect(await handle({ action: "removeProduct", organizationId: "NOPE", product: "streamlane" })).toMatchObject({
      ok: false,
      refusal: "noOrganization",
    });
  });

  it("refuses an action it does not know as invalid, and lets any other failure through", async () => {
    const { handle } = writer();
    expect(await handle({ action: "dance" } as unknown as OrganizationCommand)).toMatchObject({
      ok: false,
      refusal: "invalid",
    });
    const failing = createWriterHandler({
      store: { ...createMemoryStore(), organization: async () => Promise.reject(new Error("throttled")) },
    });
    await expect(failing({ action: "organization", organizationId: "ORG1" })).rejects.toThrow("throttled");
  });
});
