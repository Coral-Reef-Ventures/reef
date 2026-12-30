import { readFileSync } from "node:fs";
import path from "node:path";

import { Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { Alarm, ComparisonOperator, TreatMissingData } from "aws-cdk-lib/aws-cloudwatch";
import { AttributeType, Billing, ProjectionType, StreamViewType, TableV2 } from "aws-cdk-lib/aws-dynamodb";
import { EventBus } from "aws-cdk-lib/aws-events";
import { Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { CfnPipe } from "aws-cdk-lib/aws-pipes";
import { StringParameter } from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";

import { tableKeys } from "./dynamo-store";
import { detailTypes, eventSource } from "./events";

/** The version of this package, which the stack records so a deploy never takes it backwards. */
export const organizationsVersion: string = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8"),
).version;

export type OrganizationsStackProps = StackProps & {
  /**
   * Where the stack publishes its names, one SSM parameter each: `<prefix>/organizations-table`, `/slugs-table`,
   * `/people-table`, `/terms-table`, `/writer-arn`, `/event-bus-name`, `/event-bus-arn` and `/version`. One per
   * environment, the same for every product that deploys it.
   */
  parameterPrefix: string;
  /** Where the bundler finds the consumer's lockfile, when it cannot find it from this package's directory. */
  depsLockFilePath?: string;
  projectRoot?: string;
};

/**
 * The family's organizations (Streamlane ADR 0168): four tables kept whatever happens to the stack (retained, protected
 * from deletion, recoverable to a point in time), the writer every product invokes with IAM to change them, and a bus
 * that carries each change, piped from the tables' streams, for each product to apply to its own copy. Nothing here is
 * on a product's request path: a product reads its copy, and reconciles it from the tables when it must.
 */
export class OrganizationsStack extends Stack {
  readonly organizations: TableV2;
  readonly slugs: TableV2;
  readonly people: TableV2;
  readonly terms: TableV2;
  readonly writer: NodejsFunction;
  readonly bus: EventBus;

  constructor(scope: Construct, id: string, props: OrganizationsStackProps) {
    super(scope, id, props);
    const kept = {
      billing: Billing.onDemand(),
      removalPolicy: RemovalPolicy.RETAIN,
      deletionProtection: true,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
    };
    const streamed = { ...kept, dynamoStream: StreamViewType.NEW_AND_OLD_IMAGES };
    this.organizations = new TableV2(this, "Organizations", {
      ...streamed,
      partitionKey: { name: tableKeys.organization, type: AttributeType.STRING },
    });
    // A claim only ever comes with its organization, whose own event carries the slug, so it has no stream.
    this.slugs = new TableV2(this, "Slugs", {
      ...kept,
      partitionKey: { name: tableKeys.slug, type: AttributeType.STRING },
    });
    this.people = new TableV2(this, "People", {
      ...streamed,
      partitionKey: { name: tableKeys.organization, type: AttributeType.STRING },
      sortKey: { name: tableKeys.person, type: AttributeType.STRING },
      globalSecondaryIndexes: [
        {
          indexName: tableKeys.personIndex,
          partitionKey: { name: tableKeys.person, type: AttributeType.STRING },
          sortKey: { name: tableKeys.organization, type: AttributeType.STRING },
          projectionType: ProjectionType.ALL,
        },
      ],
    });
    this.terms = new TableV2(this, "Terms", {
      ...streamed,
      partitionKey: { name: tableKeys.organization, type: AttributeType.STRING },
      sortKey: { name: tableKeys.terms, type: AttributeType.STRING },
    });

    this.writer = new NodejsFunction(this, "Writer", {
      entry: path.join(import.meta.dirname, "lambda.ts"),
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      logGroup: new LogGroup(this, "WriterLogs", { retention: RetentionDays.ONE_MONTH }),
      environment: {
        ORGANIZATIONS_TABLE: this.organizations.tableName,
        SLUGS_TABLE: this.slugs.tableName,
        PEOPLE_TABLE: this.people.tableName,
        TERMS_TABLE: this.terms.tableName,
      },
      ...(props.depsLockFilePath && { depsLockFilePath: props.depsLockFilePath }),
      ...(props.projectRoot && { projectRoot: props.projectRoot }),
      bundling: { externalModules: ["@aws-sdk/*"], minify: true },
    });
    for (const table of [this.organizations, this.slugs, this.people, this.terms]) {
      table.grantReadWriteData(this.writer);
    }
    // A refusal is an answer, not an error, so any error is a failure worth knowing about.
    new Alarm(this, "WriterErrors", {
      metric: this.writer.metricErrors({ period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });

    this.bus = new EventBus(this, "Bus");
    const pipeRole = new Role(this, "PipeRole", { assumedBy: new ServicePrincipal("pipes.amazonaws.com") });
    this.bus.grantPutEventsTo(pipeRole);
    // Every grant first, and each pipe after the role and its policy: a pipe checks at creation that its role can read
    // the stream, so a pipe created before the policy fails and rolls the stack back (found deploying Streamlane's).
    for (const table of [this.organizations, this.people, this.terms]) {
      table.grantStreamRead(pipeRole);
    }
    const pipe = (id: string, table: TableV2, detailType: string) => {
      const created = new CfnPipe(this, id, {
        roleArn: pipeRole.roleArn,
        source: table.tableStreamArn ?? "",
        sourceParameters: {
          dynamoDbStreamParameters: { startingPosition: "TRIM_HORIZON", batchSize: 1 },
        },
        target: this.bus.eventBusArn,
        targetParameters: { eventBridgeEventBusParameters: { source: eventSource, detailType } },
      });
      created.node.addDependency(pipeRole);
      return created;
    };
    pipe("OrganizationEvents", this.organizations, detailTypes.organization);
    pipe("PersonEvents", this.people, detailTypes.person);
    pipe("TermsEvents", this.terms, detailTypes.terms);

    const publish = (name: string, value: string) =>
      new StringParameter(this, `Param-${name}`, {
        parameterName: `${props.parameterPrefix}/${name}`,
        stringValue: value,
      });
    publish("organizations-table", this.organizations.tableName);
    publish("slugs-table", this.slugs.tableName);
    publish("people-table", this.people.tableName);
    publish("terms-table", this.terms.tableName);
    publish("writer-arn", this.writer.functionArn);
    publish("event-bus-name", this.bus.eventBusName);
    publish("event-bus-arn", this.bus.eventBusArn);
    publish("version", organizationsVersion);
  }
}

const parts = (version: string) => version.split("-")[0]?.split(".").map(Number) ?? [];

/**
 * Why a deploy of `deploying` must not go ahead over the version a stack records, or undefined: every product deploys
 * the one stack, each from the version it pins, and an older one would take another's changes away.
 */
export const olderVersionProblem = (deployed: string | undefined, deploying: string) => {
  if (!deployed) {
    return;
  }
  const [a, b] = [parts(deployed), parts(deploying)];
  for (const index of [0, 1, 2]) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) {
      return right < left
        ? `The family organizations are at ${deployed}; this deploy has ${deploying}. Update @coralreefventures/organizations first.`
        : undefined;
    }
  }
  return;
};
