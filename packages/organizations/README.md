# @coralreefventures/organizations

A family of products' organizations, in one place: each company's address, the products it uses, its people with their
organization role, and the terms it accepted for each product. Every product keeps a copy and reads its copy, so nothing
here is on a request path; changes go through one writer and reach every product as events.

Why: a person is already the family's (`@coralreefventures/sign-in`), but a company was each product's, so a customer
of two products was two customers, with two lists of people and two acceptances. Streamlane ADR 0167 records the
decision.

## What it holds

| Table | Key | What |
| --- | --- | --- |
| Organizations | `organizationId` | The name, the address (`slug`), the products it uses with when each was turned on, and how many admins it has |
| Slugs | `slug` | Each address, claimed once for the whole family |
| People | `organizationId`, `personId` | Each person's role, `admin` or `member`; the `byPerson` index lists a person's organizations |
| Terms | `organizationId`, `termsKey` | Each acceptance of a version of a product's terms (`<product>#<version>`), when and by whom |

A person is their family `person_id`. A product is named by the key it passes (`streamlane`, say); nothing here names
one. An admin manages the organization's people and accepts each product's terms for it; a member reaches each product
with that product's default role. Every finer role is the product's own.

## Deploying it

`./stack` is `OrganizationsStack`: the four tables, retained, protected from deletion and recoverable to a point in
time; the writer; and an EventBridge bus, which pipes carry each table's changes to (the slugs table's excepted: a claim
only ever comes with its organization). It publishes its names under an SSM prefix: `<prefix>/organizations-table`,
`/slugs-table`, `/people-table`, `/terms-table`, `/writer-arn`, `/event-bus-name`, `/event-bus-arn` and `/version`.
Each product deploys it in each environment after the family sign-in and before its own backends, under one stack
name, and asks `olderVersionProblem` first, so no deploy takes it back to an older version.

```ts
import { OrganizationsStack } from "@coralreefventures/organizations/stack";

new OrganizationsStack(app, "FamilyOrganizations", { parameterPrefix: "/family/organizations/main" });
```

## Changing an organization

A product's backend invokes the writer (`<prefix>/writer-arn`) with IAM, never with a person's token, after it has
checked that the person it acts for may ask: the writer records; it does not authorize.

```ts
{ action: "createOrganization", name: "Acme", slug: "acme", products: ["streamlane"], firstAdmin: "<person_id>" }
{ action: "addPerson", organizationId, personId, role: "member" }
{ action: "acceptTerms", organizationId, product: "streamlane", version: "2026-12-01", personId }
```

It answers `{ ok: true, organization, people, terms }`, or a refusal as data, `{ ok: false, refusal, message }`, by a
fixed code: `slugTaken`, `noOrganization`, `alreadyInOrganization`, `notInOrganization`, `lastAdmin` (an organization
keeps at least one admin), `notAnAdmin` (only an admin accepts terms), `productOff` or `invalid`. An existing
organization keeps its id: pass `organizationId`. Each product refuses its own name and the addresses it keeps for
itself before it asks; `slugProblem` refuses the rest.

An organization a product already has comes in whole with `importOrganization` (since 0.15.0), for the product's
one-off backfill: its id, address, products, people and accepted terms, each with when it happened.

```ts
{ action: "importOrganization", organizationId, name, slug, createdAt,
  products: { streamlane: "<when it was turned on>" },
  people: [{ personId, role: "admin", addedAt }],
  terms: [{ product: "streamlane", version: "2026-12-19", acceptedAt, acceptedBy }] }
```

Each acceptance is recorded as it happened, whoever made it and whatever their role now. Run again, it adds the people,
products and acceptances the family lacks and leaves alone what it holds, so the backfill can run on every deploy until
it is retired; an organization already in the family at another address is refused.

A product that stops using an organization, or undoes one it has just created when its own write fails after the
family's, sends `{ action: "removeProduct", organizationId, product }` (since 0.16.0). The product comes off; an
organization left using none is removed, its address free again and its people and terms gone, and the answer is
`{ ok: true }` alone. An organization another product still uses keeps everything.

## Keeping a copy

A product adds a rule on the bus (`<prefix>/event-bus-name`) for `source: ["family.organizations"]` and sends it to a
function that applies each change to its own rows: `changeFrom(event)` reads one into `{ kind, removed, ... }`. A lost
event is mended by reconciling from the tables, which the product may read, on deploy and on demand. `createMemoryStore`
refuses what the DynamoDB store refuses, for a product's own tests.
