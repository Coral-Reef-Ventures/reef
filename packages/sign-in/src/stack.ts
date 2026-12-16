import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Duration, RemovalPolicy, SecretValue, Stack, type StackProps, Token } from "aws-cdk-lib";
import { Certificate } from "aws-cdk-lib/aws-certificatemanager";
import { Alarm, ComparisonOperator, TreatMissingData } from "aws-cdk-lib/aws-cloudwatch";
import {
  AccountRecovery,
  FeaturePlan,
  LambdaVersion,
  ManagedLoginVersion,
  ProviderAttribute,
  UserPool,
  UserPoolIdentityProviderGoogle,
  UserPoolOperation,
} from "aws-cdk-lib/aws-cognito";
import { AttributeType, Billing, ProjectionType, TableV2 } from "aws-cdk-lib/aws-dynamodb";
import { PolicyStatement, ServicePrincipal } from "aws-cdk-lib/aws-iam";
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

/** The environment's settings for the family pool. */
export type PoolSettings = {
  /**
   * The pool's own address, from a certificate in us-east-1, whose DNS records the deployer makes. Without one the pool
   * signs in at a Cognito address, `<domainPrefix>.auth.<region>.amazoncognito.com`.
   */
  domain?: { name: string; certificateArn: string };
  /** The Cognito address's prefix when there is no domain; by default one made from the account and the prefix. */
  domainPrefix?: string;
  /**
   * Google as a way to sign in: the Secrets Manager secret holding `{"clientId": ..., "clientSecret": ...}` of the
   * Google OAuth client, whose redirect URI is `https://<the pool's address>/oauth2/idpresponse`.
   */
  google?: { secretName: string };
};

/** The settings a published parameter holds; undefined for none, and an error for any it cannot read. */
export const parsePoolSettings = (value: string | undefined): PoolSettings | undefined => {
  if (!value) {
    return;
  }
  const parsed = JSON.parse(value) as PoolSettings;
  if (parsed.domain && !(parsed.domain.name && parsed.domain.certificateArn)) {
    throw new Error("A pool's domain needs a name and a certificateArn");
  }
  if (parsed.google && !parsed.google.secretName) {
    throw new Error("A pool's Google needs a secretName");
  }
  return parsed;
};

