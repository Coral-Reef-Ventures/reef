import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";

import { defaultDomainPrefix, olderVersionProblem, parsePoolSettings, SignInStack, signInVersion } from "../src/stack";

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
        Match.objectLike({
          IndexName: "byPerson",
          KeySchema: [{ AttributeName: "personId", KeyType: "HASH" }],
          Projection: { ProjectionType: "INCLUDE", NonKeyAttributes: ["issuer", "subject"] },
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

const synthWithPool = (pool: ConstructorParameters<typeof SignInStack>[2]["pool"]) => {
  const app = new App({ context: { "aws:cdk:bundling-stacks": [] } });
  const stack = new SignInStack(app, "SignInWithPool", {
    env: { account: "123456789012", region: "us-east-2" },
    parameterPrefix: "/family/sign-in/test",
    userPoolArns: [pool === undefined ? "" : "arn:aws:cognito-idp:us-east-2:123456789012:userpool/*"],
    ...(pool && { pool }),
  });
  return Template.fromStack(stack);
};

describe("the family pool", () => {
  const template = synthWithPool({
    domain: { name: "account.example.com", certificateArn: "arn:aws:acm:us-east-1:123456789012:certificate/abc" },
    google: { secretName: "/family/sign-in/test/google" },
  });

  it("is kept whatever happens to the stack, on Essentials, signing in by email, signed up only by admins", () => {
    const pools = template.findResources("AWS::Cognito::UserPool");
    expect(Object.keys(pools)).toHaveLength(1);
    const [pool] = Object.values(pools);
    expect(pool?.DeletionPolicy).toBe("Retain");
    expect(pool?.Properties.DeletionProtection).toBe("ACTIVE");
    expect(pool?.Properties.UserPoolTier).toBe("ESSENTIALS");
    expect(pool?.Properties.UsernameAttributes).toEqual(["email"]);
    expect(pool?.Properties.AdminCreateUserConfig.AllowAdminCreateUserOnly).toBe(true);
  });

  it("runs the person trigger at version 2, and its own sign-up and sign-in triggers", () => {
    template.hasResourceProperties("AWS::Cognito::UserPool", {
      LambdaConfig: Match.objectLike({
        PreTokenGenerationConfig: Match.objectLike({ LambdaVersion: "V2_0" }),
        PreSignUp: Match.anyValue(),
        PostAuthentication: Match.anyValue(),
      }),
    });
  });

  it("signs in at its own address and through Google, from a secret, mapping the verified email", () => {
    template.hasResourceProperties("AWS::Cognito::UserPoolDomain", {
      Domain: "account.example.com",
      CustomDomainConfig: { CertificateArn: "arn:aws:acm:us-east-1:123456789012:certificate/abc" },
    });
    template.hasResourceProperties("AWS::Cognito::UserPoolIdentityProvider", {
      ProviderName: "Google",
      AttributeMapping: Match.objectLike(Object.fromEntries([["email_verified", "email_verified"]])),
    });
    expect(JSON.stringify(template.toJSON())).toContain(
      "{{resolve:secretsmanager:/family/sign-in/test/google:SecretString:clientSecret::}}",
    );
  });

  it("publishes what a product's clients need", () => {
    for (const name of ["user-pool-id", "user-pool-arn", "oauth-domain", "google", "post-authentication-role-arn"]) {
      template.hasResourceProperties("AWS::SSM::Parameter", { Name: `/family/sign-in/test/${name}` });
    }
    template.hasResourceProperties("AWS::SSM::Parameter", {
      Name: "/family/sign-in/test/oauth-domain",
      Value: "account.example.com",
    });
  });

  it("signs in at a Cognito address of its own where the environment has no domain, without Google", () => {
    const bare = synthWithPool({});
    bare.hasResourceProperties("AWS::Cognito::UserPoolDomain", {
      Domain: defaultDomainPrefix("123456789012", "/family/sign-in/test"),
    });
    bare.resourceCountIs("AWS::Cognito::UserPoolIdentityProvider", 0);
    expect(defaultDomainPrefix("123456789012", "/family/sign-in/test")).toMatch(/^family-[0-9a-f]{16}$/);
  });

  it("makes no pool unless it is asked for one", () => {
    synthWithPool(undefined).resourceCountIs("AWS::Cognito::UserPool", 0);
  });

  it("reads its settings from one published value, and refuses a half-given domain", () => {
    expect(parsePoolSettings(undefined)).toBeUndefined();
    expect(parsePoolSettings('{"google":{"secretName":"g"}}')).toEqual({ google: { secretName: "g" } });
    expect(() => parsePoolSettings('{"domain":{"name":"a.example.com"}}')).toThrow("certificateArn");
  });
});
