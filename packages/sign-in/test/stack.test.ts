import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";

import { olderVersionProblem, SignInStack, signInVersion } from "../src/stack";

const pool = "arn:aws:cognito-idp:us-east-2:123456789012:userpool/us-east-2_OLD";

const synth = () => {
  // No stack is bundled: the test reads the template, not the function's code.
  const app = new App({ context: { "aws:cdk:bundling-stacks": [] } });
  const stack = new SignInStack(app, "SignIn", {
    env: { account: "123456789012", region: "us-east-2" },
    parameterPrefix: "/family/sign-in/test",
    userPoolArns: [pool],
    adoptSubjectFrom: ["https://cognito-idp.us-east-2.amazonaws.com/us-east-2_OLD"],
  });
  return Template.fromStack(stack);
};

describe("SignInStack", () => {
  const template = synth();

  it("keeps both tables whatever happens to the stack", () => {
    const tables = template.findResources("AWS::DynamoDB::GlobalTable");
    expect(Object.keys(tables)).toHaveLength(2);
    for (const table of Object.values(tables)) {
      expect(table.DeletionPolicy).toBe("Retain");
      expect(table.UpdateReplacePolicy).toBe("Retain");
      expect(table.Properties.Replicas[0].DeletionProtectionEnabled).toBe(true);
      expect(table.Properties.Replicas[0].PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled).toBe(true);
    }
  });

  it("finds a person by a vouched email through a sparse index of its own", () => {
    template.hasResourceProperties("AWS::DynamoDB::GlobalTable", {
      KeySchema: [{ AttributeName: "identity", KeyType: "HASH" }],
      GlobalSecondaryIndexes: [
        Match.objectLike({
          IndexName: "byVerifiedEmail",
          KeySchema: [{ AttributeName: "verifiedEmail", KeyType: "HASH" }],
          Projection: { ProjectionType: "INCLUDE", NonKeyAttributes: ["personId"] },
        }),
      ],
    });
  });

  it("lets each named user pool invoke the trigger, and tells it which issuers to adopt", () => {
    template.hasResourceProperties("AWS::Lambda::Permission", {
      Principal: "cognito-idp.amazonaws.com",
      SourceArn: pool,
      Action: "lambda:InvokeFunction",
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Runtime: "nodejs22.x",
      Architectures: ["arm64"],
      Environment: {
        Variables: Match.objectLike({
          ADOPT_SUBJECT_FROM: JSON.stringify(["https://cognito-idp.us-east-2.amazonaws.com/us-east-2_OLD"]),
        }),
      },
    });
  });

  it("publishes its names and its version under the prefix", () => {
    for (const name of ["people-table", "identities-table", "trigger-arn", "version"]) {
      template.hasResourceProperties("AWS::SSM::Parameter", { Name: `/family/sign-in/test/${name}` });
    }
    template.hasResourceProperties("AWS::SSM::Parameter", {
      Name: "/family/sign-in/test/version",
      Value: signInVersion,
    });
  });

  it("alarms on any failure, since a failure refuses a sign-in", () => {
    template.hasResourceProperties("AWS::CloudWatch::Alarm", { Threshold: 1, MetricName: "Errors" });
  });
});

describe("olderVersionProblem", () => {
  it("lets a first deploy, the same version or a newer one go ahead", () => {
    expect(olderVersionProblem(undefined, "0.8.0")).toBeUndefined();
    expect(olderVersionProblem("0.8.0", "0.8.0")).toBeUndefined();
    expect(olderVersionProblem("0.8.0", "0.9.0")).toBeUndefined();
    expect(olderVersionProblem("0.8.9", "0.10.0")).toBeUndefined();
  });

  it("refuses an older version, naming both", () => {
    expect(olderVersionProblem("0.9.0", "0.8.5")).toContain("at 0.9.0; this deploy has 0.8.5");
    expect(olderVersionProblem("1.0.0", "0.99.0")).toBeDefined();
  });
});
