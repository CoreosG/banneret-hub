import { Schema } from "effect";

const id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)).annotate({
  identifier: "Id",
});
const environmentId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/)).annotate({
  identifier: "EnvironmentId",
});
const slug = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)).annotate({
  identifier: "PersonaId",
});
const hash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)).annotate({
  identifier: "PersonaHash",
});
const repo = Schema.String.check(
  Schema.isPattern(/^[a-z0-9.-]+\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/),
).annotate({ identifier: "PersonaRepository" });
const text = Schema.NonEmptyString;
const model = Schema.Struct({ provider: text, id: text }).annotate({ identifier: "PersonaModel" });
const person = Schema.Struct({ id, login: text }).annotate({ identifier: "PersonRef" });
const timestamp = Schema.String.annotate({ identifier: "Timestamp" });
const mode = Schema.Literals(["personal", "duty"]);
const decision = Schema.Literals(["accept", "refuse"]);
const note = Schema.Struct({
  goal: Schema.String,
  done: Schema.String,
  next: Schema.String,
}).annotate({ identifier: "PersonaNote" });
const tool = Schema.Struct({
  name: text,
  repositoryAccess: Schema.Boolean,
  permission: Schema.optionalKey(text),
});
const attribution = { operator: person, requester: person };

export const PersonaCapability = Schema.Struct({
  version: Schema.Literal(1),
  dutyTimeoutSeconds: Schema.Int.check(Schema.isGreaterThan(0)),
  /** The relay takes `tool_used` with `callId` and `calledAt`, also after its session ended. */
  lateToolCalls: Schema.optionalKey(Schema.Boolean),
  /** The relay takes `PersonaBundle.dutyRunsOn` and `session_state.phase`, and holds duty work to it. */
  dutyRunsOn: Schema.optionalKey(Schema.Boolean),
  /** The relay takes `start_run`, `runProof` and a booking's `dutyRuns`. */
  dutyRuns: Schema.optionalKey(Schema.Boolean),
});
const dutyPhase = Schema.Literals(["judge", "work", "watch"]).annotate({
  identifier: "PersonaDutyPhase",
});
export type PersonaDutyPhase = typeof dutyPhase.Type;
export const PersonaBundle = Schema.Struct({
  instructions: text,
  skills: Schema.Array(Schema.Struct({ name: text, text })),
  tools: Schema.Array(tool),
  settings: Schema.Record(Schema.String, Schema.Json),
  /** The machines that may do this persona's duty work and checks. Absent allows any. */
  dutyRunsOn: Schema.optionalKey(Schema.Literals(["shared", "sandbox"])),
}).annotate({ identifier: "PersonaBundle" });
const condition = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["checks_passed", "review_clear", "up_to_date"]) }),
  Schema.Struct({ kind: Schema.Literal("requester_role"), role: id }),
]).annotate({ identifier: "PersonaGrantCondition" });
const usagePercent = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
export const PersonaConfig = Schema.Struct({
  name: text,
  models: Schema.Array(model),
  minimumTier: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  repositories: Schema.Array(repo),
  requestPolicies: Schema.Array(
    Schema.Struct({
      requestType: slug,
      role: id,
      handling: Schema.Literals(["approval", "judge", "auto"]),
    }),
  ),
  bufferWhileHeld: Schema.Boolean,
  showUsage: Schema.Boolean,
  delegatePermissions: Schema.Record(text, Schema.Array(condition)),
}).annotate({ identifier: "PersonaConfig" });
const identity = Schema.Struct({ provider: text, id: text });
const holder = Schema.Struct({
  operator: person,
  expiresAt: timestamp,
  stale: Schema.Boolean,
  usagePercent: Schema.optionalKey(usagePercent),
}).annotate({ identifier: "PersonaHolder" });
const catalogEntry = Schema.Struct({
  id: slug,
  name: text,
  approvedHash: Schema.NullOr(hash),
  identity,
  duty: Schema.NullOr(holder),
}).annotate({ identifier: "PersonaCatalogEntry" });
export const PersonaCatalog = Schema.Struct({ items: Schema.Array(catalogEntry) });
const bundleVersion = Schema.Struct({
  bundleHash: hash,
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  createdAt: timestamp,
}).annotate({ identifier: "PersonaBundleVersion" });

const proof = Schema.Struct({ sessionId: id, bundleHash: hash, model }).annotate({
  identifier: "PersonaProof",
});
const session = Schema.Struct({
  ...proof.fields,
  /** `run` is what the machine doing one duty run is answered with. */
  mode: Schema.Literals(["personal", "duty", "run"]),
  operator: person,
}).annotate({ identifier: "PersonaSession" });
const requestInput = Schema.Struct({
  kind: Schema.Literals(["mention", "request"]),
  requestType: slug,
  text,
  source: Schema.optionalKey(Schema.Struct({ channelId: id, messageId: id })),
  repository: Schema.optionalKey(repo),
}).annotate({ identifier: "PersonaRequestInput" });
const request = Schema.Struct({
  ...requestInput.fields,
  id,
  requester: person,
  createdAt: timestamp,
  state: Schema.Literals(["queued", "awaiting_approval", "judging", "accepted", "refused", "done"]),
  decision: Schema.optionalKey(Schema.Struct({ by: person, reason: text })),
}).annotate({ identifier: "PersonaRequest" });
const report = Schema.Struct({ id, ...attribution, text, at: timestamp }).annotate({
  identifier: "PersonaReport",
});
const memory = Schema.Struct({
  id,
  ...attribution,
  text,
  state: Schema.Literals(["proposed", "shared", "private"]),
}).annotate({ identifier: "PersonaMemory" });
const pr = Schema.Struct({
  repository: repo,
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  head: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)),
});
const scope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("environment"), environmentId }),
  Schema.Struct({ kind: Schema.Literal("pull_request"), ...pr.fields }),
]).annotate({ identifier: "PersonaGrantScope" });
const agentProof = Schema.Struct({ sessionId: hash, secret: hash }).annotate({
  identifier: "PersonaAgentProof",
});
/**
 * One run under a duty session, from `start_run`. The holder's Hub passes it as `runProof` in the
 * body of the linked start request, and the machine doing the run sends it in place of `proof`.
 */
