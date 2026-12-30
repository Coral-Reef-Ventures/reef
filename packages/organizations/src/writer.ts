import { newPersonId } from "@coralreefventures/sign-in";

import type { OrganizationStore } from "./dynamo-store";
import {
  nameProblem,
  type Organization,
  type OrganizationId,
  type OrganizationPerson,
  OrganizationRefusal,
  type OrganizationRole,
  type OrganizationTerms,
  organizationRoles,
  type PersonId,
  productProblem,
  type RefusalCode,
  refuseIf,
  slugProblem,
  versionProblem,
} from "./organization";

/**
 * What a product asks the family writer, invoking it with IAM (never with a person's token). A product checks first
 * that the person it acts for may ask: the writer records, it does not authorize.
 */
export type OrganizationCommand =
  | {
      action: "createOrganization";
      /** An id the organization already has in a product (ADR 0168, decision 2); a new one gets a ULID. */
      organizationId?: OrganizationId;
      name: string;
      slug: string;
      products: string[];
      /** The organization's first admin, whom an operator names. */
      firstAdmin?: PersonId;
    }
  | {
      /**
       * An organization a product already has, brought into the family as it stands (ADR 0168, decision 2): its id,
       * address, products, people and accepted terms, each with when it happened. Run again, it adds what the family
       * lacks and leaves alone what it holds, so a product's backfill can run on every deploy until it is retired.
       */
      action: "importOrganization";
      organizationId: OrganizationId;
      name: string;
      slug: string;
      createdAt: string;
      /** Each product it uses, by key, with when it was turned on. */
      products: Record<string, string>;
      people: { personId: PersonId; role: OrganizationRole; addedAt: string }[];
      terms: { product: string; version: string; acceptedAt: string; acceptedBy: PersonId }[];
    }
  | { action: "turnOnProduct"; organizationId: OrganizationId; product: string }
  /**
   * A product stops using the organization, or undoes one it just created: the product comes off, and an organization
   * left using none is removed with its address, people and terms. It answers `{ ok: true }` alone once it is gone.
   */
  | { action: "removeProduct"; organizationId: OrganizationId; product: string }
  | { action: "addPerson"; organizationId: OrganizationId; personId: PersonId; role: OrganizationRole }
  | { action: "changeRole"; organizationId: OrganizationId; personId: PersonId; role: OrganizationRole }
  | { action: "removePerson"; organizationId: OrganizationId; personId: PersonId }
  | { action: "acceptTerms"; organizationId: OrganizationId; product: string; version: string; personId: PersonId }
  | { action: "organization"; organizationId?: OrganizationId; slug?: string }
  | { action: "organizationsOf"; personId: PersonId };

/** The writer's answer: what it read or wrote, or the refusal by its code. */
export type OrganizationAnswer =
  | { ok: true; organization?: Organization; people?: OrganizationPerson[]; terms?: OrganizationTerms[] }
  | { ok: true; memberships: OrganizationPerson[] }
  | { ok: false; refusal: RefusalCode; message: string };

export type WriterConfig = {
  store: OrganizationStore;
  now?: () => Date;
  newId?: () => string;
};

const roleProblem = (role: string) =>
  organizationRoles.includes(role as OrganizationRole) ? undefined : `${JSON.stringify(role)} is not a role`;

const idProblem = (id: unknown, what: string) =>
  typeof id === "string" && /^[\w-]{1,64}$/.test(id) ? undefined : `${what} is missing or not an id`;

type Context = {
  store: OrganizationStore;
  at: string;
  newId: () => string;
  /** The organization as the writer answers it: the row, its people and its terms. */
  full: (organizationId: OrganizationId) => Promise<OrganizationAnswer>;
};

type Of<A extends OrganizationCommand["action"]> = Extract<OrganizationCommand, { action: A }>;

const orgAndPerson = (command: { organizationId: unknown; personId: unknown }) => [
  idProblem(command.organizationId, "The organization"),
  idProblem(command.personId, "The person"),
];

