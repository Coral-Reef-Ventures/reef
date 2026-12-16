import {
  ConditionalCheckFailedException,
  type DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  type QueryCommandOutput,
} from "@aws-sdk/client-dynamodb";

import { normalizedEmail, type PersonStore } from "./person";

/** The people table's key, and the sign-ins table's key, sparse index and its key. */
export const tableKeys = {
  person: "personId",
  identity: "identity",
  verifiedEmailIndex: "byVerifiedEmail",
  verifiedEmail: "verifiedEmail",
  personIndex: "byPerson",
} as const;

export type DynamoStoreConfig = {
  client: DynamoDBClient;
  /** The table of people, keyed by `personId`. */
  peopleTable: string;
  /** The table of sign-ins, keyed by `identity` (issuer#subject), with the sparse index `byVerifiedEmail`. */
  identitiesTable: string;
};

const names = { "#k": tableKeys.identity };

/**
 * People and their sign-ins in DynamoDB. A sign-in row carries `verifiedEmail` only when the sign-in service vouched for
 * the email, so the `byVerifiedEmail` index holds vouched emails alone, and an unvouched one is never found there. A
 * link is a conditional put: the first sign-in to link wins, and a second that arrives at once reads the first's.
 */
export const createDynamoStore = ({ client, peopleTable, identitiesTable }: DynamoStoreConfig): PersonStore => {
  const linkedPerson = async (identity: string) => {
    const result = await client.send(
      new GetItemCommand({
        TableName: identitiesTable,
        Key: { [tableKeys.identity]: { S: identity } },
        ConsistentRead: true,
      }),
    );
    return result.Item?.[tableKeys.person]?.S;
  };
  return {
    linkedPerson,
    personWithVerifiedEmail: async (email) => {
      const result = await client.send(
        new QueryCommand({
          TableName: identitiesTable,
          IndexName: tableKeys.verifiedEmailIndex,
          KeyConditionExpression: "#e = :e",
          ExpressionAttributeNames: { "#e": tableKeys.verifiedEmail },
          ExpressionAttributeValues: { ":e": { S: normalizedEmail(email) } },
          Limit: 1,
        }),
      );
      return result.Items?.[0]?.[tableKeys.person]?.S;
    },
    addPerson: async (personId, at) => {
      try {
        await client.send(
          new PutItemCommand({
            TableName: peopleTable,
            Item: { [tableKeys.person]: { S: personId }, createdAt: { S: at } },
            ConditionExpression: "attribute_not_exists(#p)",
            ExpressionAttributeNames: { "#p": tableKeys.person },
          }),
        );
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) {
          throw error;
        }
      }
    },
    link: async (identity, personId, signIn, at) => {
      const email = signIn.email ? normalizedEmail(signIn.email) : "";
      try {
        await client.send(
          new PutItemCommand({
            TableName: identitiesTable,
            Item: {
              [tableKeys.identity]: { S: identity },
              [tableKeys.person]: { S: personId },
              issuer: { S: signIn.issuer },
              subject: { S: signIn.subject },
              linkedAt: { S: at },
              ...(email && { email: { S: email } }),
              ...(email && signIn.emailVerified && { [tableKeys.verifiedEmail]: { S: email } }),
            },
            ConditionExpression: "attribute_not_exists(#k)",
            ExpressionAttributeNames: names,
          }),
        );
        return personId;
      } catch (error) {
        if (!(error instanceof ConditionalCheckFailedException)) {
          throw error;
        }
        const first = await linkedPerson(identity);
        if (!first) {
          throw error;
        }
        return first;
      }
    },
  };
};

/** A way a person signs in: the service that vouches for them, and who they are to it. */
export type PersonSignIn = { issuer: string; subject: string };

/**
 * Every way a person signs in, through the sign-ins table's `byPerson` index, so a product can find a person in a
 * sign-in service (a name or a picture) by the person's id alone. The index is eventually consistent: a sign-in linked
 * a moment ago may not be listed yet.
 */
export const createSignInReader = ({
  client,
  identitiesTable,
}: Pick<DynamoStoreConfig, "client" | "identitiesTable">) => ({
  signInsOf: async (personId: string): Promise<PersonSignIn[]> => {
    const found: PersonSignIn[] = [];
    let start: QueryCommandOutput["LastEvaluatedKey"];
    do {
      const page: QueryCommandOutput = await client.send(
        new QueryCommand({
          TableName: identitiesTable,
          IndexName: tableKeys.personIndex,
          KeyConditionExpression: "#p = :p",
          ExpressionAttributeNames: { "#p": tableKeys.person },
          ExpressionAttributeValues: { ":p": { S: personId } },
          ...(start && { ExclusiveStartKey: start }),
        }),
      );
      for (const item of page.Items ?? []) {
        const issuer = item.issuer?.S;
        const subject = item.subject?.S;
        if (issuer && subject) {
          found.push({ issuer, subject });
        }
      }
      start = page.LastEvaluatedKey;
    } while (start);
    return found;
  },
});
