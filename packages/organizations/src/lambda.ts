import process from "node:process";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";

import { createDynamoStore } from "./dynamo-store";
import { createWriterHandler } from "./writer";

/** The family writer as the organizations stack deploys it: its tables come from the environment the stack writes. */
const required = (name: string) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
};

export const handler = createWriterHandler({
  store: createDynamoStore({
    client: new DynamoDBClient({}),
    organizationsTable: required("ORGANIZATIONS_TABLE"),
    slugsTable: required("SLUGS_TABLE"),
    peopleTable: required("PEOPLE_TABLE"),
    termsTable: required("TERMS_TABLE"),
  }),
});