const createOrganization = async (command: Of<"createOrganization">, { store, at, newId, full }: Context) => {
  const products = [...new Set(command.products ?? [])];
  refuseIf(
    nameProblem(command.name ?? ""),
    slugProblem(command.slug ?? ""),
    ...products.map(productProblem),
    command.organizationId === undefined ? undefined : idProblem(command.organizationId, "The organization's id"),
    command.firstAdmin === undefined ? undefined : idProblem(command.firstAdmin, "The first admin"),
  );
  const organizationId = command.organizationId ?? newId();
  await store.create(
    {
      organizationId,
      name: command.name.trim(),
      slug: command.slug,
      products: Object.fromEntries(products.map((product) => [product, at])),
      admins: 0,
      createdAt: at,
    },
    command.firstAdmin ? { organizationId, personId: command.firstAdmin, role: "admin", addedAt: at } : undefined,
  );
  return full(organizationId);
};

const timeProblem = (time: unknown, what: string) =>
  typeof time === "string" && !Number.isNaN(Date.parse(time)) ? undefined : `${what} is missing or not a time`;

const importProblems = (command: Of<"importOrganization">) => {
  const products = Object.entries(command.products ?? {});
  return [
    idProblem(command.organizationId, "The organization's id"),
    nameProblem(command.name ?? ""),
    slugProblem(command.slug ?? ""),
    timeProblem(command.createdAt, "When it was created"),
    products.length === 0 ? "An organization uses at least one product" : undefined,
    ...products.flatMap(([product, on]) => [productProblem(product), timeProblem(on, `When ${product} was turned on`)]),
    ...(command.people ?? []).flatMap((person) => [
      idProblem(person.personId, "A person"),
      roleProblem(person.role),
      timeProblem(person.addedAt, `When ${person.personId} was added`),
    ]),
    ...(command.terms ?? []).flatMap((terms) => [
      Object.hasOwn(command.products ?? {}, terms.product) ? undefined : `It does not use ${terms.product}`,
      versionProblem(terms.version ?? ""),
      timeProblem(terms.acceptedAt, `When ${terms.product}'s terms were accepted`),
      idProblem(terms.acceptedBy, "Whoever accepted them"),
    ]),
  ];
};

const importOrganization = async (command: Of<"importOrganization">, { store, full }: Context) => {
  refuseIf(...importProblems(command));
  const organizationId = command.organizationId;
  const held = await store.organization(organizationId);
  if (!held) {
    await store.create({
      organizationId,
      name: command.name.trim(),
      slug: command.slug,
      products: { ...command.products },
      admins: 0,
      createdAt: command.createdAt,
    });
  } else if (held.slug !== command.slug) {
    throw new OrganizationRefusal("invalid", `${organizationId} is already in the family at ${held.slug}`);
  }
  for (const [product, on] of Object.entries(command.products)) {
    if (!held?.products[product]) {
      await store.turnOnProduct(organizationId, product, on);
    }
  }
  const people = new Set((await store.peopleOf(organizationId)).map((person) => person.personId));
  for (const person of command.people ?? []) {
    if (!people.has(person.personId)) {
      await store.addPerson({ organizationId, ...person });
    }
  }
  const terms = new Set((await store.termsOf(organizationId)).map((kept) => `${kept.product}#${kept.version}`));
  for (const accepted of command.terms ?? []) {
    if (!terms.has(`${accepted.product}#${accepted.version}`)) {
      await store.recordTerms({ organizationId, ...accepted });
    }
  }
  return full(organizationId);
};

const changeRole = async (command: Of<"changeRole">, { store, full }: Context) => {
  refuseIf(...orgAndPerson(command), roleProblem(command.role));
  await full(command.organizationId);
  const person = await store.person(command.organizationId, command.personId);
  if (!person) {
    throw new OrganizationRefusal("notInOrganization", `${command.personId} is not in the organization`);
  }
  if (person.role !== command.role) {
    await store.changeRole(command.organizationId, command.personId, command.role);
  }
  return full(command.organizationId);
};

