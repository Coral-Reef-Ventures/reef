/**
 * The family's organizations: a company, its address, the products it uses, its people with their organization role,
 * and the terms it accepted for each product. Products are named by the key each passes, never here.
 */

/** An organization's immutable id: a ULID for a new one, or the id a product already gave it. */
export type OrganizationId = string;

/** A family person, as the family sign-in issues them (`person_id`). */
export type PersonId = string;

/**
 * A person's role in an organization. An admin manages its people and accepts each product's terms for it; a member
 * reaches each product it uses with that product's default role. Every finer role is the product's own.
 */
export type OrganizationRole = "admin" | "member";

export const organizationRoles: readonly OrganizationRole[] = ["admin", "member"];

export type Organization = {
  organizationId: OrganizationId;
  name: string;
  /** Its address, claimed for the whole family: `acme` in acme.<product's domain>. */
  slug: string;
  /** Each product it uses, by the product's key, with when it was turned on. */
  products: Record<string, string>;
  /** How many of its people are admins; never fewer than one once it has any. */
  admins: number;
  createdAt: string;
};

export type OrganizationPerson = {
  organizationId: OrganizationId;
  personId: PersonId;
  role: OrganizationRole;
  addedAt: string;
};

/** One acceptance of one version of one product's terms, kept: a later version is a row of its own. */
export type OrganizationTerms = {
  organizationId: OrganizationId;
  product: string;
  version: string;
  acceptedAt: string;
  acceptedBy: PersonId;
};

const slugPattern = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

/**
 * Addresses no organization may take in any product. Each product refuses its own name and anything else it keeps
 * for itself before it asks the family writer, since this package names no product.
 */
export const reservedSlugs: readonly string[] = [
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "billing",
  "blog",
  "cdn",
  "docs",
  "help",
  "login",
  "mail",
  "mcp",
  "signin",
  "signup",
  "static",
  "status",
  "support",
  "www",
];

/** Why a slug cannot be an organization's address, or undefined when it can. */
export const slugProblem = (slug: string): string | undefined => {
  if (!slugPattern.test(slug)) {
    return "An address is 3–30 lowercase letters, digits, or hyphens, and starts and ends with a letter or digit";
  }
  if (slug.includes("--")) {
    return "An address cannot contain two hyphens in a row";
  }
  if (reservedSlugs.includes(slug)) {
    return `${slug} is reserved`;
  }
  return;
};

/** Why a name cannot be an organization's, or undefined when it can. */
export const nameProblem = (name: string): string | undefined => {
  const trimmed = name.trim();
  if (!trimmed) {
    return "An organization needs a name";
  }
  if (trimmed.length > 100) {
    return "An organization's name is at most 100 characters";
  }
  return;
};

const productPattern = /^[a-z][a-z0-9-]{1,30}$/;

/** Why a product's key cannot be used, or undefined when it can: lowercase, as each product names itself. */
export const productProblem = (product: string): string | undefined =>
  productPattern.test(product) ? undefined : `${JSON.stringify(product)} is not a product's key`;

/** Why a version of a product's terms cannot be recorded, or undefined when it can. */
export const versionProblem = (version: string): string | undefined =>
  /^[\w.-]{1,40}$/.test(version) ? undefined : `${JSON.stringify(version)} is not a version of a product's terms`;

/** Why the family writer refused a change, by a fixed code a product can act on. */
export type RefusalCode =
  | "invalid"
  | "slugTaken"
  | "organizationExists"
  | "noOrganization"
  | "productOff"
  | "alreadyInOrganization"
  | "notInOrganization"
  | "notAnAdmin"
  | "lastAdmin";

/** A change the family writer refused: its code, and a sentence saying why. */
export class OrganizationRefusal extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string) {
    super(message);
    this.name = "OrganizationRefusal";
    this.code = code;
  }
}

/** Throws the refusal for the first problem given, if any. */
export const refuseIf = (...problems: (string | undefined)[]) => {
  const problem = problems.find(Boolean);
  if (problem) {
    throw new OrganizationRefusal("invalid", problem);
  }
};
