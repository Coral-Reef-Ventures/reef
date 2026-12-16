# @coralreefventures/sign-in

One sign-in for a family of products. A person is an id the family issues, never a sign-in service's; each way a person
signs in (an issuer and the subject it gives them) is linked to that id, and a user pool's pre-token-generation trigger
puts it in every token as `person_id`. A new sign-in service, a second provider or a replaced sign-in record then finds
the same person, and nothing that reads a token looks the person up.

```ts
import { createPreTokenHandler } from "@coralreefventures/sign-in";

export const handler = createPreTokenHandler({
  store, // where people and their sign-ins are kept
  adoptSubjectFrom: ["https://cognito-idp.us-east-2.amazonaws.com/us-east-2_EXAMPLE"],
});
```

- **A linked sign-in** is its person.
- **An email the sign-in service vouches for** (`email_verified` is `"true"`) links a first sign-in to the person who
  already signed in with it. An email nobody vouched for never joins someone else's person. Map Google's
  `email_verified` into the pool's attributes, or every Google sign-in reads as unvouched.
- **Anything else** is a new person, a ULID, except from an issuer in `adoptSubjectFrom`, whose subjects already are
  people's ids: there the subject is kept, so the records that already name a person still do.
- The trigger is version 2 (`V2_0`), which adds claims to access tokens; on Cognito that needs the Essentials tier or
  above. A failure refuses the sign-in rather than issue a token with no person.

`resolvePerson`, `identityKey`, `normalizedEmail`, `userPoolIssuer` and `newPersonId` are exported for a product's
backfill, which links the people it already has before it relies on the claim.
