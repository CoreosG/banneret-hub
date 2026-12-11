// Banneret Hub: what the Hub's company persona screens may ask the Hub server to do. The server
// builds the signed relay commands itself, so a client never sends a raw persona command.
import * as Schema from "effect/Schema";

const personaId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/));
const id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));
const reason = Schema.NonEmptyString.check(Schema.isMaxLength(2000));
const noteText = Schema.String.check(Schema.isMaxLength(4000));
const person = Schema.Struct({ id: Schema.String, login: Schema.String });
const decision = Schema.Literals(["accept", "refuse"]);

export const PersonaHubModel = Schema.Struct({
  provider: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
});
export type PersonaHubModel = typeof PersonaHubModel.Type;

export const PersonaHubNote = Schema.Struct({ goal: noteText, done: noteText, next: noteText });
export type PersonaHubNote = typeof PersonaHubNote.Type;

/** The persona permissions the Hub reads from `me.permissions`. Any other name is ignored. */
export const PERSONA_PERMISSIONS = ["use", "assume", "approve", "reports", "manage"] as const;
export type PersonaPermission = (typeof PERSONA_PERMISSIONS)[number];

/** Present in the feed state only while the relay advertises `personas` version 1. */
export const PersonaFeature = Schema.Struct({
  dutyTimeoutSeconds: Schema.Int,
  permissions: Schema.Array(Schema.Literals(PERSONA_PERMISSIONS)),
});
export type PersonaFeature = typeof PersonaFeature.Type;

/**
 * Who holds a persona's duty, as this machine sees it. `you` holds through a session on this
 * machine; `elsewhere` is the same person through a session this machine cannot act for.
 */
export const PersonaHubDuty = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unheld") }),
  Schema.Struct({
    kind: Schema.Literals(["you", "elsewhere", "other"]),
    holder: person,
    expiresAt: Schema.String,
    stale: Schema.Boolean,
    usagePercent: Schema.optionalKey(Schema.Int),
  }),
]);
export type PersonaHubDuty = typeof PersonaHubDuty.Type;

export const PersonaHubItem = Schema.Struct({
  id: personaId,
  name: Schema.String,
  /** False until a manager approves a bundle version: nobody can assume it yet. */
  ready: Schema.Boolean,
  duty: PersonaHubDuty,
  /** The hand-off note, only while this machine holds the duty. */
  note: Schema.optionalKey(PersonaHubNote),
  /** The model this machine's duty session runs on. */
  model: Schema.optionalKey(PersonaHubModel),
  /** This machine let the duty go because its provider usage ran out, and nobody has taken it. */
  releasedForUsage: Schema.optionalKey(Schema.Boolean),
});
export type PersonaHubItem = typeof PersonaHubItem.Type;

const requestState = Schema.Literals([
  "queued",
  "awaiting_approval",
  "judging",
  "accepted",
  "refused",
  "done",
]);
export const PersonaHubRequest = Schema.Struct({
  id,
  kind: Schema.Literals(["mention", "request"]),
  requestType: Schema.String,
  text: Schema.String,
  repository: Schema.optionalKey(Schema.String),
  requester: person,
  createdAt: Schema.String,
  state: requestState,
});
export type PersonaHubRequest = typeof PersonaHubRequest.Type;

export const PersonaHubGrant = Schema.Struct({
  id,
  permission: Schema.String,
  requestId: id,
  operator: person,
  requester: person,
  expiresAt: Schema.String,
  scope: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("environment"), environmentId: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal("pull_request"),
      repository: Schema.String,
      number: Schema.Int,
      head: Schema.String,
    }),
  ]),
  conditions: Schema.Array(Schema.String),
});
export type PersonaHubGrant = typeof PersonaHubGrant.Type;

export const PersonaHubReport = Schema.Struct({
  id,
  text: Schema.String,
  at: Schema.String,
  operator: person,
  requester: person,
});
export type PersonaHubReport = typeof PersonaHubReport.Type;

export const PersonaHubApprovals = Schema.Struct({
  personaId,
  personaName: Schema.String,
  requests: Schema.Array(PersonaHubRequest),
  grants: Schema.Array(PersonaHubGrant),
});
export type PersonaHubApprovals = typeof PersonaHubApprovals.Type;

