import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { describe, expect, it } from "vitest";

import { createDynamoStore } from "../src/dynamo-store";
import { OrganizationRefusal } from "../src/organization";

type Sent = { name: string; input: Record<string, unknown> };

/** A client that records what is sent and answers from `answer`. */
const fakeClient = (answer: (command: Sent) => unknown) => {
  const sent: Sent[] = [];
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const entry = { name: command.constructor.name, input: command.input };
      sent.push(entry);
      return answer(entry);
    },
  } as unknown as DynamoDBClient;
  return { client, sent };
};

const tables = {
  organizationsTable: "Organizations",
  slugsTable: "Slugs",
  peopleTable: "People",
  termsTable: "Terms",
};

/** A cancelled transaction whose items' conditions failed where `failed` says. */
const cancelled = (...failed: boolean[]) =>
  Object.assign(new Error("Transaction cancelled"), {
    name: "TransactionCanceledException",
    CancellationReasons: failed.map((fails) => ({ Code: fails ? "ConditionalCheckFailed" : "None" })),
  });

const organization = {
  organizationId: "ORG1",
  name: "Acme",
  slug: "acme",
  products: { streamlane: "t" },
  admins: 0,
  createdAt: "t",
};

const itemsOf = (sent: Sent[]) => (sent[0]?.input.TransactItems ?? []) as Record<string, Record<string, unknown>>[];

