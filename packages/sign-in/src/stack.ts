import { readFileSync } from "node:fs";
import path from "node:path";

import { Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { Alarm, ComparisonOperator, TreatMissingData } from "aws-cdk-lib/aws-cloudwatch";
import { AttributeType, Billing, ProjectionType, TableV2 } from "aws-cdk-lib/aws-dynamodb";
import { ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { StringParameter } from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";

import { tableKeys } from "./dynamo-store";

/** The version of this package, which the stack records so a deploy never takes it backwards. */
export const signInVersion: string = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8"),
).version;

export type SignInStackProps = StackProps & {
  /**
   * Where the stack publishes its names, one SSM parameter each: `<prefix>/people-table`, `/identities-table`,
   * `/trigger-arn` and `/version`. One per environment, the same for every product that deploys it.
   */
  parameterPrefix: string;
  /** User pools whose tokens the trigger issues: each may invoke it. */
  userPoolArns: readonly string[];
  /** Issuers whose subjects already are people's ids (a product's people from before the family sign-in). */
  adoptSubjectFrom?: readonly string[];
  /** Where the bundler finds the consumer's lockfile, when it cannot find it from this package's directory. */
  depsLockFilePath?: string;
  projectRoot?: string;
};

/**
 * The family sign-in: the people and sign-ins tables, kept whatever happens to the stack (retained, protected from
 * deletion, recoverable to a point in time), and the pre-token-generation trigger every user pool of the family runs.
 * A product's user pool names the trigger by `<prefix>/trigger-arn`, with version `V2_0`.
 */
export class SignInStack extends Stack {
  readonly people: TableV2;
  readonly identities: TableV2;
  readonly trigger: NodejsFunction;

  constructor(scope: Construct, id: string, props: SignInStackProps) {
    super(scope, id, props);
    const kept = {
      billing: Billing.onDemand(),
      removalPolicy: RemovalPolicy.RETAIN,
      deletionProtection: true,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
    };
    this.people = new TableV2(this, "People", {
      ...kept,
      partitionKey: { name: tableKeys.person, type: AttributeType.STRING },
    });
    this.identities = new TableV2(this, "SignIns", {
      ...kept,
      partitionKey: { name: tableKeys.identity, type: AttributeType.STRING },
      globalSecondaryIndexes: [
        {
          indexName: tableKeys.verifiedEmailIndex,
          partitionKey: { name: tableKeys.verifiedEmail, type: AttributeType.STRING },
          projectionType: ProjectionType.INCLUDE,
          nonKeyAttributes: [tableKeys.person],
        },
      ],
    });

    this.trigger = new NodejsFunction(this, "PreToken", {
      entry: path.join(import.meta.dirname, "lambda.ts"),
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(5),
      logGroup: new LogGroup(this, "PreTokenLogs", { retention: RetentionDays.ONE_MONTH }),
      environment: {
        PEOPLE_TABLE: this.people.tableName,
        IDENTITIES_TABLE: this.identities.tableName,
        ADOPT_SUBJECT_FROM: JSON.stringify(props.adoptSubjectFrom ?? []),
      },
      ...(props.depsLockFilePath && { depsLockFilePath: props.depsLockFilePath }),
      ...(props.projectRoot && { projectRoot: props.projectRoot }),
      bundling: { externalModules: ["@aws-sdk/*"], minify: true },
    });
    this.people.grantReadWriteData(this.trigger);
    this.identities.grantReadWriteData(this.trigger);
    for (const [index, sourceArn] of props.userPoolArns.entries()) {
      this.trigger.addPermission(`UserPool${index}`, {
        principal: new ServicePrincipal("cognito-idp.amazonaws.com"),
        sourceArn,
      });
    }
    // A failure refuses a sign-in, so any is worth knowing about.
    new Alarm(this, "PreTokenErrors", {
      metric: this.trigger.metricErrors({ period: Duration.minutes(5) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });

    const publish = (name: string, value: string) =>
      new StringParameter(this, `Param-${name}`, {
        parameterName: `${props.parameterPrefix}/${name}`,
        stringValue: value,
      });
    publish("people-table", this.people.tableName);
    publish("identities-table", this.identities.tableName);
    publish("trigger-arn", this.trigger.functionArn);
    publish("version", signInVersion);
  }
}

const parts = (version: string) => version.split("-")[0]?.split(".").map(Number) ?? [];

/**
 * Why a deploy of `deploying` must not go ahead over the version a stack records, or undefined: two products deploy
 * the one stack, each from the version it pins, and an older one would take the other's changes away.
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
        ? `The family sign-in is at ${deployed}; this deploy has ${deploying}. Update @coralreefventures/sign-in first.`
        : undefined;
    }
  }
  return;
};
