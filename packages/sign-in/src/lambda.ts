import process from "node:process";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";

import { createDynamoStore } from "./dynamo-store";
import { createPreTokenHandler } from "./trigger";

/**
 * The trigger as the family sign-in's stack deploys it: its tables and the issuers it adopts come from the function's
 * environment, which the stack writes.
 */
const required = (name: string) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
};

export const handler = createPreTokenHandler({
  store: createDynamoStore({
    client: new DynamoDBClient({}),
    peopleTable: required("PEOPLE_TABLE"),
    identitiesTable: required("IDENTITIES_TABLE"),
  }),
  adoptSubjectFrom: JSON.parse(process.env.ADOPT_SUBJECT_FROM ?? "[]") as string[],
});