describe("createDynamoStore", () => {
  it("claims the address, writes the organization and its first admin in one transaction", async () => {
    const { client, sent } = fakeClient(() => ({}));
    await createDynamoStore({ client, ...tables }).create(organization, {
      organizationId: "ORG1",
      personId: "ada",
      role: "admin",
      addedAt: "t",
    });
    const [slug, row, admin] = itemsOf(sent);
    expect(sent[0]?.name).toBe("TransactWriteItemsCommand");
    expect(slug?.Put).toMatchObject({
      TableName: "Slugs",
      Item: { slug: { S: "acme" }, organizationId: { S: "ORG1" } },
      ConditionExpression: "attribute_not_exists(#s)",
    });
    expect(row?.Put).toMatchObject({ TableName: "Organizations", Item: { admins: { N: "1" } } });
    expect(admin?.Put).toMatchObject({ TableName: "People", Item: { personId: { S: "ada" }, role: { S: "admin" } } });
  });

  it("refuses by the condition that failed", async () => {
    const taken = fakeClient(() => Promise.reject(cancelled(true, false)));
    await expect(createDynamoStore({ client: taken.client, ...tables }).create(organization)).rejects.toMatchObject({
      code: "slugTaken",
    });
    const exists = fakeClient(() => Promise.reject(cancelled(false, true)));
    await expect(createDynamoStore({ client: exists.client, ...tables }).create(organization)).rejects.toBeInstanceOf(
      OrganizationRefusal,
    );
  });

  it("lets any other failure through as it came", async () => {
    const { client } = fakeClient(() => Promise.reject(new Error("throttled")));
    await expect(createDynamoStore({ client, ...tables }).create(organization)).rejects.toThrow("throttled");
  });

  it("counts an admin in, and keeps one when an admin leaves or becomes a member", async () => {
    const { client, sent } = fakeClient((command) =>
      command.name === "GetItemCommand" ? { Item: { role: { S: "admin" } } } : {},
    );
    const store = createDynamoStore({ client, ...tables });
    await store.addPerson({ organizationId: "ORG1", personId: "bea", role: "admin", addedAt: "t" });
    await store.changeRole("ORG1", "bea", "member");
    await store.removePerson("ORG1", "ada");
    const transactions = sent.filter((entry) => entry.name === "TransactWriteItemsCommand");
    const updates = transactions.map(
      (entry) => (entry.input.TransactItems as Record<string, Record<string, unknown>>[])[0]?.Update,
    );
    expect(updates[0]).toMatchObject({ ExpressionAttributeValues: { ":by": { N: "1" } } });
    expect(updates[1]).toMatchObject({
      ConditionExpression: "attribute_exists(#o) AND admins > :one",
      ExpressionAttributeValues: { ":by": { N: "-1" } },
    });
    expect(updates[2]).toMatchObject({ ConditionExpression: "attribute_exists(#o) AND admins > :one" });
  });

  it("refuses the last admin's leaving as lastAdmin", async () => {
    const { client } = fakeClient((command) =>
      command.name === "GetItemCommand" ? { Item: { role: { S: "admin" } } } : Promise.reject(cancelled(true, false)),
    );
    await expect(createDynamoStore({ client, ...tables }).removePerson("ORG1", "ada")).rejects.toMatchObject({
      code: "lastAdmin",
    });
  });

  it("records terms only for a product the organization uses, and only from an admin", async () => {
    const { client, sent } = fakeClient(() => ({}));
    await createDynamoStore({ client, ...tables }).acceptTerms({
      organizationId: "ORG1",
      product: "streamlane",
      version: "2026-12-01",
      acceptedAt: "t",
      acceptedBy: "ada",
    });
    const [product, admin, terms] = itemsOf(sent);
    expect(product?.ConditionCheck).toMatchObject({ ConditionExpression: "attribute_exists(products.#p)" });
    expect(admin?.ConditionCheck).toMatchObject({ ExpressionAttributeValues: { ":admin": { S: "admin" } } });
    expect(terms?.Put).toMatchObject({ Item: { termsKey: { S: "streamlane#2026-12-01" } } });
  });

  it("finds a person's organizations through the index, page by page", async () => {
    const pages = [
      { Items: [{ organizationId: { S: "A" }, personId: { S: "ada" }, role: { S: "admin" } }], LastEvaluatedKey: {} },
      { Items: [{ organizationId: { S: "B" }, personId: { S: "ada" }, role: { S: "member" } }] },
    ];
    const { client, sent } = fakeClient(() => pages.shift());
    const found = await createDynamoStore({ client, ...tables }).organizationsOf("ada");
    expect(found.map((person) => [person.organizationId, person.role])).toEqual([
      ["A", "admin"],
      ["B", "member"],
    ]);
    expect(sent[0]?.input).toMatchObject({ IndexName: "byPerson" });
    expect(sent[0]?.input).not.toHaveProperty("ConsistentRead");
  });
  it("records an imported acceptance once, as it happened, checking only that the product is on", async () => {
    const { client, sent } = fakeClient(() => ({}));
    const terms = {
      organizationId: "ORG1",
      product: "streamlane",
      version: "2026-12-19",
      acceptedAt: "t",
      acceptedBy: "cy",
    };
    await createDynamoStore({ client, ...tables }).recordTerms(terms);
    const [product, row] = itemsOf(sent);
    expect(product?.ConditionCheck).toMatchObject({ TableName: "Organizations" });
    expect(row?.Put).toMatchObject({
      TableName: "Terms",
      Item: { termsKey: { S: "streamlane#2026-12-19" }, acceptedBy: { S: "cy" } },
      ConditionExpression: "attribute_not_exists(#t)",
    });
    expect(itemsOf(sent)).toHaveLength(2);

    const refusing = fakeClient(() => Promise.reject(cancelled(false, true)));
    await expect(createDynamoStore({ client: refusing.client, ...tables }).recordTerms(terms)).rejects.toMatchObject({
      code: "invalid",
    });
  });
  it("removes an organization only once it uses no product, releasing its own address, then its people and terms", async () => {
    const { client, sent } = fakeClient((command) => {
      if (command.name === "GetItemCommand") {
        return {
          Item: {
            organizationId: { S: "ORG1" },
            name: { S: "Acme" },
            slug: { S: "acme" },
            products: { M: {} },
            admins: { N: "1" },
            createdAt: { S: "t" },
          },
        };
      }
      if (command.name === "QueryCommand") {
        return command.input.TableName === "People"
          ? {
              Items: [
                { organizationId: { S: "ORG1" }, personId: { S: "ada" }, role: { S: "admin" }, addedAt: { S: "t" } },
              ],
            }
          : { Items: [] };
      }
      return {};
    });
    await createDynamoStore({ client, ...tables }).removeOrganization("ORG1");
    const transaction = sent.find((command) => command.name === "TransactWriteItemsCommand");
    const [row, slug] = (transaction?.input.TransactItems ?? []) as Record<string, Record<string, unknown>>[];
    expect(row?.Delete).toMatchObject({ TableName: "Organizations", ConditionExpression: "size(products) = :none" });
    expect(slug?.Delete).toMatchObject({
      TableName: "Slugs",
      Key: { slug: { S: "acme" } },
      ConditionExpression: "#o = :o",
    });
    expect(
      sent.filter((command) => command.name === "DeleteItemCommand").map((command) => command.input.TableName),
    ).toEqual(["People"]);
  });
});
