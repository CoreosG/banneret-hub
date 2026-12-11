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

/** A duty run's report, kept on the holder's machine until the holder posts or discards it. */
export const PersonaHubHeldReport = Schema.Struct({
  personaId,
  personaName: Schema.String,
  requestId: id,
  /** What was asked, and who asked it. */
  request: Schema.String,
  requester: person,
  text: Schema.String,
  at: Schema.String,
  /** What a scheduled check found. It answers no request, and `requestId` is the Hub's own. */
  selfDirected: Schema.optionalKey(Schema.Boolean),
});
export type PersonaHubHeldReport = typeof PersonaHubHeldReport.Type;

export const PersonaHubApprovals = Schema.Struct({
  personaId,
  personaName: Schema.String,
  requests: Schema.Array(PersonaHubRequest),
  grants: Schema.Array(PersonaHubGrant),
});
export type PersonaHubApprovals = typeof PersonaHubApprovals.Type;

/** A note someone proposed for a persona's shared memory, waiting for a manager's decision. */
export const PersonaHubMemoryProposal = Schema.Struct({
  personaId,
  personaName: Schema.String,
  id,
  text: Schema.String,
  proposedBy: person,
});
export type PersonaHubMemoryProposal = typeof PersonaHubMemoryProposal.Type;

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
  /** A run of the duty loop: it reports by itself, so no reply is shared from it. */
  duty: Schema.optionalKey(Schema.Boolean),
});
export type PersonaHubChat = typeof PersonaHubChat.Type;

export const PersonaHubRule = Schema.Struct({
  requestType: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)),
  role: id,
  handling: Schema.Literals(["approval", "judge", "auto"]),
});
export type PersonaHubRule = typeof PersonaHubRule.Type;

/** One tool a persona's bundle lists. */
export const PersonaHubTool = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(200)),
  /** The relay admits a call to it only when it names a repository the persona may use. */
  repositoryAccess: Schema.Boolean,
  /** A permission the person running the persona must also hold. */
  permission: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(100)),
  ),
});
export type PersonaHubTool = typeof PersonaHubTool.Type;

/** A bundle's settings as they are typed: one JSON object. */
export const PersonaHubBundleSettings = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Json),
);

/** A condition that must hold when the persona grants a permission, and again when it is used. */
const delegationCondition = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["checks_passed", "review_clear", "up_to_date"]) }),
  Schema.Struct({ kind: Schema.Literal("requester_role"), role: id }),
]);
/** One permission the persona may grant to a requester's agent, with all its conditions. */
export const PersonaHubDelegation = Schema.Struct({
  permission: Schema.String.check(Schema.isPattern(/\S/)),
  conditions: Schema.Array(delegationCondition),
});
export type PersonaHubDelegation = typeof PersonaHubDelegation.Type;

const bundleRef = Schema.Struct({ bundleHash: Schema.String, version: Schema.Int });
/** What one bundle version holds. */
export const PersonaHubBundle = Schema.Struct({
  /** Its content hash; an edit says which one it started from. */
  hash: Schema.String,
  instructions: Schema.String,
  skills: Schema.Array(Schema.Struct({ name: Schema.String, text: Schema.String })),
  tools: Schema.Array(PersonaHubTool),
  /** Its settings as JSON text; empty when it has none. */
  settings: Schema.String,
});
export type PersonaHubBundle = typeof PersonaHubBundle.Type;
const proposal = Schema.Struct({ id, text: Schema.String, proposedBy: person });
const activity = Schema.Struct({
  id,
  action: Schema.String,
  tool: Schema.optionalKey(Schema.String),
  operator: person,
  requester: person,
  at: Schema.String,
});

/** One persona's settings screen. Only `persona.manage` reads it. */
/** The places the settings screen offers for a persona's work. */
const dutyRunsOn = ["any", "shared", "sandbox"] as const;