/**
 * A personal chat with a persona is an ordinary thread in a reserved id namespace. Only the server
 * creates one; the prefix keeps it private to the person and out of their memory.
 */
export const PERSONA_CHAT_PREFIX = "persona-chat-";
export const isPersonaChatThread = (threadId: string) => threadId.startsWith(PERSONA_CHAT_PREFIX);

/** What one personal chat's screen shows. */
export const PersonaHubChat = Schema.Struct({
  threadId: Schema.String,
  personaId,
  personaName: Schema.String,
  /** The replies the person has shared to the persona's reports. */
  shared: Schema.Array(Schema.String),
});
export type PersonaHubChat = typeof PersonaHubChat.Type;

const threadId = Schema.NonEmptyString.check(Schema.isMaxLength(200));
const messageId = Schema.NonEmptyString.check(Schema.isMaxLength(200));

const on = { personaId };
export const PersonaHubAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("catalog") }),
  /** The persona's allowed models, when this person may read its settings. */
  Schema.Struct({ kind: Schema.Literal("models"), ...on }),
  Schema.Struct({ kind: Schema.Literal("assume"), ...on, model: PersonaHubModel }),
  Schema.Struct({ kind: Schema.Literal("reload"), ...on }),
  Schema.Struct({ kind: Schema.Literal("note"), ...on, note: PersonaHubNote }),
  Schema.Struct({ kind: Schema.Literal("release"), ...on, note: PersonaHubNote }),
  Schema.Struct({ kind: Schema.Literal("queue"), ...on }),
  Schema.Struct({ kind: Schema.Literal("judge"), ...on, requestId: id, decision, reason }),
  Schema.Struct({ kind: Schema.Literal("reports"), ...on }),
  Schema.Struct({ kind: Schema.Literal("approvals") }),
  Schema.Struct({ kind: Schema.Literal("decideRequest"), ...on, requestId: id, decision, reason }),
  Schema.Struct({ kind: Schema.Literal("decideGrant"), ...on, grantId: id, decision, reason }),
  /** A private chat with the persona on this person's own usage (`persona.use`). */
  Schema.Struct({ kind: Schema.Literal("startChat"), ...on, model: PersonaHubModel }),
  Schema.Struct({ kind: Schema.Literal("chat"), threadId }),
  /** Posts one reply of a personal chat to the persona's reports. The server reads its text. */
  Schema.Struct({ kind: Schema.Literal("shareReply"), threadId, messageId }),
]);
export type PersonaHubAction = typeof PersonaHubAction.Type;

export const PersonaHubResult = Schema.Union([
  /** The relay does not advertise personas, or this machine has not joined it. */
  Schema.Struct({ kind: Schema.Literal("off") }),
  Schema.Struct({ kind: Schema.Literal("catalog"), items: Schema.Array(PersonaHubItem) }),
  Schema.Struct({
    kind: Schema.Literal("models"),
    models: Schema.NullOr(Schema.Array(PersonaHubModel)),
  }),
  Schema.Struct({ kind: Schema.Literal("persona"), item: PersonaHubItem }),
  Schema.Struct({ kind: Schema.Literal("queue"), items: Schema.Array(PersonaHubRequest) }),
  Schema.Struct({ kind: Schema.Literal("reports"), items: Schema.Array(PersonaHubReport) }),
  Schema.Struct({ kind: Schema.Literal("approvals"), items: Schema.Array(PersonaHubApprovals) }),
  Schema.Struct({ kind: Schema.Literal("decided") }),
  Schema.Struct({ kind: Schema.Literal("chatStarted"), threadId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("chat"), chat: PersonaHubChat }),
  Schema.Struct({ kind: Schema.Literal("shared"), chat: PersonaHubChat }),
  /** Refusals the screens explain. Anything else the relay answers is `unavailable`. */
  Schema.Struct({ kind: Schema.Literal("held"), holder: Schema.optionalKey(Schema.String) }),
  Schema.Struct({
    kind: Schema.Literals([
      "forbidden",
      "notHolding",
      "outdated",
      "modelNotAllowed",
      "closed",
      "conditionFailed",
      /** No provider on this machine runs the chosen model. */
      "noProvider",
      "unavailable",
    ]),
  }),
]);
export type PersonaHubResult = typeof PersonaHubResult.Type;
