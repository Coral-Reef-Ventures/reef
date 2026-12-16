export { type ClientRules, clientRulesParameter, emailAllowed, parseClientRules } from "./client-rules";
export {
  createDynamoStore,
  createSignInReader,
  type DynamoStoreConfig,
  type PersonSignIn,
  tableKeys,
} from "./dynamo-store";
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
export {
  createPostAuthHandler,
  createPreSignUpHandler,
  type PostAuthConfig,
  providerOf,
  type RulesReader,
  type SignInNotice,
} from "./pool-triggers";
export { createPreTokenHandler, type PreTokenConfig, personClaim } from "./trigger";