export const PersonaHubSettings = Schema.Struct({
  personaId,
  name: Schema.String,
  /** The models the persona allows, lowest tier first; none listed allows any. */
  models: Schema.Array(PersonaHubModel),
  minimumTier: Schema.NullOr(Schema.Int),
  repositories: Schema.Array(Schema.String),
  rules: Schema.Array(PersonaHubRule),
  /** What the persona may delegate; nothing listed means it grants nothing. */
  delegations: Schema.Array(PersonaHubDelegation),
  bufferWhileHeld: Schema.Boolean,
  showUsage: Schema.Boolean,
  approvedVersion: Schema.NullOr(Schema.Int),
  /** A newer version than the approved one, waiting for review. */
  pending: Schema.NullOr(bundleRef),
  /** What the newest version holds: the one a manager would approve. */
  bundle: Schema.NullOr(
    Schema.Struct({
      ...PersonaHubBundle.fields,
      /** Present only on a Hub whose duty loop is on. */
      duty: Schema.optionalKey(
        Schema.Struct({
          /** Minutes between scheduled checks; null runs none. */
          watchMinutes: Schema.NullOr(Schema.Number),
          /** "nowhere" is a stored value no Hub knows, so the work waits. */
          runsOn: Schema.Literals([...dutyRunsOn, "nowhere"]),
        }),
      ),
    }),
  ),
  /** Every version before the newest one, newest first. */
  earlierVersions: Schema.Array(Schema.Struct({ ...bundleRef.fields, createdAt: Schema.String })),
  proposals: Schema.Array(proposal),
  activity: Schema.Array(activity),
});
export type PersonaHubSettings = typeof PersonaHubSettings.Type;

/** What one save changes. Everything not named keeps its stored value. */
export const PersonaHubSettingsChange = Schema.Struct({
  name: Schema.optionalKey(Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(100))),
  /** Lowest tier first. A minimum tier above the number of models is refused. */
  models: Schema.optionalKey(Schema.Array(PersonaHubModel).check(Schema.isMaxLength(20))),
  minimumTier: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  repositories: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(300))).check(Schema.isMaxLength(100)),
  ),
  /** Adds the rule, or replaces the one for the same request type and role. */
  rule: Schema.optionalKey(PersonaHubRule),
  /** Removes the rule for this request type and role, so those requests need approval again. */
  removeRule: Schema.optionalKey(
    Schema.Struct({ requestType: PersonaHubRule.fields.requestType, role: id }),
  ),
  /** Replaces everything the persona may delegate. */
  delegations: Schema.optionalKey(Schema.Array(PersonaHubDelegation).check(Schema.isMaxLength(50))),
  bufferWhileHeld: Schema.optionalKey(Schema.Boolean),
  showUsage: Schema.optionalKey(Schema.Boolean),
});
export type PersonaHubSettingsChange = typeof PersonaHubSettingsChange.Type;

export const PersonaHubTemplate = Schema.Struct({
  id: personaId,
  name: Schema.String,
  description: Schema.String,
});
export type PersonaHubTemplate = typeof PersonaHubTemplate.Type;

const threadId = Schema.NonEmptyString.check(Schema.isMaxLength(200));
const messageId = Schema.NonEmptyString.check(Schema.isMaxLength(200));