const readOrganization = async (command: Of<"organization">, { store, full }: Context) => {
  if (command.slug === undefined) {
    refuseIf(idProblem(command.organizationId, "The organization"));
  }
  const organization =
    command.slug === undefined
      ? await store.organization(command.organizationId ?? "")
      : await store.organizationBySlug(command.slug);
  return organization ? full(organization.organizationId) : { ok: true as const };
};

const actions: {
  [A in OrganizationCommand["action"]]: (command: Of<A>, context: Context) => Promise<OrganizationAnswer>;
} = {
  createOrganization,
  importOrganization,
  removeProduct: async (command, { store, full }) => {
    refuseIf(idProblem(command.organizationId, "The organization"), productProblem(command.product ?? ""));
    await full(command.organizationId);
    await store.turnOffProduct(command.organizationId, command.product);
    const left = await store.organization(command.organizationId);
    if (left && Object.keys(left.products).length === 0) {
      await store.removeOrganization(command.organizationId);
      return { ok: true as const };
    }
    return full(command.organizationId);
  },
  turnOnProduct: async (command, { store, at, full }) => {
    refuseIf(idProblem(command.organizationId, "The organization"), productProblem(command.product ?? ""));
    await store.turnOnProduct(command.organizationId, command.product, at);
    return full(command.organizationId);
  },
  addPerson: async (command, { store, at, full }) => {
    refuseIf(...orgAndPerson(command), roleProblem(command.role));
    await store.addPerson({
      organizationId: command.organizationId,
      personId: command.personId,
      role: command.role,
      addedAt: at,
    });
    return full(command.organizationId);
  },
  changeRole,
  removePerson: async (command, { store, full }) => {
    refuseIf(...orgAndPerson(command));
    await full(command.organizationId);
    await store.removePerson(command.organizationId, command.personId);
    return full(command.organizationId);
  },
  acceptTerms: async (command, { store, at, full }) => {
    refuseIf(...orgAndPerson(command), productProblem(command.product ?? ""), versionProblem(command.version ?? ""));
    await full(command.organizationId);
    await store.acceptTerms({
      organizationId: command.organizationId,
      product: command.product,
      version: command.version,
      acceptedAt: at,
      acceptedBy: command.personId,
    });
    return full(command.organizationId);
  },
  organization: readOrganization,
  organizationsOf: async (command, { store }) => {
    refuseIf(idProblem(command.personId, "The person"));
    return { ok: true, memberships: await store.organizationsOf(command.personId) };
  },
};

/** Runs one command against the store, refusing with an `OrganizationRefusal`. */
export const runCommand = async (
  command: OrganizationCommand,
  { store, now = () => new Date(), newId = () => newPersonId() }: WriterConfig,
): Promise<OrganizationAnswer> => {
  const full = async (organizationId: OrganizationId) => {
    const organization = await store.organization(organizationId);
    if (!organization) {
      throw new OrganizationRefusal("noOrganization", `There is no organization ${organizationId}`);
    }
    const [people, terms] = await Promise.all([store.peopleOf(organizationId), store.termsOf(organizationId)]);
    return { ok: true as const, organization, people, terms };
  };
  const action = Object.hasOwn(actions, command.action) ? actions[command.action] : undefined;
  if (!action) {
    throw new OrganizationRefusal("invalid", `Unknown action ${JSON.stringify(command.action)}`);
  }
  return (action as (command: OrganizationCommand, context: Context) => Promise<OrganizationAnswer>)(command, {
    store,
    at: now().toISOString(),
    newId,
    full,
  });
};

/**
 * The family writer as a Lambda handler: a product invokes it with a command and reads the answer, a refusal included,
 * as data; any other failure is thrown, so the invoke reports it and the stack's alarm counts it.
 */
export const createWriterHandler =
  (config: WriterConfig) =>
  async (command: OrganizationCommand): Promise<OrganizationAnswer> => {
    try {
      return await runCommand(command, config);
    } catch (error) {
      if (error instanceof OrganizationRefusal) {
        return { ok: false, refusal: error.code, message: error.message };
      }
      throw error;
    }
  };
