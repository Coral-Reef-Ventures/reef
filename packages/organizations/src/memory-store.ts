import type { OrganizationStore } from "./dynamo-store";
import {
  type Organization,
  type OrganizationPerson,
  OrganizationRefusal,
  type OrganizationTerms,
} from "./organization";

/**
 * The family's organizations in memory, refusing what the DynamoDB store's conditions refuse: for a product's own
 * tests, and this package's.
 */
export const createMemoryStore = (): OrganizationStore & { tables: MemoryTables } => {
  const tables: MemoryTables = { organizations: new Map(), slugs: new Map(), people: new Map(), terms: new Map() };
  const personKey = (organizationId: string, personId: string) => `${organizationId}#${personId}`;
  const existing = (organizationId: string) => {
    const organization = tables.organizations.get(organizationId);
    if (!organization) {
      throw new OrganizationRefusal("noOrganization", `There is no organization ${organizationId}`);
    }
    return organization;
  };
  const member = (organizationId: string, personId: string) => {
    const person = tables.people.get(personKey(organizationId, personId));
    if (!person) {
      throw new OrganizationRefusal("notInOrganization", `${personId} is not in the organization`);
    }
    return person;
  };
  const keepAnAdmin = (organization: Organization) => {
    if (organization.admins <= 1) {
      throw new OrganizationRefusal("lastAdmin", "An organization keeps at least one admin");
    }
  };
  const copy = <T>(value: T): T => structuredClone(value);

  return {
    tables,
    create: async (organization, firstAdmin) => {
      if (tables.slugs.has(organization.slug)) {
        throw new OrganizationRefusal("slugTaken", `The address ${organization.slug} is taken`);
      }
      if (tables.organizations.has(organization.organizationId)) {
        throw new OrganizationRefusal(
          "organizationExists",
          `There already is an organization ${organization.organizationId}`,
        );
      }
      tables.slugs.set(organization.slug, organization.organizationId);
      tables.organizations.set(organization.organizationId, copy({ ...organization, admins: firstAdmin ? 1 : 0 }));
      if (firstAdmin) {
        tables.people.set(
          personKey(firstAdmin.organizationId, firstAdmin.personId),
          copy({ ...firstAdmin, role: "admin" }),
        );
      }
    },
    turnOnProduct: async (organizationId, product, at) => {
      const organization = existing(organizationId);
      organization.products[product] ??= at;
    },
    turnOffProduct: async (organizationId, product) => {
      const organization = existing(organizationId);
      if (!organization.products[product]) {
        throw new OrganizationRefusal("productOff", `The organization does not use ${product}`);
      }
      delete organization.products[product];
    },
    removeOrganization: async (organizationId) => {
      const organization = existing(organizationId);
      if (Object.keys(organization.products).length > 0) {
        throw new OrganizationRefusal("invalid", `${organizationId} still uses a product`);
      }
      tables.organizations.delete(organizationId);
      tables.slugs.delete(organization.slug);
      for (const key of [...tables.people.keys()].filter((key) => key.startsWith(`${organizationId}#`))) {
        tables.people.delete(key);
      }
      for (const key of [...tables.terms.keys()].filter((key) => key.startsWith(`${organizationId}#`))) {
        tables.terms.delete(key);
      }
    },
    addPerson: async (person) => {
      const organization = existing(person.organizationId);
      const key = personKey(person.organizationId, person.personId);
      if (tables.people.has(key)) {
        throw new OrganizationRefusal("alreadyInOrganization", `${person.personId} is already in the organization`);
      }
      tables.people.set(key, copy(person));
      if (person.role === "admin") {
        organization.admins += 1;
      }
    },
    changeRole: async (organizationId, personId, role) => {
      const organization = existing(organizationId);
      const person = member(organizationId, personId);
      if (person.role === role) {
        throw new OrganizationRefusal("notInOrganization", `${personId} is not in the organization`);
      }
      if (role === "member") {
        keepAnAdmin(organization);
      }
      organization.admins += role === "admin" ? 1 : -1;
      person.role = role;
    },
    removePerson: async (organizationId, personId) => {
      const person = member(organizationId, personId);
      if (person.role === "admin") {
        const organization = existing(organizationId);
        keepAnAdmin(organization);
        organization.admins -= 1;
      }
      tables.people.delete(personKey(organizationId, personId));
    },
    acceptTerms: async (terms) => {
      const organization = tables.organizations.get(terms.organizationId);
      if (!organization?.products[terms.product]) {
        throw new OrganizationRefusal("productOff", `The organization does not use ${terms.product}`);
      }
      if (tables.people.get(personKey(terms.organizationId, terms.acceptedBy))?.role !== "admin") {
        throw new OrganizationRefusal("notAnAdmin", "Only an organization's admin accepts a product's terms for it");
      }
      tables.terms.set(`${terms.organizationId}#${terms.product}#${terms.version}`, copy(terms));
    },
    recordTerms: async (terms) => {
      if (!tables.organizations.get(terms.organizationId)?.products[terms.product]) {
        throw new OrganizationRefusal("productOff", `The organization does not use ${terms.product}`);
      }
      const key = `${terms.organizationId}#${terms.product}#${terms.version}`;
      if (tables.terms.has(key)) {
        throw new OrganizationRefusal("invalid", `${terms.product}'s terms ${terms.version} are already recorded`);
      }
      tables.terms.set(key, copy(terms));
    },
    organization: async (organizationId) => {
      const organization = tables.organizations.get(organizationId);
      return organization && copy(organization);
    },
    organizationBySlug: async (slug) => {
      const organizationId = tables.slugs.get(slug);
      const organization = organizationId ? tables.organizations.get(organizationId) : undefined;
      return organization && copy(organization);
    },
    person: async (organizationId, personId) => {
      const person = tables.people.get(personKey(organizationId, personId));
      return person && copy(person);
    },
    peopleOf: async (organizationId) =>
      [...tables.people.values()].filter((person) => person.organizationId === organizationId).map(copy),
    organizationsOf: async (personId) =>
      [...tables.people.values()].filter((person) => person.personId === personId).map(copy),
    termsOf: async (organizationId) =>
      [...tables.terms.values()].filter((terms) => terms.organizationId === organizationId).map(copy),
  };
};

export type MemoryTables = {
  organizations: Map<string, Organization>;
  slugs: Map<string, string>;
  people: Map<string, OrganizationPerson>;
  terms: Map<string, OrganizationTerms>;
};