const bundleText = Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(100_000));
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
  /** The duty reports waiting on this machine for their holder. */
  Schema.Struct({ kind: Schema.Literal("heldReports") }),
  Schema.Struct({ kind: Schema.Literal("postReport"), ...on, requestId: id }),
  Schema.Struct({ kind: Schema.Literal("discardReport"), ...on, requestId: id }),
  /** Posts this duty's later reports without waiting. Off until the holder turns it on. */
  Schema.Struct({ kind: Schema.Literal("setAutoPost"), ...on, autoPost: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("reports"), ...on }),
  Schema.Struct({ kind: Schema.Literal("approvals") }),
  Schema.Struct({ kind: Schema.Literal("decideRequest"), ...on, requestId: id, decision, reason }),
  Schema.Struct({ kind: Schema.Literal("decideGrant"), ...on, grantId: id, decision, reason }),
  /** A private chat with the persona on this person's own usage (`persona.use`). */
  Schema.Struct({ kind: Schema.Literal("startChat"), ...on, model: PersonaHubModel }),
  Schema.Struct({ kind: Schema.Literal("chat"), threadId }),
  /** Posts one reply of a personal chat to the persona's reports. The server reads its text. */
  Schema.Struct({ kind: Schema.Literal("shareReply"), threadId, messageId }),
  /** Proposes a note from a personal chat for the persona's shared memory. */
  Schema.Struct({
    kind: Schema.Literal("proposeMemory"),
    threadId,
    text: noteText.check(Schema.isPattern(/\S/)),
  }),
  /** The notes waiting for a decision, across personas (`persona.manage`). */
  Schema.Struct({ kind: Schema.Literal("memoryProposals") }),
  /** The settings screen and its changes: all `persona.manage`. */
  Schema.Struct({ kind: Schema.Literal("settings"), ...on }),
  Schema.Struct({
    kind: Schema.Literal("saveSettings"),
    ...on,
    change: PersonaHubSettingsChange,
  }),
  Schema.Struct({ kind: Schema.Literal("approveBundle"), ...on, bundleHash: id }),
  /**
   * Stores a new version of the bundle. It waits for approval like any other. `baseHash` is the
   * version the edit started from. `settings` is a JSON object as text, or empty for none.
   */
  Schema.Struct({
    kind: Schema.Literal("saveBundle"),
    ...on,
    baseHash: id,
    instructions: bundleText,
    skills: Schema.Array(
      Schema.Struct({
        name: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(100)),
        text: bundleText,
      }),
    ).check(Schema.isMaxLength(50)),
    tools: Schema.Array(PersonaHubTool).check(Schema.isMaxLength(200)),
    settings: Schema.String.check(Schema.isMaxLength(100_000)),
  }),
  /** One version's content, to read before restoring it. */
  Schema.Struct({ kind: Schema.Literal("bundleVersion"), ...on, bundleHash: id }),
  /** Copies an earlier version into a new one, which waits for approval. History stays. */
  Schema.Struct({ kind: Schema.Literal("restoreBundle"), ...on, bundleHash: id }),
  /**
   * Stores a new version with these duty loop settings, keeping everything else. It waits for
   * approval like any other. `baseHash` is the version the edit started from.
   */
  Schema.Struct({
    kind: Schema.Literal("saveDutySettings"),
    ...on,
    baseHash: id,
    watchMinutes: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(15))),
    runsOn: Schema.Literals(dutyRunsOn),
  }),
  Schema.Struct({ kind: Schema.Literal("decideMemory"), ...on, memoryId: id, decision }),
  Schema.Struct({ kind: Schema.Literal("templates") }),
  /** Creates a persona from a built-in template, with its first version waiting for review. */
  Schema.Struct({ kind: Schema.Literal("useTemplate"), templateId: personaId }),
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
  Schema.Struct({
    kind: Schema.Literal("heldReports"),
    items: Schema.Array(PersonaHubHeldReport),
    /** The personas whose holder turned auto-post on for the current duty. */
    autoPost: Schema.Array(personaId),
    /** Whether this machine runs the duty loop, which writes the reports auto-post would send. */
    dutyLoop: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("approvals"), items: Schema.Array(PersonaHubApprovals) }),
  Schema.Struct({ kind: Schema.Literal("decided") }),
  /** The note was proposed; nothing is shared until a manager accepts it. */
  Schema.Struct({ kind: Schema.Literal("proposed") }),
  Schema.Struct({
    kind: Schema.Literal("memoryProposals"),
    items: Schema.Array(PersonaHubMemoryProposal),
  }),
  Schema.Struct({ kind: Schema.Literal("chatStarted"), threadId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("chat"), chat: PersonaHubChat }),
  Schema.Struct({ kind: Schema.Literal("shared"), chat: PersonaHubChat }),
  Schema.Struct({ kind: Schema.Literal("settings"), settings: PersonaHubSettings }),
  Schema.Struct({ kind: Schema.Literal("bundleVersion"), bundle: PersonaHubBundle }),
  Schema.Struct({ kind: Schema.Literal("templates"), items: Schema.Array(PersonaHubTemplate) }),
  Schema.Struct({ kind: Schema.Literal("created"), personaId }),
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
      /** The relay refused what was typed. */
      "invalid",
      /** The relay found what looks like a secret in what was typed. */
      "secret",
      /** Someone saved a newer version while this one was being edited. */
      "changed",
      /** An earlier version has exactly this content, so no new version was made. */
      "duplicate",
      "unavailable",
    ]),
  }),
]);
export type PersonaHubResult = typeof PersonaHubResult.Type;
