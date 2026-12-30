import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";

import { changeFrom, detailTypes, eventSource } from "../src/events";
import { OrganizationsStack, olderVersionProblem, organizationsVersion } from "../src/stack";

const synth = () => {
  // No stack is bundled: the test reads the template, not the function's code.
  const app = new App({ context: { "aws:cdk:bundling-stacks": [] } });
  const stack = new OrganizationsStack(app, "Organizations", {
    env: { account: "123456789012", region: "us-east-2" },
    parameterPrefix: "/family/organizations/test",
  });
  return Template.fromStack(stack);
};

describe("OrganizationsStack", () => {
  const template = synth();

  it("keeps all four tables whatever happens to the stack", () => {
    const tables = template.findResources("AWS::DynamoDB::GlobalTable");
    expect(Object.keys(tables)).toHaveLength(4);
    for (const table of Object.values(tables)) {
      expect(table.DeletionPolicy).toBe("Retain");
      expect(table.UpdateReplacePolicy).toBe("Retain");
      expect(table.Properties.Replicas[0].DeletionProtectionEnabled).toBe(true);
      expect(table.Properties.Replicas[0].PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled).toBe(true);
    }
  });

  it("lists a person's organizations through an index of its own", () => {
    template.hasResourceProperties("AWS::DynamoDB::GlobalTable", {
      KeySchema: [
        { AttributeName: "organizationId", KeyType: "HASH" },
        { AttributeName: "personId", KeyType: "RANGE" },
      ],
      GlobalSecondaryIndexes: [
        Match.objectLike({
          IndexName: "byPerson",
          KeySchema: [
            { AttributeName: "personId", KeyType: "HASH" },
            { AttributeName: "organizationId", KeyType: "RANGE" },
          ],
        }),
      ],
    });
  });

  it("pipes each change of an organization, its people and its terms onto the family's bus", () => {
    const pipes = Object.values(template.findResources("AWS::Pipes::Pipe"));
    expect(pipes.map((pipe) => pipe.Properties.TargetParameters.EventBridgeEventBusParameters)).toEqual([
      { Source: eventSource, DetailType: detailTypes.organization },
      { Source: eventSource, DetailType: detailTypes.person },
      { Source: eventSource, DetailType: detailTypes.terms },
    ]);
    template.resourceCountIs("AWS::Events::EventBus", 1);
  });

  it("creates each pipe only once its role may read every stream, which a pipe checks when it is created", () => {
    const [policy] = Object.entries(template.findResources("AWS::IAM::Policy")).filter(([id]) =>
      id.startsWith("PipeRoleDefaultPolicy"),
    );
    expect(policy).toBeDefined();
    const streams = JSON.stringify(policy?.[1].Properties.PolicyDocument);
    expect(streams.match(/dynamodb:GetRecords/g)).toHaveLength(3);
    expect(streams.match(/StreamArn/g)?.length).toBeGreaterThanOrEqual(3);
    for (const pipe of Object.values(template.findResources("AWS::Pipes::Pipe"))) {
      expect(pipe.DependsOn).toContain(policy?.[0]);
    }
  });

  it("publishes its names and its version under the prefix", () => {
    for (const name of [
      "organizations-table",
      "slugs-table",
      "people-table",
      "terms-table",
      "writer-arn",
      "event-bus-name",
      "event-bus-arn",
      "version",
    ]) {
      template.hasResourceProperties("AWS::SSM::Parameter", { Name: `/family/organizations/test/${name}` });
    }
    template.hasResourceProperties("AWS::SSM::Parameter", {
      Name: "/family/organizations/test/version",
      Value: organizationsVersion,
    });
  });

  it("alarms on any failure of the writer, since a refusal is an answer and not an error", () => {
    template.hasResourceProperties("AWS::CloudWatch::Alarm", { Threshold: 1, MetricName: "Errors" });
  });
});

describe("olderVersionProblem", () => {
  it("lets a first deploy, the same version or a newer one go ahead, and refuses an older one", () => {
    expect(olderVersionProblem(undefined, "0.14.0")).toBeUndefined();
    expect(olderVersionProblem("0.14.0", "0.14.0")).toBeUndefined();
    expect(olderVersionProblem("0.14.0", "0.15.0")).toBeUndefined();
    expect(olderVersionProblem("0.15.0", "0.14.2")).toContain("at 0.15.0; this deploy has 0.14.2");
  });
});

describe("changeFrom", () => {
  const person = { organizationId: { S: "ORG1" }, personId: { S: "ada" }, role: { S: "admin" }, addedAt: { S: "t" } };

  it("reads a person added, and a person removed from the row that was", () => {
    expect(
      changeFrom({
        source: eventSource,
        "detail-type": detailTypes.person,
        detail: { eventName: "INSERT", dynamodb: { NewImage: person } },
      }),
    ).toEqual({
      kind: "person",
      removed: false,
      person: { organizationId: "ORG1", personId: "ada", role: "admin", addedAt: "t" },
    });
    expect(
      changeFrom({
        source: eventSource,
        "detail-type": detailTypes.person,
        detail: { eventName: "REMOVE", dynamodb: { OldImage: person } },
      }),
    ).toMatchObject({ kind: "person", removed: true, person: { personId: "ada" } });
  });

  it("reads an organization with the products it uses", () => {
    const change = changeFrom({
      source: eventSource,
      "detail-type": detailTypes.organization,
      detail: {
        eventName: "MODIFY",
        dynamodb: {
          NewImage: {
            organizationId: { S: "ORG1" },
            name: { S: "Acme" },
            slug: { S: "acme" },
            products: { M: { streamlane: { S: "t1" }, driftline: { S: "t2" } } },
            admins: { N: "2" },
            createdAt: { S: "t0" },
          },
        },
      },
    });
    expect(change).toMatchObject({
      kind: "organization",
      organization: { slug: "acme", products: { streamlane: "t1", driftline: "t2" }, admins: 2 },
    });
  });

  it("answers nothing for an event that is not the family organizations'", () => {
    expect(changeFrom({ source: "aws.s3", "detail-type": detailTypes.person, detail: {} })).toBeUndefined();
    expect(changeFrom({ source: eventSource, "detail-type": "Something else", detail: {} })).toBeUndefined();
  });
});
