import {
  type AttributeValue,
  DeleteItemCommand,
  type DynamoDBClient,
  GetItemCommand,
  QueryCommand,
  type QueryCommandOutput,
  type TransactWriteItem,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb";

import {
  type Organization,
  type OrganizationId,
  type OrganizationPerson,
  OrganizationRefusal,
  type OrganizationRole,
  type OrganizationTerms,
  type PersonId,
  type RefusalCode,
} from "./organization";

/** Each table's keys, and the people table's index of a person's organizations. */
export const tableKeys = {
  organization: "organizationId",
  slug: "slug",
  person: "personId",
  terms: "termsKey",
  personIndex: "byPerson",
} as const;

export type OrganizationTables = {
  /** Organizations, keyed by `organizationId`. */
  organizationsTable: string;
  /** Claimed addresses, keyed by `slug`. */
  slugsTable: string;
  /** People in organizations, keyed by `organizationId` and `personId`, with the index `byPerson`. */
  peopleTable: string;
  /** Accepted terms, keyed by `organizationId` and `termsKey` (`<product>#<version>`). */
  termsTable: string;
};

/**
 * Where the family's organizations are kept. Every change is one write, conditional on what it must not break, and
 * refuses with an `OrganizationRefusal` when a condition fails.
 */
export type OrganizationStore = {
  create: (organization: Organization, firstAdmin?: OrganizationPerson) => Promise<void>;
  turnOnProduct: (organizationId: OrganizationId, product: string, at: string) => Promise<void>;
  /** Takes a product off an organization; refuses one it does not use. */
  turnOffProduct: (organizationId: OrganizationId, product: string) => Promise<void>;
  /**
   * Removes an organization that uses no product any more, its address released, then its people and terms. Refused
   * while it uses one, so a product removing its own use never takes an organization another product still uses.
   */
  removeOrganization: (organizationId: OrganizationId) => Promise<void>;
  addPerson: (person: OrganizationPerson) => Promise<void>;
  changeRole: (organizationId: OrganizationId, personId: PersonId, role: OrganizationRole) => Promise<void>;
  removePerson: (organizationId: OrganizationId, personId: PersonId) => Promise<void>;
  acceptTerms: (terms: OrganizationTerms) => Promise<void>;
  /**
   * Records an acceptance as it happened, for an import (ADR 0168, decision 5): kept once, never rewritten, and with no
   * check that whoever accepted is an admin now, since they were when they accepted.
   */
  recordTerms: (terms: OrganizationTerms) => Promise<void>;
  organization: (organizationId: OrganizationId) => Promise<Organization | undefined>;
  organizationBySlug: (slug: string) => Promise<Organization | undefined>;
  person: (organizationId: OrganizationId, personId: PersonId) => Promise<OrganizationPerson | undefined>;
  peopleOf: (organizationId: OrganizationId) => Promise<OrganizationPerson[]>;
  organizationsOf: (personId: PersonId) => Promise<OrganizationPerson[]>;
  termsOf: (organizationId: OrganizationId) => Promise<OrganizationTerms[]>;
};

export const termsKeyOf = (product: string, version: string) => `${product}#${version}`;

const s = (value: string): AttributeValue => ({ S: value });
const n = (value: number): AttributeValue => ({ N: String(value) });

const organizationItem = (organization: Organization): Record<string, AttributeValue> => ({
  [tableKeys.organization]: s(organization.organizationId),
  name: s(organization.name),
  slug: s(organization.slug),
  products: { M: Object.fromEntries(Object.entries(organization.products).map(([key, at]) => [key, s(at)])) },
  admins: n(organization.admins),
  createdAt: s(organization.createdAt),
});

const personItem = (person: OrganizationPerson): Record<string, AttributeValue> => ({
  [tableKeys.organization]: s(person.organizationId),
  [tableKeys.person]: s(person.personId),
  role: s(person.role),
  addedAt: s(person.addedAt),
});

const termsItem = (terms: OrganizationTerms): Record<string, AttributeValue> => ({
  [tableKeys.organization]: s(terms.organizationId),
  [tableKeys.terms]: s(termsKeyOf(terms.product, terms.version)),
  product: s(terms.product),
  version: s(terms.version),
  acceptedAt: s(terms.acceptedAt),
  acceptedBy: s(terms.acceptedBy),
});

const text = (item: Record<string, AttributeValue>, name: string) => item[name]?.S ?? "";

export const organizationFrom = (item: Record<string, AttributeValue>): Organization => ({
  organizationId: text(item, tableKeys.organization),
  name: text(item, "name"),
  slug: text(item, "slug"),
  products: Object.fromEntries(Object.entries(item.products?.M ?? {}).map(([key, at]) => [key, at.S ?? ""])),
  admins: Number(item.admins?.N ?? 0),
  createdAt: text(item, "createdAt"),
});

export const personFrom = (item: Record<string, AttributeValue>): OrganizationPerson => ({
  organizationId: text(item, tableKeys.organization),
  personId: text(item, tableKeys.person),
  role: text(item, "role") === "admin" ? "admin" : "member",
  addedAt: text(item, "addedAt"),
});

export const termsFrom = (item: Record<string, AttributeValue>): OrganizationTerms => ({
  organizationId: text(item, tableKeys.organization),
  product: text(item, "product"),
  version: text(item, "version"),
  acceptedAt: text(item, "acceptedAt"),
  acceptedBy: text(item, "acceptedBy"),
});

/** A transaction's items, each with the refusal its condition failing means. */
type Guarded = { item: TransactWriteItem; refusal?: [RefusalCode, string] };

/** The SDK's error for a cancelled transaction, read by name so a test needs no SDK error class. */
type Cancelled = {
  name: string;
  // biome-ignore lint/style/useNamingConvention: DynamoDB's error format
  CancellationReasons?: { Code?: string }[];
};

export const createDynamoStore = ({
  client,
  organizationsTable,
  slugsTable,
  peopleTable,
  termsTable,
}: OrganizationTables & { client: DynamoDBClient }): OrganizationStore => {
  const transact = async (items: Guarded[]) => {
    try {
      await client.send(new TransactWriteItemsCommand({ TransactItems: items.map((entry) => entry.item) }));
    } catch (error) {
      const cancelled = error as Cancelled;
      if (cancelled.name !== "TransactionCanceledException") {
        throw error;
      }
      const reasons = cancelled.CancellationReasons ?? [];
      for (const [index, reason] of reasons.entries()) {
        const refusal = items[index]?.refusal;
        if (reason.Code === "ConditionalCheckFailed" && refusal) {
          throw new OrganizationRefusal(...refusal);
        }
      }
      throw error;
    }
  };

  const organizationKey = (organizationId: OrganizationId) => ({ [tableKeys.organization]: s(organizationId) });
  const personKey = (organizationId: OrganizationId, personId: PersonId) => ({
    [tableKeys.organization]: s(organizationId),
    [tableKeys.person]: s(personId),
  });
  const noOrganization = (organizationId: OrganizationId): [RefusalCode, string] => [
    "noOrganization",
    `There is no organization ${organizationId}`,
  ];
  const notIn = (personId: PersonId): [RefusalCode, string] => [
    "notInOrganization",
    `${personId} is not in the organization`,
  ];
  const lastAdmin: [RefusalCode, string] = ["lastAdmin", "An organization keeps at least one admin"];

  /** An update of the organization's count of admins, on condition it exists (and, going down, keeps one). */
  const adminCount = (organizationId: OrganizationId, by: 1 | -1): Guarded => ({
    item: {
      Update: {
        TableName: organizationsTable,
        Key: organizationKey(organizationId),
        UpdateExpression: "SET admins = admins + :by",
        ConditionExpression: by < 0 ? "attribute_exists(#o) AND admins > :one" : "attribute_exists(#o)",
        ExpressionAttributeNames: { "#o": tableKeys.organization },
        ExpressionAttributeValues: { ":by": n(by), ...(by < 0 && { ":one": n(1) }) },
      },
    },
    refusal: by < 0 ? lastAdmin : noOrganization(organizationId),
  });

  const store: OrganizationStore = {
    create: async (organization, firstAdmin) => {
      const items: Guarded[] = [
        {
          item: {
            Put: {
              TableName: slugsTable,
              Item: {
                [tableKeys.slug]: s(organization.slug),
                [tableKeys.organization]: s(organization.organizationId),
              },
              ConditionExpression: "attribute_not_exists(#s)",
              ExpressionAttributeNames: { "#s": tableKeys.slug },
            },
          },
          refusal: ["slugTaken", `The address ${organization.slug} is taken`],
        },
        {
          item: {
            Put: {
              TableName: organizationsTable,
              Item: organizationItem({ ...organization, admins: firstAdmin ? 1 : 0 }),
              ConditionExpression: "attribute_not_exists(#o)",
              ExpressionAttributeNames: { "#o": tableKeys.organization },
            },
          },
          refusal: ["organizationExists", `There already is an organization ${organization.organizationId}`],
        },
      ];
      if (firstAdmin) {
        items.push({ item: { Put: { TableName: peopleTable, Item: personItem({ ...firstAdmin, role: "admin" }) } } });
      }
      await transact(items);
    },

    turnOnProduct: async (organizationId, product, at) => {
      await transact([
        {
          item: {
            Update: {
              TableName: organizationsTable,
              Key: organizationKey(organizationId),
              UpdateExpression: "SET products.#p = if_not_exists(products.#p, :at)",
              ConditionExpression: "attribute_exists(#o)",
              ExpressionAttributeNames: { "#o": tableKeys.organization, "#p": product },
              ExpressionAttributeValues: { ":at": s(at) },
            },
          },
          refusal: noOrganization(organizationId),
        },
      ]);
    },

    turnOffProduct: async (organizationId, product) => {
      await transact([
        {
          item: {
            Update: {
              TableName: organizationsTable,
              Key: organizationKey(organizationId),
              UpdateExpression: "REMOVE products.#p",
              ConditionExpression: "attribute_exists(products.#p)",
              ExpressionAttributeNames: { "#p": product },
            },
          },
          refusal: ["productOff", `The organization does not use ${product}`],
        },
      ]);
    },

    removeOrganization: async (organizationId) => {
      const organization = await store.organization(organizationId);
      if (!organization) {
        throw new OrganizationRefusal(...noOrganization(organizationId));
      }
      await transact([
        {
          item: {
            Delete: {
              TableName: organizationsTable,
              Key: organizationKey(organizationId),
              ConditionExpression: "size(products) = :none",
              ExpressionAttributeValues: { ":none": { N: "0" } },
            },
          },
          refusal: ["invalid", `${organizationId} still uses a product`],
        },
        {
          item: {
            Delete: {
              TableName: slugsTable,
              Key: { [tableKeys.slug]: s(organization.slug) },
              ConditionExpression: "#o = :o",
              ExpressionAttributeNames: { "#o": tableKeys.organization },
              ExpressionAttributeValues: { ":o": s(organizationId) },
            },
          },
        },
      ]);
      for (const person of await store.peopleOf(organizationId)) {
        await client.send(
          new DeleteItemCommand({ TableName: peopleTable, Key: personKey(organizationId, person.personId) }),
        );
      }
      for (const terms of await store.termsOf(organizationId)) {
        await client.send(
          new DeleteItemCommand({
            TableName: termsTable,
            Key: {
              [tableKeys.organization]: s(organizationId),
              [tableKeys.terms]: s(termsKeyOf(terms.product, terms.version)),
            },
          }),
        );
      }
    },

    addPerson: async (person) => {
      await transact([
        person.role === "admin"
          ? adminCount(person.organizationId, 1)
          : {
              item: {
                ConditionCheck: {
                  TableName: organizationsTable,
                  Key: organizationKey(person.organizationId),
                  ConditionExpression: "attribute_exists(#o)",
                  ExpressionAttributeNames: { "#o": tableKeys.organization },
                },
              },
              refusal: noOrganization(person.organizationId),
            },
        {
          item: {
            Put: {
              TableName: peopleTable,
              Item: personItem(person),
              ConditionExpression: "attribute_not_exists(#p)",
              ExpressionAttributeNames: { "#p": tableKeys.person },
            },
          },
          refusal: ["alreadyInOrganization", `${person.personId} is already in the organization`],
        },
      ]);
    },

    changeRole: async (organizationId, personId, role) => {
      const from: OrganizationRole = role === "admin" ? "member" : "admin";
      await transact([
        adminCount(organizationId, role === "admin" ? 1 : -1),
        {
          item: {
            Update: {
              TableName: peopleTable,
              Key: personKey(organizationId, personId),
              UpdateExpression: "SET #r = :to",
              ConditionExpression: "#r = :from",
              ExpressionAttributeNames: { "#r": "role" },
              ExpressionAttributeValues: { ":to": s(role), ":from": s(from) },
            },
          },
          refusal: notIn(personId),
        },
      ]);
    },

    removePerson: async (organizationId, personId) => {
      const current = await store.person(organizationId, personId);
      if (!current) {
        throw new OrganizationRefusal(...notIn(personId));
      }
      const remove: Guarded = {
        item: {
          Delete: {
            TableName: peopleTable,
            Key: personKey(organizationId, personId),
            ConditionExpression: "#r = :role",
            ExpressionAttributeNames: { "#r": "role" },
            ExpressionAttributeValues: { ":role": s(current.role) },
          },
        },
        refusal: notIn(personId),
      };
      await transact(current.role === "admin" ? [adminCount(organizationId, -1), remove] : [remove]);
    },

    acceptTerms: async (terms) => {
      await transact([
        {
          item: {
            ConditionCheck: {
              TableName: organizationsTable,
              Key: organizationKey(terms.organizationId),
              ConditionExpression: "attribute_exists(products.#p)",
              ExpressionAttributeNames: { "#p": terms.product },
            },
          },
          refusal: ["productOff", `The organization does not use ${terms.product}`],
        },
        {
          item: {
            ConditionCheck: {
              TableName: peopleTable,
              Key: personKey(terms.organizationId, terms.acceptedBy),
              ConditionExpression: "#r = :admin",
              ExpressionAttributeNames: { "#r": "role" },
              ExpressionAttributeValues: { ":admin": s("admin") },
            },
          },
          refusal: ["notAnAdmin", "Only an organization's admin accepts a product's terms for it"],
        },
        { item: { Put: { TableName: termsTable, Item: termsItem(terms) } } },
      ]);
    },

    recordTerms: async (terms) => {
      await transact([
        {
          item: {
            ConditionCheck: {
              TableName: organizationsTable,
              Key: organizationKey(terms.organizationId),
              ConditionExpression: "attribute_exists(products.#p)",
              ExpressionAttributeNames: { "#p": terms.product },
            },
          },
          refusal: ["productOff", `The organization does not use ${terms.product}`],
        },
        {
          item: {
            Put: {
              TableName: termsTable,
              Item: termsItem(terms),
              ConditionExpression: "attribute_not_exists(#t)",
              ExpressionAttributeNames: { "#t": tableKeys.terms },
            },
          },
          refusal: ["invalid", `${terms.product}'s terms ${terms.version} are already recorded`],
        },
      ]);
    },

    organization: async (organizationId) => {
      const result = await client.send(
        new GetItemCommand({
          TableName: organizationsTable,
          Key: organizationKey(organizationId),
          ConsistentRead: true,
        }),
      );
      return result.Item && organizationFrom(result.Item);
    },

    organizationBySlug: async (slug) => {
      const result = await client.send(
        new GetItemCommand({ TableName: slugsTable, Key: { [tableKeys.slug]: s(slug) }, ConsistentRead: true }),
      );
      const organizationId = result.Item?.[tableKeys.organization]?.S;
      return organizationId ? store.organization(organizationId) : undefined;
    },

    person: async (organizationId, personId) => {
      const result = await client.send(
        new GetItemCommand({ TableName: peopleTable, Key: personKey(organizationId, personId), ConsistentRead: true }),
      );
      return result.Item && personFrom(result.Item);
    },

    peopleOf: async (organizationId) =>
      (await queryAll(client, peopleTable, undefined, tableKeys.organization, organizationId)).map(personFrom),

    organizationsOf: async (personId) =>
      (await queryAll(client, peopleTable, tableKeys.personIndex, tableKeys.person, personId)).map(personFrom),

    termsOf: async (organizationId) =>
      (await queryAll(client, termsTable, undefined, tableKeys.organization, organizationId)).map(termsFrom),
  };
  return store;
};

/** Every item under one partition, page by page (an index's reads are eventually consistent). */
const queryAll = async (
  client: DynamoDBClient,
  table: string,
  index: string | undefined,
  key: string,
  value: string,
) => {
  const items: Record<string, AttributeValue>[] = [];
  let start: QueryCommandOutput["LastEvaluatedKey"];
  do {
    const page: QueryCommandOutput = await client.send(
      new QueryCommand({
        TableName: table,
        ...(index ? { IndexName: index } : { ConsistentRead: true }),
        KeyConditionExpression: "#k = :k",
        ExpressionAttributeNames: { "#k": key },
        ExpressionAttributeValues: { ":k": { S: value } },
        ...(start && { ExclusiveStartKey: start }),
      }),
    );
    items.push(...(page.Items ?? []));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
};
