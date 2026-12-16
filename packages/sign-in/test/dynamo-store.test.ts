import {
  ConditionalCheckFailedException,
  type DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
} from "@aws-sdk/client-dynamodb";
import { describe, expect, it } from "vitest";

import { createDynamoStore, createSignInReader } from "../src/dynamo-store";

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

/** The SDK's own name for its response metadata, which the naming rule would refuse as a literal key. */
const metadata = Object.fromEntries([["$metadata", {}]]) as { $metadata: object };
const conflict = () => new ConditionalCheckFailedException({ message: "exists", ...metadata });
const tables = { peopleTable: "People", identitiesTable: "SignIns" };
const signIn = { issuer: "iss", subject: "s", email: " Ada@Example.com ", emailVerified: true };

describe("createDynamoStore", () => {
  it("reads a link consistently, by the sign-in's key", async () => {
    const { client, sent } = fakeClient(() => ({ Item: { personId: { S: "p1" } } }));
    expect(await createDynamoStore({ client, ...tables }).linkedPerson("iss#s")).toBe("p1");
    expect(sent[0]).toMatchObject({
      name: GetItemCommand.name,
      input: { TableName: "SignIns", Key: { identity: { S: "iss#s" } }, ConsistentRead: true },
    });
  });

  it("finds a vouched email through its index, as compared", async () => {
    const { client, sent } = fakeClient(() => ({ Items: [{ personId: { S: "p1" } }] }));
    expect(await createDynamoStore({ client, ...tables }).personWithVerifiedEmail(" ADA@example.com")).toBe("p1");
    expect(sent[0]).toMatchObject({
      name: QueryCommand.name,
      input: { IndexName: "byVerifiedEmail", ExpressionAttributeValues: { ":e": { S: "ada@example.com" } } },
    });
  });

  it("writes a vouched email to the index and an unvouched one only as the sign-in's email", async () => {
    const { client, sent } = fakeClient(() => ({}));
    const store = createDynamoStore({ client, ...tables });
    await store.link("iss#s", "p1", signIn, "t");
    await store.link("iss#u", "p2", { ...signIn, subject: "u", emailVerified: false }, "t");
    const [vouched, unvouched] = sent.map((entry) => entry.input.Item as Record<string, unknown>);
    expect(vouched).toMatchObject({ verifiedEmail: { S: "ada@example.com" }, email: { S: "ada@example.com" } });
    expect(unvouched).toMatchObject({ email: { S: "ada@example.com" } });
    expect(unvouched).not.toHaveProperty("verifiedEmail");
    expect(sent[0]?.input.ConditionExpression).toBe("attribute_not_exists(#k)");
  });

  it("answers the first link when another sign-in linked it at the same moment", async () => {
    const { client } = fakeClient((command) => {
      if (command.name === PutItemCommand.name) {
        throw conflict();
      }
      return { Item: { personId: { S: "first" } } };
    });
    expect(await createDynamoStore({ client, ...tables }).link("iss#s", "second", signIn, "t")).toBe("first");
  });

  it("adds a person once, and a second add is no error", async () => {
    const { client, sent } = fakeClient(() => {
      throw conflict();
    });
    await expect(createDynamoStore({ client, ...tables }).addPerson("p1", "t")).resolves.toBeUndefined();
    expect(sent[0]?.input).toMatchObject({ TableName: "People", ConditionExpression: "attribute_not_exists(#p)" });
  });

  it("lets any other failure through", async () => {
    const { client } = fakeClient(() => {
      throw new Error("throttled");
    });
    await expect(createDynamoStore({ client, ...tables }).addPerson("p1", "t")).rejects.toThrow("throttled");
  });
});

describe("createSignInReader", () => {
  it("lists every way a person signs in, through the by-person index, page by page", async () => {
    let pages = 0;
    const { client, sent } = fakeClient(() => {
      pages += 1;
      return pages === 1
        ? { Items: [{ issuer: { S: "old" }, subject: { S: "p1" } }], LastEvaluatedKey: { identity: { S: "old#p1" } } }
        : { Items: [{ issuer: { S: "family" }, subject: { S: "s2" } }, { issuer: { S: "broken" } }] };
    });
    expect(await createSignInReader({ client, identitiesTable: "SignIns" }).signInsOf("p1")).toEqual([
      { issuer: "old", subject: "p1" },
      { issuer: "family", subject: "s2" },
    ]);
    expect(sent[0]).toMatchObject({
      name: QueryCommand.name,
      input: { IndexName: "byPerson", ExpressionAttributeValues: { ":p": { S: "p1" } } },
    });
    expect(sent[1]?.input.ExclusiveStartKey).toEqual({ identity: { S: "old#p1" } });
  });
});