export const PersonaRunProof = Schema.Struct({ runId: hash, secret: hash }).annotate({
  identifier: "PersonaRunProof",
});
const grantInput = Schema.Struct({
  permission: text,
  agentId: id,
  agentSessionId: hash,
  requestId: id,
  scope,
  conditions: Schema.Array(condition),
  expiresAt: timestamp,
}).annotate({ identifier: "PersonaGrantInput" });
const grant = Schema.Struct({
  ...grantInput.fields,
  id,
  ...attribution,
  state: Schema.Literals(["proposed", "active", "refused", "void"]),
}).annotate({ identifier: "PersonaGrant" });
const target = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("tool"), name: text, repository: Schema.optionalKey(repo) }),
  Schema.Struct({ kind: Schema.Literal("comment"), ...pr.fields }),
  Schema.Struct({ kind: Schema.Literal("post"), channelId: id }),
]).annotate({ identifier: "PersonaTarget" });
const audit = Schema.Struct({
  id,
  action: text,
  ...attribution,
  at: timestamp,
  /** When a tool call ran, by the client's clock; `at` is when the relay recorded it. */
  calledAt: Schema.optionalKey(timestamp),
  requestId: Schema.optionalKey(id),
  target: Schema.optionalKey(target),
  /** The duty session a run's tool call was made under, when it came with a `runProof`. */
  dutySessionId: Schema.optionalKey(id),
}).annotate({ identifier: "PersonaAudit" });
const noteInput = { note: Schema.optionalKey(note) };
const toolCall = {
  tool: text,
  callId: Schema.optionalKey(id),
  calledAt: Schema.optionalKey(timestamp),
};
const requestId = { requestId: id };
const decisionInput = { decision, reason: text };
const command = <const K extends string, F extends Schema.Struct.Fields>(op: K, fields: F) =>
  Schema.Struct({ ...fields, op: Schema.Literal(op) });
const acting = <const K extends string, F extends Schema.Struct.Fields>(op: K, fields: F) =>
  command(op, { ...fields, proof });

export const PersonaCommand = Schema.Union([
  command("configure", { config: PersonaConfig }),
  command("put_bundle", { bundle: PersonaBundle }),
  command("approve_bundle", { bundleHash: hash }),
  command("read_bundle", { bundleHash: hash }),
  command("bundles", {}),
  command("start", { mode, bundleHash: hash, model }),
  acting("session_state", { phase: Schema.optionalKey(dutyPhase) }),
  command("session_state", { runProof: PersonaRunProof }),
  acting("start_run", { phase: dutyPhase }),
  acting("assume", {}),
  acting("heartbeat", {
    ...noteInput,
    exhausted: Schema.Boolean,
    usagePercent: Schema.optionalKey(usagePercent),
  }),
  acting("release", noteInput),
  command("request", { request: requestInput }),
  command("approvals", {}),
  command("decide_request", { ...requestId, ...decisionInput }),
  acting("queue", {}),
  acting("judge", { ...requestId, ...decisionInput }),
  acting("act", {
    requestId: Schema.optionalKey(id),
    target,
    text: Schema.optionalKey(text),
    arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  }),
  acting("report", { requestId: Schema.optionalKey(id), text }),
  command("reports", {}),
  command("audit", {}),
  acting("tool_used", toolCall),
  command("tool_used", { ...toolCall, runProof: PersonaRunProof }),
  acting("propose_memory", { text }),
  command("memory_proposals", {}),
  command("decide_memory", { memoryId: id, ...decisionInput }),
  acting("propose_grant", { grant: grantInput }),
  command("decide_grant", { grantId: id, ...decisionInput }),
  command("start_agent_session", { agentId: id }),
  command("use_grant", { grantId: id, agentProof, permission: text, scope }),
  command("settings", {}),
]);
export type PersonaCommand = typeof PersonaCommand.Type;

export const PersonaResult = Schema.Union([
  command("configured", { persona: catalogEntry }),
  command("settings", { config: PersonaConfig }),
  command("bundle", { bundleHash: hash }),
  command("bundle_content", { bundleHash: hash, bundle: PersonaBundle }),
  command("bundles", { items: Schema.Array(bundleVersion) }),
  command("session", {
    session,
    bundle: PersonaBundle,
    note: Schema.optionalKey(note),
    memory: Schema.Array(memory),
  }),
  command("duty", { duty: Schema.NullOr(holder) }),
  command("request", { request }),
  command("queue", { items: Schema.Array(request) }),
  command("report", { report }),
  command("reports", { items: Schema.Array(report) }),
  command("audit", { items: Schema.Array(audit) }),
  command("recorded", { audit }),
  command("memory", { memory }),
  command("memory_proposals", { items: Schema.Array(memory) }),
  command("grant", { grant }),
  command("agent_session", { agentProof }),
  command("run", { runProof: PersonaRunProof }),
  command("approvals", { requests: Schema.Array(request), grants: Schema.Array(grant) }),
]);
export type PersonaResult = typeof PersonaResult.Type;
