/**
 * Who a sign-in is. A person is an id the family issues, never a sign-in service's: each way a person signs in (an
 * issuer and the subject it gives them) is linked to that id, so a new sign-in service, a second provider or a
 * replaced sign-in record finds the same person.
 */

/** One sign-in, as the token's issuer and subject say, with the email the sign-in service holds for it. */
export type SignIn = {
  /** The issuer's URL, as a token's `iss` names it. */
  issuer: string;
  /** The issuer's id for the person, a token's `sub`. */
  subject: string;
  email?: string;
  /** Whether the sign-in service vouches for the email. Only a vouched email links a sign-in to someone else's person. */
  emailVerified: boolean;
};

/** What a person is looked up and linked in. A store answers a `link` with the person the sign-in ends up linked to. */
export type PersonStore = {
  /** The person a sign-in is linked to, if any. */
  linkedPerson: (identity: string) => Promise<string | undefined>;
  /** The person a vouched email already belongs to, through any of their sign-ins, if any. */
  personWithVerifiedEmail: (email: string) => Promise<string | undefined>;
  /** Records a new person. Recording one that exists is a no-op. */
  addPerson: (personId: string, at: string) => Promise<void>;
  /**
   * Links a sign-in to a person unless it is already linked, and answers the person it is linked to: the given one,
   * or, where another sign-in at the same moment linked it first, that one's.
   */
  link: (identity: string, personId: string, signIn: SignIn, at: string) => Promise<string>;
};

export type ResolveOptions = {
  /**
   * Issuers whose subjects are already people's ids: a sign-in from one with no link yet takes its subject as its
   * person id, before any email is compared, so a person who existed before the family sign-in keeps the id their
   * records already name, even where another of that issuer's subjects has the same email.
   */
  adoptSubjectFrom?: readonly string[];
  /** Issues a new person id; a ULID unless a test gives another. */
  newId?: () => string;
  /** Now, as an ISO timestamp; the clock unless a test gives another. */
  now?: () => string;
};

/** A sign-in's key: its issuer and subject, which together name one sign-in of one person. */
export const identityKey = (signIn: Pick<SignIn, "issuer" | "subject">) => `${signIn.issuer}#${signIn.subject}`;

/** An email as it is compared: trimmed and in lower case. */
export const normalizedEmail = (email: string) => email.trim().toLowerCase();

/** A Cognito user pool's issuer URL, as its tokens name it. */
export const userPoolIssuer = (region: string, userPoolId: string) =>
  `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

/**
 * The person a sign-in is: the one it is linked to; else, when the sign-in service vouches for its email, the person
 * who already signed in with that email, now linked; else a new person, whose id is the subject where its issuer's
 * subjects are already people's ids. An email nobody vouched for never joins someone else's person.
 */
export const resolvePerson = async (signIn: SignIn, store: PersonStore, options: ResolveOptions = {}) => {
  const key = identityKey(signIn);
  const linked = await store.linkedPerson(key);
  if (linked) {
    return linked;
  }
  const at = (options.now ?? (() => new Date().toISOString()))();
  // An adopted issuer's subject is already a person, whose records name it: it is never folded into another person
  // that shares its email, which would leave those records behind.
  if (options.adoptSubjectFrom?.includes(signIn.issuer)) {
    await store.addPerson(signIn.subject, at);
    return store.link(key, signIn.subject, signIn, at);
  }
  const email = signIn.email ? normalizedEmail(signIn.email) : "";
  if (signIn.emailVerified && email) {
    const owner = await store.personWithVerifiedEmail(email);
    if (owner) {
      return store.link(key, owner, signIn, at);
    }
  }
  const personId = (options.newId ?? newPersonId)();
  await store.addPerson(personId, at);
  return store.link(key, personId, signIn, at);
};

const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID: 48 bits of milliseconds and 80 random bits, in Crockford's base 32, so ids sort by when they were made. */
export const newPersonId = (time = Date.now(), random: Uint8Array = crypto.getRandomValues(new Uint8Array(10))) => {
  let out = "";
  let t = time;
  for (let i = 0; i < 10; i += 1) {
    out = crockford.charAt(t % 32) + out;
    t = Math.floor(t / 32);
  }
  let bits = 0;
  let value = 0;
  for (const byte of random) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += crockford.charAt((value >> bits) & 31);
    }
    value &= (1 << bits) - 1;
  }
  return out;
};