/** A Cognito address prefix made from the account and the stack's parameter prefix: the same for every deploy. */
export const defaultDomainPrefix = (account: string, parameterPrefix: string) =>
  `family-${createHash("sha256").update(`${account}${parameterPrefix}`).digest("hex").slice(0, 16)}`;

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
  /**
   * The family's own user pool, which every product's people sign in through (Streamlane ADR 0147, decision 7). Its
   * settings are the environment's alone, the same whichever product deploys the stack, so read them from one place
   * (`<prefix>/settings`, `parsePoolSettings`). Each product makes its own app clients in its own stack, against the
   * pool's published id, and publishes each client's rules (`clientRulesParameter`).
   */
  pool?: PoolSettings;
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
  readonly pool?: UserPool;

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
        {
          indexName: tableKeys.personIndex,
          partitionKey: { name: tableKeys.person, type: AttributeType.STRING },
          projectionType: ProjectionType.INCLUDE,
          nonKeyAttributes: ["issuer", "subject"],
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

    if (props.pool) {
      this.pool = this.familyPool(props, props.pool, (name, value) => publish(name, value));
    }
  }

  /** The family pool, its address, Google, and the two triggers that read each product's client rules. */
  private familyPool(props: SignInStackProps, settings: PoolSettings, publish: (name: string, value: string) => void) {
    const pool = new UserPool(this, "Pool", {
      signInAliases: { email: true },
      signInCaseSensitive: false,
      selfSignUpEnabled: false,
      standardAttributes: {
        email: { required: true, mutable: true },
        fullname: { required: false, mutable: true },
        profilePicture: { required: false, mutable: true },
      },
      featurePlan: FeaturePlan.ESSENTIALS,
      accountRecovery: AccountRecovery.NONE,
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    pool.addTrigger(UserPoolOperation.PRE_TOKEN_GENERATION_CONFIG, this.trigger, LambdaVersion.V2_0);

    const poolTrigger = (id: string, handler: string, environment: Record<string, string>) => {
      const fn = new NodejsFunction(this, id, {
        entry: path.join(import.meta.dirname, "pool-lambdas.ts"),
        handler,
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        memorySize: 256,
        timeout: Duration.seconds(5),
        logGroup: new LogGroup(this, `${id}Logs`, { retention: RetentionDays.ONE_MONTH }),
        environment: { CLIENT_RULES_PREFIX: props.parameterPrefix, ...environment },
        ...(props.depsLockFilePath && { depsLockFilePath: props.depsLockFilePath }),
        ...(props.projectRoot && { projectRoot: props.projectRoot }),
        bundling: { externalModules: ["@aws-sdk/*"], minify: true },
      });
      fn.addToRolePolicy(
        new PolicyStatement({
          actions: ["ssm:GetParameter"],
          resources: [
            this.formatArn({
              service: "ssm",
              resource: "parameter",
              resourceName: `${props.parameterPrefix.replace(/^\//, "")}/clients/*`,
            }),
          ],
        }),
      );
      return fn;
    };
    const preSignUp = poolTrigger("PreSignUp", "preSignUp", {});
    const postAuthentication = poolTrigger("PostAuthentication", "postAuthentication", {
      PEOPLE_TABLE: this.people.tableName,
      IDENTITIES_TABLE: this.identities.tableName,
      ADOPT_SUBJECT_FROM: JSON.stringify(props.adoptSubjectFrom ?? []),
    });
    this.people.grantReadWriteData(postAuthentication);
    this.identities.grantReadWriteData(postAuthentication);
    pool.addTrigger(UserPoolOperation.PRE_SIGN_UP, preSignUp);
    pool.addTrigger(UserPoolOperation.POST_AUTHENTICATION, postAuthentication);

    if (settings.google) {
      const secret = (field: string) =>
        SecretValue.secretsManager(settings.google?.secretName ?? "", { jsonField: field });
      const google = new UserPoolIdentityProviderGoogle(this, "Google", {
        userPool: pool,
        clientId: secret("clientId").unsafeUnwrap(),
        clientSecretValue: secret("clientSecret"),
        scopes: ["openid", "email", "profile"],
        attributeMapping: {
          email: ProviderAttribute.GOOGLE_EMAIL,
          emailVerified: ProviderAttribute.GOOGLE_EMAIL_VERIFIED,
          fullname: ProviderAttribute.GOOGLE_NAME,
          profilePicture: ProviderAttribute.GOOGLE_PICTURE,
        },
      });
      google.applyRemovalPolicy(RemovalPolicy.RETAIN);
    }

    let address: string;
    if (settings.domain) {
      pool.addDomain("Domain", {
        customDomain: {
          domainName: settings.domain.name,
          certificate: Certificate.fromCertificateArn(this, "DomainCertificate", settings.domain.certificateArn),
        },
        managedLoginVersion: ManagedLoginVersion.CLASSIC_HOSTED_UI,
      });
      address = settings.domain.name;
    } else {
      if (!settings.domainPrefix && Token.isUnresolved(this.account)) {
        throw new Error("Give the stack its account, or the pool a domainPrefix, to name its Cognito address");
      }
      const domainPrefix = settings.domainPrefix ?? defaultDomainPrefix(this.account, props.parameterPrefix);
      pool.addDomain("Domain", {
        cognitoDomain: { domainPrefix },
        managedLoginVersion: ManagedLoginVersion.CLASSIC_HOSTED_UI,
      });
      address = `${domainPrefix}.auth.${this.region}.amazoncognito.com`;
    }

    publish("user-pool-id", pool.userPoolId);
    publish("user-pool-arn", pool.userPoolArn);
    publish("oauth-domain", address);
    publish("google", settings.google ? "on" : "off");
    // A product lets the pool tell it of sign-ins by granting this role the invoke of its function.
    publish("post-authentication-role-arn", postAuthentication.role?.roleArn ?? "");
    return pool;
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
