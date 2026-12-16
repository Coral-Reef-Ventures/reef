export {
  identityKey,
  newPersonId,
  normalizedEmail,
  type PersonStore,
  type ResolveOptions,
  resolvePerson,
  type SignIn,
  userPoolIssuer,
} from "./person";
export { createPreTokenHandler, type PreTokenConfig, personClaim } from "./trigger";
