import process from "node:process";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

import { type ClientRules, clientRulesParameter, parseClientRules } from "./client-rules";
import { createDynamoStore } from "./dynamo-store";
import { createPostAuthHandler, createPreSignUpHandler } from "./pool-triggers";

/**
 * The family pool's two triggers as its stack deploys them: the prefix the products publish their clients' rules
 * under, and the tables, come from each function's environment, which the stack writes.
 */
const required = (name: string) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
};

const ssm = new SSMClient({});
const cached = new Map<string, { rules: ClientRules | undefined; until: number }>();

/** A client's rules, read again at most every five minutes, so a product's change reaches sign-up within that. */
const rulesOf = async (clientId: string) => {
  const hit = cached.get(clientId);
  if (hit && hit.until > Date.now()) {
    return hit.rules;
  }
  const name = clientRulesParameter(required("CLIENT_RULES_PREFIX"), clientId);
  const value = await ssm
    .send(new GetParameterCommand({ Name: name }))
    .then((answer) => answer.Parameter?.Value)
    .catch((error: unknown) => {
      if (error instanceof Error && error.name === "ParameterNotFound") {
        return undefined;
      }
      throw error;
    });
  const rules = parseClientRules(value);
  cached.set(clientId, { rules, until: Date.now() + 5 * 60_000 });
  return rules;
};

export const preSignUp = createPreSignUpHandler({ rulesOf });

const lambda = new LambdaClient({ maxAttempts: 2 });

export const postAuthentication = createPostAuthHandler({
  rulesOf,
  store: createDynamoStore({
    client: new DynamoDBClient({}),
    peopleTable: process.env.PEOPLE_TABLE ?? "",
    identitiesTable: process.env.IDENTITIES_TABLE ?? "",
  }),
  adoptSubjectFrom: JSON.parse(process.env.ADOPT_SUBJECT_FROM ?? "[]") as string[],
  notify: async (functionArn, notice) => {
    await lambda.send(
      new InvokeCommand({ FunctionName: functionArn, InvocationType: "Event", Payload: JSON.stringify(notice) }),
    );
  },
});
