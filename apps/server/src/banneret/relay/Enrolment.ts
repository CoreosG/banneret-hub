import { connectOutsideSandbox } from "../sandbox/OutsideConnection.ts";
import { personalPoolHandlers as localPoolHandlers } from "../sandbox/PersonalPool.ts";
import { bookingControl, companyControl, isSandboxRuntime } from "../sandbox/control.ts";
import { withWorkspaceClaims } from "@t3tools/contracts";
import { checkChatWrite, makeChatPolicy } from "./ChatPolicy.ts";
import { LocalSecretPolicy } from "../safety/localSecretPolicy.ts";
import { WorkspaceAccounts } from "../accounts/Gate.ts";
import { ProviderLogCleanup } from "../safety/providerLogFiles.ts";
import type { ApprovalDecisionInput, PersonaCommand } from "@t3tools/contracts";
import type { SecretScanner } from "../safety/secretScan.ts";
import { makeSecretPolicy } from "./SecretPolicy.ts";
import {
  LEASE_TAKEOVER_PATH,
  MEMORY_COPY_PATH,
  MEMORY_COPY_VERSION,
  MemoryCopyCapability,
  MemoryCopyEnvelope,
  MemoryCopyNote,
  MemoryCopyPage,
  MemoryCopyToken,
  type MemoryCopyCall,
  SECRET_PATTERNS_UNAVAILABLE,
  type TaskLeaseRef,
} from "@t3tools/contracts";
import { featureEnabled, type FeatureService } from "../Features.ts";
import {
  BanneretFeaturePolicy,
  readBanneretFeaturePolicy,
  BanneretSafeguards,
  readBanneretSafeguards,
  RelayMe,
  CAPABILITIES_PATH,
  CapabilitiesStamp,
  CapabilitiesTrust,
  RelayPauseCapability,
  ServedSetupState,
} from "@t3tools/contracts";
// oxlint-disable effecttsgo/node-builtin-import -- node:os machine facts and node:crypto seed and digest are synchronous.
// Banneret Hub: this environment's enrolments in company relays. One enrolment per relay origin, so
// a machine can join several companies; each relay is its own instance of the machine below, with
// its own state file (stateDir/banneret/relays/<hash>.json), secrets (suffixed by the same hash),
// driver fiber, counter and heartbeat. The relays never share state, so one relay's crash window
// cannot touch another's files.
// The persisted state is one of six values (see the state table in the PR that added this file);
// health is run-time only, except a refusal, saved as `refused` so a restart sends no data before
// a verified answer lifts it. Writes go secrets first, then the state file; removals go state file
// first, then secrets, and start-up deletes secrets that no state matches. A relay's state file is
// written (as `none`) before its first secret, so every secret has a state file to match.
//
// Token re-issue (relay v1, README "Enrolment" step 6): until a token is used, every poll of an
// approved pairing returns a fresh token and the one before it stops working. So `approved` keeps
// `pairingId` (the key is the machine key and stays anyway) until the first signed call succeeds;
// `configured` drops it.
//
// | From                         | Event                                              | To                               |
// |------------------------------|----------------------------------------------------|----------------------------------|
// | requested, awaiting_approval | poll `approved` with a token                       | approved (token written, then state) |
// | requested, awaiting_approval | poll `approved` without a token                    | none, `token_lost`               |
// | requested, awaiting_approval | poll reply lost, or crash before `approved` saved  | unchanged; the next poll brings a fresh token |
// | approved                     | signed setup calls succeed                         | configured (pairing data dropped) |
// | approved                     | 401 `unauthenticated`, then poll `approved` + token | approved, fresh token written; retry after backoff |
// | approved                     | 401 `unauthenticated`, then poll `approved`, no token | approved, health `refused`; retry after backoff |
// | approved                     | 401 `unauthenticated`, then poll `refused`/`expired`/404/other | none, as from requested |
// | approved                     | 401 `unauthenticated`, then 429/503/network        | approved; back off               |
// | approved                     | any other 401                                      | approved, health `refused`; back off |
// | approved                     | a setup call gets an answer it cannot use          | approved, health `invalid_reply`; back off |
// | approved, repairing          | verified answer offers no chat and no pause        | configured; there is no pause state to read |
// | approved, repairing          | answer names another machine, or none with no pause | approved, `invalid_capabilities`; hold kept |
// | configured                   | outside_check_pending (503)                        | keep state and data; retry, health in memory only |
// | configured                   | successful signed call after pending                | healthy; clear pending |
// | approved, unpinned configured | 401 `token_revoked`                                | revoked                          |
// | pinned configured            | 401 `token_revoked` (unsigned)                     | keep state and secrets; health `refused` |
// | approved replacing a pin     | 401 `token_revoked` (unsigned)                     | keep state, secrets and hold; health `refused` |
// | configured, health `refused` | heartbeat                                          | body-free capabilities check only, on backoff |
// | configured, health `refused` | that check succeeds (verified when pinned)         | healthy, `refused` cleared; data calls resume |
// | configured, facts refused    | capabilities verify before the facts hold ends     | stays `refused`; the hold doubles per refusal |
// | configured, facts refused    | a facts call succeeds                              | hold reset                       |
// | approved with offered key    | first capabilities answer verifies                 | configured, pin + stamp + policy in one write |
// | approved replacing a pin     | approval offered no key                            | approved, `invalid_capabilities`; hold kept |
// | approved, configured         | answers stop verifying, then Join again            | requested, last policy held until set up |
// | pinned                       | answer verifies with a rotation record's next key  | same state, next key pinned      |
// | pinned configured, fail closed | an answer fails verification                     | `unverified`; company features off |
// | `unverified`                 | an answer verifies                                 | cleared; last policy applies again |
// | approved replacing a pin     | Leave → forget                                     | none, hold dropped               |
// | configured with a policy key | the served machine policy verifies                 | applied; any refusal cleared     |
// | configured with a policy key | the served machine policy fails verification       | `refused`; company features off  |
// | configured with a policy key | the policy cannot be fetched                       | unchanged                        |
// | a join with a machine policy | Join again                                         | policy held; a new key replaces it |
import * as MachinePolicy from "./MachinePolicy.ts";
import * as PauseWorkspace from "../PauseWorkspace.ts";
import * as UsageGuardService from "../usageGuard/Service.ts";
import * as NodeCrypto from "node:crypto";
import { readTailscaleLogin } from "./tailscaleLogin.ts";
import * as NodeOS from "node:os";
import { personalPoolRegistrationPath, registerPersonalPoolHost } from "./PersonalPoolHost.ts";

import {
  BANNERET_MACHINE_LABEL_PATTERN,
  BANNERET_RELAY_WS_METHODS,
  PoolResources,
  type OfficeEdit,
  OfficeHeartbeats,
  OfficeSharing,
  officeMeetingUrlValid,
  PoolFounderView,
  type PoolFounderAction,
  SandboxReceipt,
  type SandboxAction,
  WorkspaceReceipt,
  type WarningPolicy,
  BanneretMachineKind,
  BanneretRelayError,
  type BanneretEnrolmentMachine,
  type BanneretEnrolmentView,
  type BanneretMachineKind as MachineKind,
  type BanneretRelayHealth,
  type BanneretRelayMachinesPage,
  type BanneretRelayProbeResult,
  type BanneretWorkspace,
  parseBanneretRelayAddress,
  MACHINE_POLICY_PATH,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { readMachine } from "../resources/MachineReading.ts";
import { biggestFolders } from "../resources/OwnCgroup.ts";
import packageJson from "../../../package.json" with { type: "json" };
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { PersistenceDecodeError } from "../../persistence/Errors.ts";
import * as ServerConfig from "../../config.ts";
import { retryLockedRename } from "../retryLockedRename.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import * as Workspaces from "../Workspaces.ts";
import { readRelayPause } from "../RelayPause.ts";
import * as Facts from "./Facts.ts";
import { BanneretFacts, factsRequestBody } from "./Facts.ts";
import { projectKeyFromRemote } from "./projectKey.ts";
import {
  type CapabilitiesProof,
  isCapabilitiesTarget,
  isRelayApiCall,
  invalidCapabilities,
  notRelayApiError,
  relayBodyNeedsScan,
  RelayCallError,
  type RelayReply,
  relayFetch,
} from "./RelayClient.ts";
import { type BoardTaskEntry, taskIdForLinks } from "./Snapshot.ts";
import { readWorkflow } from "./WorkflowDocument.ts";
import {
  type MachineKey,
  RelayCounter,
  keyFromSeed,
  rfc3339,
  sign,
  waitBeforeSigning,
} from "./RelaySigning.ts";

/** 16 hex of sha256(origin): the relay's file name, secret suffix and Enterprise workspace id. */
export const relayHash = (origin: string) =>
  NodeCrypto.createHash("sha256").update(origin).digest("hex").slice(0, 16);

/** The machine key of one relay's enrolment. */
export const keySecret = (origin: string) => `banneret-relay-key-${relayHash(origin)}`;
/** The device token of one relay's enrolment. */
export const tokenSecret = (origin: string) => `banneret-relay-token-${relayHash(origin)}`;
/** A new pairing's key while the old enrolment's key must survive until `requested` is saved. */
export const nextKeySecret = (origin: string) => `banneret-relay-key-next-${relayHash(origin)}`;

const Pending = {
  relayOrigin: Schema.String,
  displayName: Schema.String,
  pairingId: Schema.String,
  confirmCode: Schema.String,
  browserUrl: Schema.String,
  expiresAt: Schema.String,
  label: Schema.String,
  kind: BanneretMachineKind,
  startedAt: Schema.String,
};

const advertisesGuidance = Schema.is(
  Schema.Struct({
    skills: Schema.Struct({ registry: Schema.Literal(true), answerGuidance: Schema.Literal(true) }),
    owners: Schema.optional(
      Schema.Struct({ skills: Schema.Struct({ owner: Schema.Literal("banneret") }) }),
    ),
  }),
);

// A stale identity retains only its display login. The next successful heartbeat refreshes it.
const CachedMe = Schema.Union([RelayMe, Schema.Struct({ login: Schema.String })]).pipe(
  Schema.catchDecoding(() => Effect.succeedSome({ login: "" })),
  Schema.withDecodingDefaultKey(Effect.succeed({ login: "" })),
);

const Repair = { repairPending: Schema.optional(Schema.Literal(true)) };
/** `pool.sandboxes.required: on` from the last accepted capabilities, so a restart keeps it. */
const SandboxesRequired = { sandboxesRequired: Schema.optional(Schema.Literal(true)) };
const SignedPolicy = { machinePolicy: Schema.optionalKey(MachinePolicy.MachinePolicyRecord) };
/**
 * A replacement approval keeps the last verified locks and pool rule until the new join is set up.
 * `signingRequired`: the replaced join was pinned, so only a keyed approval whose answer verifies
 * may end the hold; a keyless one stays in setup. Only forgetting the join clears it.
 */
const Held = {
  held: Schema.optional(
    Schema.Struct({
      featurePolicy: Schema.optionalKey(BanneretFeaturePolicy),
      safeguards: Schema.optionalKey(BanneretSafeguards),
      ...SandboxesRequired,
      ...SignedPolicy,
      signingRequired: Schema.optional(Schema.Literal(true)),
    }),
  ),
};

const Persisted = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("none"),
    ...Repair,
    ...Held,
    relayOrigin: Schema.String,
    refusedLogin: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
    /** After `code_expired`: what the wizard's "Get a new code" starts again with. */
    renew: Schema.optional(
      Schema.Struct({
        displayName: Schema.String,
        label: Schema.String,
        kind: BanneretMachineKind,
      }),
    ),
  }),
  Schema.Struct({
    state: Schema.Literals(["requested", "awaiting_approval"]),
    ...Pending,
    ...Repair,
    ...Held,
  }),
  Schema.Struct({
    state: Schema.Literal("approved"),
    ...Repair,
    relayOrigin: Schema.String,
    displayName: Schema.String,
    /** Kept until the first signed call succeeds, to poll for a re-issued token. */
    pairingId: Schema.String,
    machineId: Schema.String,
    /** The key the approval offered; it becomes the pin only with the first verified answer. */
    capabilitiesTrust: Schema.optional(CapabilitiesTrust),
    /** The company admin's policy key the approval offered. */
    machinePolicyKey: Schema.optional(Schema.String),
    label: Schema.String,
    kind: BanneretMachineKind,
    startedAt: Schema.String,
    ...Held,
    counterMark: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9]+$/))),
  }),
  Schema.Struct({
    state: Schema.Literal("configured"),
    ...Repair,
    relayOrigin: Schema.String,
    displayName: Schema.String,
    machineId: Schema.String,
    /** Absent: unpinned, HTTPS only. Only a keyed approval sets it, never a capabilities answer. */
    pin: Schema.optional(Schema.Struct({ trust: CapabilitiesTrust, stamp: CapabilitiesStamp })),
    ...SandboxesRequired,
    /** Absent: the approval offered no policy key, so no signed policy applies. */
    ...SignedPolicy,
    label: Schema.String,
    kind: BanneretMachineKind,
    community: Schema.optional(Schema.Boolean),
    sharing: Schema.optional(OfficeSharing),
    me: CachedMe,
    featurePolicy: Schema.optionalKey(BanneretFeaturePolicy),
    safeguards: Schema.optionalKey(BanneretSafeguards),
    replacedLabel: Schema.optional(Schema.String),
    lastOkAt: Schema.optional(Schema.String),
    counterMark: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9]+$/))),
    refused: Schema.optional(Schema.Literal(true)),
    /** Fail-closed only: the latest answer failed verification, so company features stay off. */
    unverified: Schema.optional(Schema.Literal(true)),
  }),
  Schema.Struct({
    state: Schema.Literal("revoked"),
    ...Repair,
    relayOrigin: Schema.String,
    displayName: Schema.String,
    label: Schema.String,
    refusedLogin: Schema.optional(Schema.String),
    reason: Schema.String,
  }),
]);
type Persisted = typeof Persisted.Type;
type PendingState = Extract<Persisted, { state: "requested" | "awaiting_approval" }>;
type Enrolled = Extract<Persisted, { state: "approved" | "configured" }>;
type Configured = Extract<Persisted, { state: "configured" }>;
type Approved = Extract<Persisted, { state: "approved" }>;

const PersistedJson = Schema.fromJsonString(Persisted);
const decodePersisted = Schema.decodeUnknownEffect(PersistedJson);
const encodePersisted = Schema.encodeEffect(PersistedJson);

/** Each saved join as its file has it; undefined for a file that cannot be read. */
const readStoredJoins = Effect.fn("Banneret.readStoredJoins")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(stateDir, "banneret", "relays");
  const names = yield* fs
    .readDirectory(dir)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.die(error),
      ),
    );
  return yield* Effect.forEach(
    names.filter((name) => /^[0-9a-f]{16}\.json$/.test(name)),
    (name) =>
      fs
        .readFileString(path.join(dir, name))
        .pipe(Effect.flatMap(decodePersisted), Effect.option, Effect.map(Option.getOrUndefined)),
  );
});

/** The lower provider layer cannot depend on the running relay (which collects provider facts). */
export const accountJoin = Effect.fn("Banneret.accountJoin")(
  function* (stateDir: string, origin: string) {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const row = yield* decodePersisted(
      yield* fs.readFileString(
        path.join(stateDir, "banneret", "relays", relayHash(origin) + ".json"),
      ),
    );
    return row.state === "configured" &&
      !row.unverified &&
      !row.refused &&
      row.relayOrigin === origin &&
      "id" in row.me &&
      row.me.admission === "member" &&
      row.me.id
      ? { origin, member: row.me.id, enrolment: row.machineId }
      : null;
  },
  Effect.orElseSucceed(() => null),
);

/** What each saved join last said about safeguards, for the CLI, which runs no enrolment. */
export const readStoredSafeguards = Effect.fn("Banneret.readStoredSafeguards")(function* (
  stateDir: string,
) {
  return (yield* readStoredJoins(stateDir)).flatMap((state) => {
    const safeguards =
      state?.state === "configured"
        ? state.safeguards
        : state === undefined || state.state === "revoked"
          ? undefined
          : state.held?.safeguards;
    return safeguards === undefined ? [] : [safeguards];
  });
});

/**
 * Whether this machine belongs to a company: a join that is approved, set up or being replaced.
 * A join file that cannot be read counts.
 */
export const hasStoredCompanyJoin = (stateDir: string) =>
  Effect.map(readStoredJoins(stateDir), (joins) =>
    joins.some(
      (join) =>
        join === undefined ||
        join.state === "approved" ||
        join.state === "configured" ||
        (join.state !== "revoked" && join.held !== undefined),
    ),
  );

const StartReply = Schema.Struct({
  pairingId: Schema.String,
  confirmCode: Schema.String,
  browserUrl: Schema.String,
  expiresAt: Schema.String,
  retryAfterMs: Schema.Number,
});
const PollReply = Schema.Struct({
  state: Schema.Literals(["pending", "awaiting_approval", "approved", "refused", "expired"]),
  expiresAt: Schema.String,
  retryAfterMs: Schema.Number,
  machineId: Schema.optional(Schema.String),
  token: Schema.optional(Schema.String),
  memberId: Schema.optional(Schema.String),
  capabilitiesPublicKey: Schema.optional(Schema.String),
  machinePolicyPublicKey: Schema.optional(Schema.String),
  account: Schema.optional(Schema.Struct({ login: Schema.String })),
  reason: Schema.optional(Schema.String),
});
const PublicCapabilities = Schema.Struct({
  displayName: Schema.String,
  enrolment: Schema.Struct({ start: Schema.String, browser: Schema.String }),
});
const isMemoryCopyToken = Schema.is(MemoryCopyToken);
const decodeMemoryCopyEnvelope = Schema.decodeUnknownOption(MemoryCopyEnvelope, {
  onExcessProperty: "error",
});
const decodeMemoryCopyNote = Schema.decodeUnknownOption(MemoryCopyNote, {
  onExcessProperty: "error",
});
const decodeMemoryCopyPage = Schema.decodeUnknownOption(MemoryCopyPage, {
  onExcessProperty: "error",
});
const decodeMemoryCopyCapability = Schema.decodeUnknownOption(
  Schema.Struct({ memory: MemoryCopyCapability }),
);
const EnrolledCapabilities = Schema.Struct({
  ...RelayPauseCapability.fields,
  expiresAt: Schema.optional(Schema.String),
  me: Schema.Struct({ ...RelayMe.fields, machineId: Schema.optional(Schema.String) }),
  team: Schema.optional(Schema.Struct({ preset: Schema.Literals(["company", "community"]) })),
});
const ChatAdvertisement = Schema.Struct({
  sections: Schema.Array(
    Schema.Struct({ id: Schema.optionalKey(Schema.String), kind: Schema.String }),
  ),
  chat: Schema.optionalKey(Schema.Unknown),
});
const decodeChatAdvertisement = Schema.decodeUnknownOption(ChatAdvertisement);
/** True only for an answer that lists its sections and offers chat in none of the ways a relay can. */
const offersNoChat = (capabilities: unknown) =>
  Option.exists(
    decodeChatAdvertisement(capabilities),
    ({ sections, chat }) =>
      chat === undefined && !sections.some(({ id, kind }) => id === "chat" || kind === "chat"),
  );
const SandboxControlCapability = Schema.Struct({
  sections: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      flags: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
});
const decodeSandboxControlCapability = Schema.decodeUnknownOption(SandboxControlCapability);
const offersSandboxControl = (capabilities: unknown) =>
  Option.exists(decodeSandboxControlCapability(capabilities), ({ sections }) =>
    sections.some((section) => section.id === "pool" && section.flags?.includes("sandbox_control")),
  );
const MachinesReply = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      environmentId: Schema.String,
      ownerId: Schema.String,
      ownerLogin: Schema.String,
      label: Schema.String,
      kind: Schema.String,
      poolHostId: Schema.optional(Schema.String),
      hostname: Schema.String,
      os: Schema.String,
      lastHeardAt: Schema.NullOr(Schema.String),
      connected: Schema.Boolean,
      revocable: Schema.optional(Schema.Boolean),
      revokedAt: Schema.optional(Schema.String),
      policyFingerprint: Schema.optional(Schema.NullOr(Schema.String)),
      setup: Schema.optional(
        Schema.Struct({ state: Schema.String, bundleSha: Schema.optional(Schema.String) }),
      ),
    }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});
const isSetupState = Schema.is(ServedSetupState);
/** A state this Hub does not know is left out rather than failing the whole list. */
function machineSetup(setup: { readonly state: string; readonly bundleSha?: string | undefined }) {
  const { state, bundleSha } = setup;
  return isSetupState(state)
    ? { setup: { state, ...(bundleSha !== undefined && { bundleSha }) } }
    : {};
}
export const RepositoriesReply = Schema.Struct({
  items: Schema.Array(Schema.Struct({ projectKey: Schema.String, name: Schema.String })),
  nextCursor: Schema.NullOr(Schema.String),
});

const FactsReply = Schema.Struct({
  capabilitiesVersion: Schema.String,
  snapshotEtag: Schema.optional(Schema.String),
});

const decodeCapabilitiesTrust = Schema.decodeUnknownOption(CapabilitiesTrust);
/**
 * Neither key nor member: a relay that does not sign yet (unpinned). Both, well formed: the key to
 * pin. None, which refuses the approval, also for an unusable machine policy key.
 */
const offeredTrust = (reply: typeof PollReply.Type): Option.Option<CapabilitiesTrust | undefined> =>
  !MachinePolicy.isUsableOfferedKey(reply)
    ? Option.none()
    : reply.memberId === undefined && reply.capabilitiesPublicKey === undefined
      ? Option.some(undefined)
      : decodeCapabilitiesTrust(reply);
const decodeEnrolledCapabilities = Schema.decodeUnknownOption(EnrolledCapabilities);
const decodeFactsReply = Schema.decodeUnknownOption(FactsReply);
const decodePublicCapabilities = Schema.decodeUnknownEffect(PublicCapabilities);

const badReply = (reply: RelayReply) =>
  new RelayCallError({
    status: reply.status,
    code: "bad_response",
    message: "The relay's answer did not match relay v1.",
    retryable: true,
  });
const decodeReply = <S extends Schema.Top>(schema: S, reply: RelayReply) =>
  Schema.decodeUnknownEffect(schema)(reply.body).pipe(Effect.mapError(() => badReply(reply)));

const FACTS_PATH = "/relay/v1/facts";
/** The heartbeat cannot be sent without this list, so refusing it refuses the heartbeat. */
const SECRET_PATTERNS_PATH = "/relay/v1/chat/secret-patterns";

/**
 * Whether a 403 is about this machine's connection: a refused network identity, a refused heartbeat
 * or secret-pattern read, or a refusal to let this machine leave, which is what offers Forget. Any
 * other 403 refuses only what was asked, and whoever asked says so. A refused capabilities read
 * counts too, and `readCapabilities` records it.
 */
const refusesConnection = (
  machineId: string,
  method: string,
  target: string,
  error: RelayCallError,
) =>
  error.code === "network_identity_mismatch" ||
  target === FACTS_PATH ||
  target === SECRET_PATTERNS_PATH ||
  (method === "DELETE" && target === `/relay/v1/machines/${encodeURIComponent(machineId)}`);

/** How a capabilities read is checked: pinned only once a keyed approval verified an answer. */
const proofOf = (from: Enrolled): CapabilitiesProof => {
  const trust = from.state === "configured" ? from.pin?.trust : from.capabilitiesTrust;
  return trust === undefined
    ? { mode: "unpinned" }
    : {
        mode: "pinned",
        trust,
        previous: from.state === "configured" ? from.pin?.stamp : undefined,
      };
};
/** The trust to keep after a verified answer, which may have rotated the relay's signing key. */
const rotatedTrust = (trust: CapabilitiesTrust, reply: RelayReply): CapabilitiesTrust =>
  reply.capabilitiesNextKey === undefined
    ? trust
    : { ...trust, capabilitiesPublicKey: reply.capabilitiesNextKey };
/** Pinned, or a replacement of a pinned join: an unsigned refusal never deletes its credentials. */
const isPinned = (from: Persisted) =>
  from.state === "configured"
    ? from.pin !== undefined
    : from.state === "approved" && from.held?.signingRequired === true;

/** A refused machine policy turns the company's features off until one verifies. */
const failedPolicy = (record: MachinePolicy.MachinePolicyRecord | undefined) =>
  record?.refused ? { featurePolicy: null } : undefined;

/** What the applied machine policy limits, which a refused later one does not lift. */
const policyLimits = (record: MachinePolicy.MachinePolicyRecord | undefined) =>
  record?.applied?.limits && { machinePolicyLimits: record.applied.limits };

/**
 * The last verified locks and pool rule a join in repair keeps; undefined when there are none.
 * `withhold` (fail closed) keeps the hold with company features off instead of the old locks.
 */
const heldOf = (state: Persisted, withhold = false) => {
  if (state.state === "revoked") return undefined;
  if (state.state !== "configured")
    return state.held && { ...state.held, ...(withhold && { featurePolicy: null }) };
  const held = {
    ...(state.featurePolicy !== undefined && {
      featurePolicy: "id" in state.me ? state.featurePolicy : null,
    }),
    ...(state.safeguards !== undefined && { safeguards: state.safeguards }),
    ...(withhold && { featurePolicy: null }),
    ...(state.sandboxesRequired && { sandboxesRequired: true as const }),
    ...(state.pin && { signingRequired: true as const }),
    ...(state.machinePolicy && { machinePolicy: state.machinePolicy }),
  };
  return Object.keys(held).length > 0 ? held : undefined;
};

/** `ent-` + the first 16 hex of sha256(origin): one Enterprise workspace per relay, on every environment. */
export const enterpriseWorkspaceId = (origin: string) => `ent-${relayHash(origin)}`;

const sanitize = (
  value: string,
  pattern: RegExp,
  allowed: RegExp,
  fallback: string,
  max: number,
) => {
  const cleaned = value
    .replace(allowed, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[^A-Za-z0-9]+$/, "")
    .slice(0, max);
  return pattern.test(cleaned) ? cleaned : fallback;
};

/**
 * This machine's pool host ID, when it is a company pool host. It is the relay contract's only mark
 * of a machine a company provides; every other machine is the person's own.
 */
export const configuredPoolHostId = () => {
  const id = process.env.BANNERET_POOL_HOST_ID ?? "";
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : undefined;
};

/**
 * Whether a company provides this machine. Any value counts, even a malformed one, so a typo never
 * turns a company's rules off.
 */
export const isCompanyMachine = () => (process.env.BANNERET_POOL_HOST_ID ?? "") !== "";

export class PoolHostIdError extends Schema.TaggedError<PoolHostIdError>()(
  "BanneretPoolHostIdError",
  {},
) {
  override get message() {
    return "BANNERET_POOL_HOST_ID is malformed: use 1 to 64 letters, digits, '-' or '_'. Fix it, or unset it on a person's own machine.";
  }
}

/** Stops the server on a malformed ID: such a machine must not run as the person's own. */
export const layerPoolHostIdCheck = Layer.effectDiscard(
  Effect.suspend(() =>
    isCompanyMachine() && configuredPoolHostId() === undefined
      ? Effect.die(new PoolHostIdError())
      : Effect.void,
  ),
);

/** The hostname and Hub version this machine reports, as the relay's `pairings list` shows them. */
const hostFacts = () => ({
  ...(configuredPoolHostId() === undefined ? {} : { poolHostId: configuredPoolHostId() }),
  hostname: sanitize(
    NodeOS.hostname(),
    /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/,
    /[^A-Za-z0-9.-]+/g,
    "hub",
    253,
  ),
  hubVersion: sanitize(
    packageJson.version,
    /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/,
    /[^0-9A-Za-z.+-]+/g,
    "0",
    64,
  ),
});

const configuredSandboxImage = () => {
  const image = process.env.BANNERET_SANDBOX_IMAGE ?? "";
  return /^[a-z0-9][a-z0-9._/:-]{0,190}@sha256:[0-9a-f]{64}$/.test(image) ? image : null;
};

/** Machine facts for `enroll/start`, sanitised to the contract's patterns. Never a path. */
const machineFacts = (environmentId: string, label: string, kind: MachineKind) => {
  const image = configuredSandboxImage();
  return {
    environmentId,
    label,
    kind,
    ...hostFacts(),
    os: sanitize(
      `${NodeOS.type()} ${NodeOS.release()}`,
      /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,63}$/,
      /[^A-Za-z0-9 ._()-]+/g,
      "unknown",
      64,
    ),
    policyFingerprint: null,
    sandbox: { enabled: image !== null, image },
  };
};

export interface EnrolmentOptions {
  readonly pollFloorMs: number;
  /** The heartbeat interval while configured. */
  readonly healthIntervalMs: number;
  readonly counterSaveMs: number;
  readonly maxBackoffMs: number;
  readonly maxClockWaitMs: number;
  /** The least time between on-demand heartbeats, and the longest a caller waits for one. */
  readonly confirmMs: number;
  /**
   * Off unless `BANNERET_CAPABILITIES_FAIL_CLOSED=1`. A pinned join whose answer fails
   * verification turns its company features off until one verifies, instead of keeping the last
   * verified policy. An unreachable relay is not a failed verification.
   */
  readonly failClosed: boolean;
  /** Tests: runs before every durable write; a defect here stands for a crash at that step. */
  readonly beforeWrite?: (step: string) => Effect.Effect<void>;
}

const REFUSAL_HOLD_MAX_MS = 10 * 60_000;
const DEFAULT_OPTIONS: EnrolmentOptions = {
  pollFloorMs: 1000,
  healthIntervalMs: 30_000,
  counterSaveMs: 5000,
  maxBackoffMs: 60_000,
  maxClockWaitMs: 120_000,
  confirmMs: 5000,
  failClosed: process.env.BANNERET_CAPABILITIES_FAIL_CLOSED === "1",
};

/** One relay's enrolment: the state machine of the table above, for that relay only. */
export interface RelayEnrolment {
  readonly origin: string;
  readonly status: Effect.Effect<BanneretEnrolmentView>;
  readonly start: (input: {
    readonly origin: string;
    readonly label: string;
    readonly kind: MachineKind;
  }) => Effect.Effect<BanneretEnrolmentView, BanneretRelayError>;
  readonly cancel: Effect.Effect<BanneretEnrolmentView, BanneretRelayError>;
  readonly leave: (
    mode: "revoke" | "forget",
    keepWorkspace?: boolean,
  ) => Effect.Effect<BanneretEnrolmentView, BanneretRelayError>;
  readonly machines: (
    cursor: string | undefined,
  ) => Effect.Effect<BanneretRelayMachinesPage, BanneretRelayError>;
  readonly revokeMachine: (machineId: string) => Effect.Effect<void, BanneretRelayError>;
  readonly matchProjects: (
    remoteUrls: ReadonlyArray<string>,
  ) => Effect.Effect<
    { matched: ReadonlyArray<string>; repositories: ReadonlyArray<string> },
    BanneretRelayError
  >;
  /** An effect that completes at the next change of this relay's view or files, or driver step. */
  readonly nextChange: Effect.Effect<Effect.Effect<void>>;
  readonly secretScanner: Effect.Effect<SecretScanner, RelayCallError>;
  /** RelayFeed seam: a signed GET, only while configured. */
  readonly pauseSupport: Effect.Effect<boolean, RelayCallError>;
  readonly signedChat: (
    method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    namespace?: "roles",
  ) => Effect.Effect<RelayReply, RelayCallError>;
  readonly officeEdit: (action: OfficeEdit) => Effect.Effect<void, BanneretRelayError>;
  readonly officeHeard: (
    ids: readonly string[],
  ) => Effect.Effect<OfficeHeartbeats, BanneretRelayError>;
  readonly registerPersonalHost: Effect.Effect<{ hostId: string }, BanneretRelayError>;
  readonly poolFounder: (
    action?: PoolFounderAction,
  ) => Effect.Effect<PoolFounderView, BanneretRelayError>;
  readonly connectSandbox?: (
    id: string,
    operation?: string,
    expectedMachine?: string,
    expectedHost?: string,
  ) => Effect.Effect<
    {
      readonly bookingId: string;
      readonly sandboxMachineId: string;
      readonly tool?: { readonly ok: boolean; readonly output: string };
    },
    BanneretRelayError
  >;
  readonly sandbox: (
    action: typeof SandboxAction.Type,
  ) => Effect.Effect<typeof SandboxReceipt.Type, BanneretRelayError>;
  readonly requestWorkspace: (
    hostId: string,
  ) => Effect.Effect<typeof WorkspaceReceipt.Type, BanneretRelayError>;
  readonly signedTakeover: (
    ref: Pick<TaskLeaseRef, "tracker" | "host" | "scope" | "key">,
    requestId?: string,
  ) => Effect.Effect<RelayReply, RelayCallError>;
  readonly signedApprovalDecision: (
    id: string,
    decision: ApprovalDecisionInput,
  ) => Effect.Effect<RelayReply, RelayCallError>;
  readonly signedMemoryCopy: (call: MemoryCopyCall) => Effect.Effect<RelayReply, RelayCallError>;
  readonly signedPersona: (
    personaId: string,
    command: PersonaCommand,
  ) => Effect.Effect<RelayReply, RelayCallError>;
  /** Gets or rotates (`POST`) or ends (`DELETE`) this person's token for a relay-issued source. */
  readonly signedSourceToken: (
    sourceId: string,
    method: "POST" | "DELETE",
  ) => Effect.Effect<RelayReply, RelayCallError>;
  /** RelayFeed seam: counts the answers that showed the capabilities last read are out of date. */
  readonly staleCapabilities?: Effect.Effect<number>;
  /** Whether this machine may send its usage percentages: the company policy and the person. */
  readonly sharesUsage?: Effect.Effect<boolean>;
  readonly signedGet: (
    target: string,
    options?: { readonly ifNoneMatch?: string; readonly maxResponseBytes?: number },
  ) => Effect.Effect<RelayReply, RelayCallError>;
  /** RelayFeed seam: the last heartbeat's `snapshotEtag` (unquoted), the hint to reread the head. */
  readonly snapshotEtag: Effect.Effect<string | undefined>;
  /** RelayFeed seam: the last heartbeat's `capabilitiesVersion`, the hint to reread capabilities. */
  readonly capabilitiesVersion: Effect.Effect<string | undefined>;
  readonly hasAnswerGuidance: Effect.Effect<boolean>;
  /** Runs a heartbeat now (rate-limited, bounded wait) and returns the version it reported. */
  readonly confirmCapabilitiesVersion?: Effect.Effect<string | undefined>;
  /** RelayFeed seam: the saved pool rule, kept across restarts and replacement approvals. */
  readonly sandboxesRequired?: Effect.Effect<boolean>;
  /** RelayFeed seam: the board's tasks, so a heartbeat can name a thread's linked task. */
  readonly installFeatureChoices?: (enabled: FeatureService["enabled"]) => Effect.Effect<void>;
  readonly setBoardTasks: (tasks: ReadonlyArray<BoardTaskEntry>) => Effect.Effect<void>;
  /** RelayFeed seam: the signed headers for one GET of the event stream, only while configured. */
  readonly signStream: (
    target: string,
  ) => Effect.Effect<
    { readonly origin: string; readonly headers: Record<string, string> },
    RelayCallError
  >;
}

interface EnrolmentService {
  readonly probe: (origin: string) => Effect.Effect<BanneretRelayProbeResult, BanneretRelayError>;
  /** Saved joins that still require recovery, including any replacement pairing in progress. */
  readonly unreadableWorkspaces: Effect.Effect<ReadonlyArray<string>>;
  /** Every relay this environment has a state file for, in origin order. */
  readonly list: Effect.Effect<ReadonlyArray<BanneretEnrolmentView>>;
  /** What this machine tells every relay about itself, for support to match `pairings list`. */
  readonly machine: Effect.Effect<BanneretEnrolmentMachine>;
  /** One relay's view; `none` when this environment never tried that relay. */
  readonly status: (relayOrigin: string) => Effect.Effect<BanneretEnrolmentView>;
  /** One relay's instance, if this environment has one. Never creates one, so never calls a relay. */
  readonly relay: (relayOrigin: string) => Effect.Effect<RelayEnrolment | undefined>;
  readonly start: (input: {
    readonly origin: string;
    readonly label: string;
    readonly kind: MachineKind;
  }) => Effect.Effect<BanneretEnrolmentView, BanneretRelayError>;
  readonly cancel: (
    relayOrigin: string,
  ) => Effect.Effect<BanneretEnrolmentView, BanneretRelayError>;
  readonly leave: (
    relayOrigin: string,
    mode: "revoke" | "forget",
    keepWorkspace?: boolean,
  ) => Effect.Effect<BanneretEnrolmentView, BanneretRelayError>;
  readonly machines: (
    relayOrigin: string,
    cursor: string | undefined,
  ) => Effect.Effect<BanneretRelayMachinesPage, BanneretRelayError>;
  readonly revokeMachine: (
    relayOrigin: string,
    machineId: string,
  ) => Effect.Effect<void, BanneretRelayError>;
  readonly matchProjects: (
    relayOrigin: string,
    remoteUrls: ReadonlyArray<string>,
  ) => Effect.Effect<
    { matched: ReadonlyArray<string>; repositories: ReadonlyArray<string> },
    BanneretRelayError
  >;
  /** An effect that completes at the next change of any relay, or when a relay is added. */
  readonly nextChange: Effect.Effect<Effect.Effect<void>>;
}

const notRunning = Effect.fail(
  new BanneretRelayError({ message: "Enterprise enrolment is not running on this server." }),
);

const notConfigured = Effect.fail(
  new RelayCallError({
    status: 0,
    code: "not_configured",
    message: "This machine has not joined a company.",
    retryable: false,
  }),
);

/** The view of a relay this environment has never tried. */
const noneView = (relayOrigin: string): BanneretEnrolmentView => ({
  state: "none",
  workspaceId: enterpriseWorkspaceId(relayOrigin),
  relayOrigin,
});

/** A relay origin as the client sent it, reduced to the form the instances are keyed by. */
const normalizeOrigin = (input: string): string | null => {
  const address = parseBanneretRelayAddress(input);
  return address.ok ? address.origin : null;
};

/**
 * A reference, not a required service: a server built without the enrolment layer (upstream's
 * ws.test.ts) answers as an environment that never enrolled, and still makes no relay call.
 */
export class BanneretEnrolment extends Context.Reference<EnrolmentService>(
  "t3/banneret/relay/Enrolment/BanneretEnrolment",
  {
    defaultValue: () => ({
      probe: () => notRunning,
      unreadableWorkspaces: Effect.succeed([]),
      list: Effect.succeed([]),
      machine: Effect.sync(() => ({ environmentId: "", ...hostFacts() })),
      status: (relayOrigin) =>
        Effect.succeed(noneView(normalizeOrigin(relayOrigin) ?? relayOrigin)),
      relay: () => Effect.undefined,
      start: () => notRunning,
      cancel: () => notRunning,
      leave: () => notRunning,
      machines: () => notRunning,
      revokeMachine: () => notRunning,
      matchProjects: () => notRunning,
      nextChange: Effect.succeed(Effect.never),
    }),
  },
) {}

const fail = (message: string) => Effect.fail(new BanneretRelayError({ message }));

const plainFailure = (error: RelayCallError, relay: string): BanneretRelayError => {
  if (error.status === 0 && error.code !== SECRET_PATTERNS_UNAVAILABLE)
    return new BanneretRelayError({ message: `Cannot reach ${relay}.` });
  if (error.code === "redirect")
    return new BanneretRelayError({ message: `${relay} redirects; Banneret Hub does not follow.` });
  // A wrong clock is worth retrying, but only the relay's own words tell the person what to fix.
  if (error.retryable && error.code !== "clock_skew")
    return new BanneretRelayError({ message: `${relay} is unavailable. Try again later.` });
  return new BanneretRelayError({ message: error.message });
};

const probeRelay = Effect.fn("BanneretEnrolment.probe")(function* (input: string) {
  const address = parseBanneretRelayAddress(input);
  if (!address.ok) return yield* fail(address.message);
  const reply = yield* Effect.flatMap(Clock.currentTimeMillis, (now) =>
    relayFetch({
      origin: address.origin,
      method: "GET",
      target: "/relay/v1/capabilities",
      nowMs: now,
    }),
  ).pipe(Effect.mapError((error) => plainFailure(error, address.origin)));
  const capabilities = yield* decodePublicCapabilities(reply.body).pipe(
    Effect.mapError(
      // oxlint-disable-next-line t3code/require-error-cause -- Remote errors can include private URLs and response bodies.
      () => new BanneretRelayError({ message: "That address is not a Banneret relay." }),
    ),
  );
  if (
    capabilities.enrolment.start !== "/relay/v1/enroll/start" ||
    capabilities.displayName.length === 0 ||
    capabilities.displayName.length > 80
  ) {
    return yield* fail("That address is not a relay this version of Banneret Hub can join.");
  }
  return {
    origin: address.origin,
    displayName: capabilities.displayName,
  };
});

/** What every relay instance shares: the server's services and the layer's scope. */
interface RelayShared {
  readonly options: EnrolmentOptions;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly secrets: ServerSecretStore.ServerSecretStore["Service"];
  readonly environmentId: string;
  readonly facts: BanneretFacts["Service"];
  readonly context: Context.Context<ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path>;
  readonly clock: Clock.Clock;
  readonly accounts: typeof WorkspaceAccounts.Service;
  readonly relaysDir: string;
  /** The layer's scope: a relay added by a `start` call must outlive that call. */
  readonly scope: Scope.Scope;
  /** Tells the manager that this relay changed. */
  readonly changed: Effect.Effect<void>;
}

/**
 * One relay's enrolment. `loaded` is its state file's contents, or undefined for a relay this
 * environment has not tried before (no file yet; `start` writes one before any secret).
 */
const makeRelay = Effect.fn("BanneretEnrolment.makeRelay")(function* (
  shared: RelayShared,
  origin: string,
  loaded: Persisted | undefined,
  unreadable: Set<string>,
) {
  const { options, fs, path, secrets, environmentId, facts, context, clock } = shared;
  const stateFile = path.join(shared.relaysDir, `${relayHash(origin)}.json`);
  const workspaceId = enterpriseWorkspaceId(origin);
  const recovering = () => unreadable.has(workspaceId);
  const KEY_SECRET = keySecret(origin);
  const TOKEN_SECRET = tokenSecret(origin);
  const NEXT_KEY_SECRET = nextKeySecret(origin);
  const lock = yield* Semaphore.make(1);
  const locked = lock.withPermits(1);
  const capabilityReads = yield* Semaphore.make(1);
  const policyReads = yield* Semaphore.make(1);
  const secretPolicy = makeSecretPolicy();
  const { requestScrub } = yield* ProviderLogCleanup;
  const chatPolicy = makeChatPolicy();
  const policyFor = (from: Configured) =>
    chatPolicy.current(from.machineId, "id" in from.me ? from.me.id : undefined);
  const nowMs = () => Clock.currentTimeMillis;
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  let current: Persisted = { state: "none", relayOrigin: origin };
  /** Fail closed: this join's latest answer failed verification, so its locks are not trusted. */
  const failedClosed = (state: Persisted) =>
    options.failClosed &&
    (state.state === "configured"
      ? state.unverified === true
      : state.state === "approved" &&
        state.held?.signingRequired === true &&
        health === "invalid_capabilities");
  (yield* LocalSecretPolicy).register(() =>
    current.state === "configured" ? secretPolicy.currentScanner() : null,
  );
  let onDisk = loaded !== undefined;
  let health: BanneretRelayHealth | undefined;
  /** The configured machine the relay refused: it sends nothing but a capabilities check until one verifies. */
  let suspended: string | undefined;
  /** Facts refusals since the last accepted facts call; a verified answer lifts them only after a hold. */
  let factsRefusals = 0;
  let liftAfterMs = 0;
  /** Counts refusals, so a recovery read that began before the latest one cannot lift it. */
  let refusals = 0;
  let unreachableSince: string | undefined;
  let etag: string | undefined;
  let snapshotEtag: string | undefined;
  let capabilitiesVersion: string | undefined;
  let hasAnswerGuidance = false;
  let staleCapabilities = 0;
  /** The machine policy fingerprint the last capabilities answer named. */
  let advertisedPolicy: string | undefined;
  let pauseAdvertisement: { machineId: string; supported: boolean } | undefined;
  let boardTasks: ReadonlyArray<BoardTaskEntry> = [];
  let allows: FeatureService["enabled"] = () => Effect.succeed(true);
  // Usage percentages leave this machine only where the company policy allows it and the person turned
  // sharing on for a machine that is not hidden. A person who never saved Sharing shares nothing.
  const sharesUsageFrom = (from: Configured) =>
    Effect.map(
      allows("usageDisplay", from.relayOrigin),
      (allowed) => allowed && from.sharing?.shareUsage === true && from.sharing.share !== "hidden",
    );
  let backoffMs = 0;
  let lastMarkSaveMs = 0;
  // The counter saved by the previous run; signed calls wait until the clock has passed it.
  let startupMark: bigint | null = null;
  let counter = new RelayCounter(() => clock.currentTimeMillisUnsafe());

  let wakeSignal = Deferred.makeUnsafe<void>();
  let stepping = false;
  let stepsDone = 0;
  let lastConfirmMs = Number.NEGATIVE_INFINITY;
  /** The one on-demand heartbeat in flight: callers join it, and the driver ends it. */
  let refresh: { readonly done: Deferred.Deferred<void>; readonly after: number } | undefined;
  const wake = Effect.sync(() => {
    const signal = wakeSignal;
    wakeSignal = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(signal, Effect.void);
  });

  let changeSignal = Deferred.makeUnsafe<void>();
  const notify = Effect.sync(() => {
    const signal = changeSignal;
    changeSignal = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(signal, Effect.void);
  }).pipe(Effect.andThen(shared.changed));

  const beforeWrite = (step: string) => options.beforeWrite?.(step) ?? Effect.void;

  // All writes run under the lock. Repair holds survive until verified setup or explicit removal.
  // Save the hold in the first replacement file, including the staging `none`.
  const persist = Effect.fn("BanneretEnrolment.persist")(function* (
    next: Persisted,
    repairPending = recovering(),
  ) {
    next = { ...next, repairPending: repairPending ? true : undefined };
    yield* beforeWrite(`state:${next.state}`);
    const contents = yield* encodePersisted(next).pipe(Effect.orDie);
    const staging = `${stateFile}.staging-${process.pid}`;
    yield* fs.makeDirectory(path.dirname(stateFile), { recursive: true }).pipe(Effect.orDie);
    yield* fs.writeFileString(staging, contents).pipe(Effect.orDie);
    if (!onDisk && recovering()) {
      yield* fs
        .link(stateFile, stateFile + ".unreadable-" + NodeCrypto.randomUUID())
        .pipe(Effect.orDie);
    }
    yield* retryLockedRename(fs.rename(staging, stateFile)).pipe(Effect.orDie);
    if (repairPending) unreadable.add(workspaceId);
    else unreadable.delete(workspaceId);
    if (!isEnrolled(next)) {
      secretPolicy.clear();
      chatPolicy.clear();
      capabilitiesVersion = undefined;
      hasAnswerGuidance = false;
      advertisedPolicy = undefined;
    }
    current = next;
    onDisk = true;
    yield* notify;
    yield* requestScrub;
  });
  const setSecret = (name: string, value: Uint8Array) =>
    beforeWrite(`set:${name}`).pipe(Effect.andThen(secrets.set(name, value)), Effect.orDie);
  const removeSecret = (name: string) =>
    beforeWrite(`remove:${name}`).pipe(Effect.andThen(secrets.remove(name)), Effect.orDie);
  const readSecret = (name: string) =>
    secrets.get(name).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- Remote errors can include private URLs and response bodies.
          new RelayCallError({
            status: 0,
            code: "credentials_unavailable",
            message: "Could not read this Hub's relay credentials.",
            retryable: true,
          }),
      ),
    );
  const removeSecrets = Effect.all([removeSecret(KEY_SECRET), removeSecret(TOKEN_SECRET)], {
    discard: true,
  });

  const withWorkspaces = <A, E>(
    effect: Effect.Effect<A, E, ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path>,
  ) => Effect.provideContext(effect, context);

  const putWorkspace = Effect.fn("BanneretEnrolment.putWorkspace")(function* (
    relayOrigin: string,
    displayName: string,
  ) {
    const id = enterpriseWorkspaceId(relayOrigin);
    const now = yield* nowIso;
    const existing = (yield* withWorkspaces(Workspaces.list())).workspaces.find(
      (workspace) => workspace.id === id && workspace.deleted !== true,
    );
    const workspace: BanneretWorkspace = {
      ...(existing && withWorkspaceClaims(existing, new Map(), now)),
      id,
      name: existing?.name ?? displayName,
      kind: "enterprise",
      projectKeys: existing?.projectKeys ?? [],
      relay: { origin: relayOrigin, displayName },
      updatedAt: now,
    };
    yield* beforeWrite("workspace");
    yield* withWorkspaces(Workspaces.put({ workspaces: [workspace] }));
  });

  const tombstoneWorkspace = Effect.fn("BanneretEnrolment.tombstoneWorkspace")(function* (
    relayOrigin: string,
  ) {
    const id = enterpriseWorkspaceId(relayOrigin);
    const existing = (yield* withWorkspaces(Workspaces.list())).workspaces.find(
      (workspace) => workspace.id === id && workspace.deleted !== true,
    );
    if (existing === undefined) return;
    const now = yield* nowIso;
    yield* beforeWrite("workspace");
    yield* withWorkspaces(
      Workspaces.put({
        workspaces: [
          {
            ...withWorkspaceClaims(
              existing,
              new Map(
                Object.keys(existing.projectClaims ?? {})
                  .concat(existing.projectKeys)
                  .map((key) => [key, true]),
              ),
              now,
            ),
            deleted: true,
          },
        ],
      }),
    );
  });

  const toNone = Effect.fn("BanneretEnrolment.toNone")(function* (
    reason: string,
    message?: string,
    refusedLogin?: string,
    repairPending = recovering() || current.state === "configured",
    extra?: { readonly renew?: { displayName: string; label: string; kind: MachineKind } },
  ) {
    const held = repairPending ? heldOf(current, failedClosed(current)) : undefined;
    yield* persist(
      {
        state: "none",
        relayOrigin: origin,
        ...(held && { held }),
        ...(refusedLogin ? { refusedLogin } : {}),
        reason,
        ...(message === undefined ? {} : { message }),
        ...(extra?.renew && { renew: extra.renew }),
      },
      repairPending,
    );
    health = undefined;
    unreachableSince = undefined;
    if (shared.accounts) yield* shared.accounts.forget(origin);
    yield* removeSecrets;
    yield* notify;
  });

  const toRevoked = Effect.fn("BanneretEnrolment.toRevoked")(function* (
    from: Enrolled,
    details: unknown,
  ) {
    const source =
      typeof details === "object" && details !== null && "reason" in details
        ? details.reason
        : undefined;
    const reason =
      typeof source === "string" &&
      [
        "outside_grant_lost",
        "outside_entry_removed",
        "outside_2fa_off",
        "outside_identity_mismatch",
      ].includes(source)
        ? source
        : /replac/i.test(String(source ?? ""))
          ? "replaced"
          : "removed";
    yield* persist({
      state: "revoked",
      relayOrigin: from.relayOrigin,
      displayName: from.displayName,
      label: from.label,
      ...(from.state === "configured" ? { refusedLogin: from.me.login } : {}),
      reason,
    });
    health = undefined;
    unreachableSince = undefined;
    if (shared.accounts) yield* shared.accounts.forget(origin);
    yield* removeSecrets;
    yield* notify;
  });

  /** Runs `effect` under the lock only while the state is still the one a relay call started from. */
  const whileStill = <A>(
    from: Persisted,
    effect: Effect.Effect<A>,
  ): Effect.Effect<Option.Option<A>> =>
    locked(
      Effect.suspend(() => {
        const same =
          current.state === from.state ||
          (isPending(current) && isPending(from)) ||
          (isEnrolled(current) && isEnrolled(from));
        const sameRun =
          same &&
          (isPending(current) && isPending(from)
            ? current.pairingId === from.pairingId
            : isEnrolled(current) && isEnrolled(from)
              ? current.machineId === from.machineId
              : true);
        return sameRun ? Effect.asSome(effect) : Effect.succeedNone;
      }),
    );

  const nextBackoff = () => {
    backoffMs = Math.min(options.maxBackoffMs, backoffMs === 0 ? 2000 : backoffMs * 2);
    return backoffMs;
  };
  // A relay's delay is advice: 0 would spin and a huge value overflows the timer.
  const clampDelay = (ms: number) =>
    Number.isNaN(ms)
      ? options.pollFloorMs
      : Math.min(options.maxBackoffMs, Math.max(options.pollFloorMs, ms));

  // Start-up makes the files agree with one state of the table.
  if (loaded !== undefined) {
    current = loaded;
    if (loaded.repairPending) unreadable.add(workspaceId);
    if (failedClosed(loaded)) health = "invalid_capabilities";
    if (loaded.state === "configured" && loaded.refused) {
      suspended = loaded.machineId;
      health = "refused";
    }
    if (isEnrolled(loaded) && loaded.counterMark !== undefined) {
      startupMark = BigInt(loaded.counterMark);
      counter = new RelayCounter(() => clock.currentTimeMillisUnsafe(), startupMark);
    }
  }
  const reconcileStartup = locked(
    Effect.gen(function* () {
      if (!onDisk && recovering()) return;
      let hasKey = Option.isSome(yield* readSecret(KEY_SECRET));
      const hasToken = Option.isSome(yield* readSecret(TOKEN_SECRET));
      const nextKey = yield* readSecret(NEXT_KEY_SECRET);
      // A join again saved `requested` but stopped before its key replaced the old one.
      if (isPending(current) && Option.isSome(nextKey)) {
        yield* setSecret(KEY_SECRET, nextKey.value);
        hasKey = true;
      }
      if (Option.isSome(nextKey)) yield* removeSecret(NEXT_KEY_SECRET);
      switch (current.state) {
        case "none":
        case "revoked":
          if (hasKey || hasToken) yield* removeSecrets;
          break;
        case "requested":
        case "awaiting_approval":
          if (!hasKey) yield* toNone("key_lost");
          else if (hasToken) yield* removeSecret(TOKEN_SECRET);
          break;
        case "approved":
        case "configured":
          if (!hasKey || !hasToken) yield* toNone(hasKey ? "token_lost" : "key_lost");
          break;
      }
    }),
  );
  let startupReconciled = Result.isSuccess(yield* Effect.result(reconcileStartup));

  const loadKey = readSecret(KEY_SECRET).pipe(Effect.map(Option.map((seed) => keyFromSeed(seed))));
  const loadCredentials = Effect.gen(function* () {
    const key = yield* loadKey;
    const token = yield* readSecret(TOKEN_SECRET);
    if (Option.isNone(key) || Option.isNone(token)) {
      return yield* new RelayCallError({
        status: 0,
        code: "credentials_missing",
        message: "This Hub lost its machine key.",
        retryable: false,
      });
    }
    return { key: key.value, token: Buffer.from(token.value).toString("utf8") };
  });

  const awaitClock = Effect.gen(function* () {
    if (startupMark === null) return;
    const wait = waitBeforeSigning(yield* nowMs(), startupMark, options.maxClockWaitMs);
    if (wait === "clock_wrong") {
      return yield* new RelayCallError({
        status: 0,
        code: "clock_wrong",
        message: "This machine's clock is wrong.",
        retryable: false,
      });
    }
    if (wait > 0) yield* Effect.sleep(wait);
    startupMark = null;
  });

  const saveCounterMark = Effect.gen(function* () {
    const now = yield* nowMs();
    if (now - lastMarkSaveMs < options.counterSaveMs) return;
    lastMarkSaveMs = now;
    yield* locked(
      Effect.suspend(() =>
        isEnrolled(current)
          ? persist({ ...current, counterMark: counter.mark.toString() })
          : Effect.void,
      ),
    );
  });

  /** Undefined only for an unpinned answer that does not decode, which suspends policy as before. */
  const readEnrolledCapabilities = Effect.fn("BanneretEnrolment.readEnrolledCapabilities")(
    function* (from: Enrolled, reply: RelayReply) {
      const decoded = decodeEnrolledCapabilities(reply.body);
      const proof = proofOf(from);
      if (proof.mode === "unpinned") {
        if (Option.isNone(decoded)) return undefined;
        const {
          me: { machineId, ...me },
          expiresAt: _expiresAt,
          ...policy
        } = decoded.value;
        return { me, machineId, ...policy, stamp: undefined };
      }
      if (
        !reply.capabilitiesStamp ||
        Option.isNone(decoded) ||
        decoded.value.me.id !== proof.trust.memberId ||
        decoded.value.me.machineId !== from.machineId
      ) {
        return yield* invalidCapabilities();
      }
      const {
        me: { machineId, ...me },
        expiresAt,
        ...policy
      } = decoded.value;
      if (expiresAt !== undefined) {
        const expiry = DateTime.make(expiresAt);
        if (
          Option.isNone(expiry) ||
          DateTime.formatIso(expiry.value).slice(0, 19) !== expiresAt.slice(0, 19) ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(expiresAt) ||
          DateTime.toEpochMillis(expiry.value) <= (yield* nowMs())
        )
          return yield* invalidCapabilities();
      }
      return { me, machineId, ...policy, stamp: reply.capabilitiesStamp };
    },
  );

  const updateHealth = Effect.fn("BanneretEnrolment.updateHealth")(function* (
    error: RelayCallError | null,
  ) {
    if (!isEnrolled(current) || suspended === current.machineId) return;
    if (error === null) {
      if (health === "invalid_capabilities") return;
      health = "healthy";
      unreachableSince = undefined;
      return;
    }
    if (error.code === "clock_wrong" || error.code === "clock_skew") health = "clock_wrong";
    else if (error.code === "invalid_capabilities") {
      health = "invalid_capabilities";
      etag = undefined;
    } else if (error.code === "bad_response") health = "invalid_reply";
    else if (
      error.code === "unavailable" &&
      error.retryable &&
      typeof error.details === "object" &&
      error.details !== null &&
      "reason" in error.details &&
      error.details.reason === "outside_check_pending"
    )
      health = "outside_check_pending";
    else if (error.status === 0 || error.retryable || error.code === "redirect") {
      if (health !== "unreachable") unreachableSince = yield* nowIso;
      health = "unreachable";
    } else if (error.status === 401) {
      // `unauthenticated` on a token that worked: the relay no longer knows this machine at all.
      health = error.code === "unauthenticated" ? "unknown_machine" : "refused";
      if (health === "refused" && current.state === "configured") {
        suspended = current.machineId;
        refusals++;
      }
    } else if (error.status === 403) health = "forbidden";
    // Setup cannot finish on such an answer. Saying so offers Forget; silence would look like progress.
    else if (current.state === "approved") health = "invalid_reply";
  }, Effect.ensuring(notify));

  // Runs under the lock: updateHealth is called both with and without it.
  const saveRefusal = Effect.suspend(() =>
    current.state === "configured" && suspended === current.machineId && !current.refused
      ? persist({ ...current, refused: true }).pipe(Effect.uninterruptible)
      : Effect.void,
  );

  // Runs under the lock. Saved, so a restart does not turn the features back on.
  const saveUnverified = Effect.suspend(() =>
    options.failClosed && current.state === "configured" && current.pin && !current.unverified
      ? persist({ ...current, unverified: true }).pipe(Effect.uninterruptible)
      : Effect.void,
  );

  /** A call with the device token. `counter_reused` gets one retry with a fresh counter. */
  const signedCall = Effect.fn("BanneretEnrolment.signedCall")(function* (
    from: Enrolled,
    method: "GET" | "PUT" | "DELETE" | "POST" | "PATCH",
    target: string,
    ifNoneMatch?: string,
    body?: unknown,
    maxResponseBytes?: number,
  ): Effect.fn.Return<RelayReply, RelayCallError> {
    // Refused: no data leaves this machine. Only a body-free capabilities check (to recover) and
    // the person's own Leave go out; credentials and policy stay. Checked again right before each
    // send, retries included, since a refusal can land while this call waits.
    const notRefused = Effect.suspend(() =>
      from.state === "configured" &&
      suspended === from.machineId &&
      !(method === "GET" && target === CAPABILITIES_PATH && ifNoneMatch === undefined) &&
      !(
        method === "DELETE" && target === `/relay/v1/machines/${encodeURIComponent(from.machineId)}`
      )
        ? Effect.fail(
            new RelayCallError({
              status: 401,
              code: "suspended",
              message:
                "The relay refused this machine, so nothing is sent until it accepts it again.",
              retryable: false,
            }),
          )
        : Effect.void,
    );
    yield* notRefused;
    const policy =
      from.state === "configured" && relayBodyNeedsScan(method, target, body)
        ? yield* scannerFor(from)
        : undefined;
    const credentials = yield* loadCredentials.pipe(Effect.tapError(updateHealth));
    yield* awaitClock.pipe(Effect.tapError(updateHealth));
    const attempt = Effect.andThen(notRefused, () =>
      Effect.flatMap(nowMs(), (now) =>
        relayFetch({
          origin: from.relayOrigin,
          ...(from.state === "configured" ? { relayLogin: from.me.login } : {}),
          method,
          target,
          nowMs: now,
          ...(ifNoneMatch === undefined ? {} : { ifNoneMatch }),
          ...(body === undefined ? {} : { body }),
          ...(policy === undefined
            ? {}
            : {
                checkBody: (bytes) =>
                  policy.checkBody(bytes) ??
                  (from.state === "configured"
                    ? checkChatWrite(policyFor(from), method, target, body)
                    : undefined),
              }),
          ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
          ...(isCapabilitiesTarget(target) && { capabilities: proofOf(from) }),
          signer: {
            kind: "device",
            key: credentials.key,
            token: credentials.token,
            machineId: from.machineId,
            counter: counter.next(),
          },
        }),
      ),
    );
    const outcome = yield* attempt.pipe(
      Effect.catchIf(
        (error) => error.code === "counter_reused",
        () => attempt,
      ),
      Effect.result,
    );
    yield* saveCounterMark;
    if (Result.isSuccess(outcome)) {
      // While approved, finishSetup decides: an answer without `me` is not healthy.
      if (from.state === "configured" && !isCapabilitiesTarget(target)) yield* updateHealth(null);
      return outcome.success;
    }
    const error = outcome.failure;
    if (error.code === SECRET_PATTERNS_UNAVAILABLE) return yield* error;
    if (error.code === "token_revoked" && !isPinned(from)) {
      yield* whileStill(from, toRevoked(from, error.details));
    } else if (error.code === "token_revoked") {
      // Pinned: an unsigned refusal never deletes credentials. The person confirms by forgetting
      // this machine or joining again; until then it shows `refused` and keeps its last policy.
      yield* whileStill(from, Effect.andThen(updateHealth(error), saveRefusal));
    } else if (
      !isCapabilitiesTarget(target) &&
      (error.status !== 403 || refusesConnection(from.machineId, method, target, error)) &&
      !(from.state === "approved" && error.code === "unauthenticated")
    ) {
      // While approved, `unauthenticated` asks for a re-issued token first (finishSetup).
      yield* updateHealth(error);
      yield* whileStill(from, saveRefusal);
    }
    return yield* error;
  });

  const pollPairing = (relayOrigin: string, pairingId: string, key: MachineKey) =>
    Effect.flatMap(nowMs(), (now) =>
      relayFetch({
        origin: relayOrigin,
        method: "POST",
        target: "/relay/v1/enroll/poll",
        body: { pairingId },
        signer: { kind: "enrolment", key },
        nowMs: now,
      }).pipe(Effect.flatMap((reply) => decodeReply(PollReply, reply))),
    ).pipe(Effect.result);

  /** A failed poll: 404 and other refusals end in none; 429, 503 and network errors back off. */
  const pollFailed = Effect.fn("BanneretEnrolment.pollFailed")(function* (
    from: PendingState | Approved,
    error: RelayCallError,
  ) {
    if (error.status === 404) {
      yield* whileStill(from, toNone("not_found"));
      return 0;
    }
    // A wrong clock ends the join, so the person reads the relay's words and can fix it.
    if ((error.retryable && error.code !== "clock_skew") || error.status === 0) {
      return error.retryAfterMs === undefined ? nextBackoff() : clampDelay(error.retryAfterMs);
    }
    yield* whileStill(from, toNone("refused", error.message));
    return 0;
  });

  // One driver fiber. It acts only in requested, awaiting_approval, approved and configured, so an
  // environment with no enrolment makes no relay call.
  const pollOnce = Effect.fn("BanneretEnrolment.poll")(function* (from: PendingState) {
    // A join again saves `requested` before its key replaces the old one; the new key wins.
    const next = yield* readSecret(NEXT_KEY_SECRET);
    const key = Option.isSome(next) ? Option.some(keyFromSeed(next.value)) : yield* loadKey;
    if (Option.isNone(key)) {
      yield* whileStill(from, toNone("key_lost"));
      return 0;
    }
    const outcome = yield* pollPairing(from.relayOrigin, from.pairingId, key.value);
    if (Result.isFailure(outcome)) return yield* pollFailed(from, outcome.failure);
    backoffMs = 0;
    const reply = outcome.success;
    const delay = clampDelay(reply.retryAfterMs);
    switch (reply.state) {
      case "pending":
        return delay;
      case "awaiting_approval":
        if (from.state !== "awaiting_approval" || from.expiresAt !== reply.expiresAt) {
          yield* whileStill(
            from,
            persist({ ...from, state: "awaiting_approval", expiresAt: reply.expiresAt }),
          );
        }
        return delay;
      case "approved": {
        const { token, machineId } = reply;
        if (token === undefined || machineId === undefined) {
          yield* whileStill(from, toNone("token_lost"));
          return 0;
        }
        const trust = offeredTrust(reply);
        if (Option.isNone(trust)) {
          yield* whileStill(from, toNone("invalid_capabilities", invalidCapabilities().message));
          return 0;
        }
        yield* whileStill(
          from,
          Effect.gen(function* () {
            yield* setSecret(TOKEN_SECRET, Buffer.from(token, "utf8"));
            yield* persist({
              state: "approved",
              ...(trust.value && { capabilitiesTrust: trust.value }),
              ...(reply.machinePolicyPublicKey !== undefined && {
                machinePolicyKey: reply.machinePolicyPublicKey,
              }),
              ...(from.held && { held: from.held }),
              relayOrigin: from.relayOrigin,
              displayName: from.displayName,
              pairingId: from.pairingId,
              machineId,
              label: from.label,
              kind: from.kind,
              startedAt: from.startedAt,
            });
          }),
        );
        return 0;
      }
      case "refused":
      case "expired": {
        const reason = reply.reason ?? reply.state;
        const renew =
          reason === "code_expired" && from.state === "requested"
            ? { displayName: from.displayName, label: from.label, kind: from.kind }
            : undefined;
        yield* whileStill(
          from,
          toNone(reason, undefined, reply.account?.login, undefined, renew && { renew }),
        );
        return 0;
      }
    }
  });

  const findReplaced = Effect.fn("BanneretEnrolment.findReplaced")(function* (
    from: Enrolled & { readonly startedAt: string },
    meId: string,
  ) {
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const query: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const reply = yield* signedCall(from, "GET", `/relay/v1/machines?limit=100${query}`);
      const machines = yield* decodeReply(MachinesReply, reply);
      const replaced = machines.items.find(
        (machine) =>
          machine.revokedAt !== undefined &&
          machine.environmentId === environmentId &&
          machine.ownerId === meId &&
          machine.revokedAt >= from.startedAt.replace(/\.\d{3}Z$/, "Z"),
      );
      if (replaced !== undefined) return replaced.label;
      cursor = machines.nextCursor;
      if (cursor === null) return undefined;
    }
    return undefined;
  });

  /**
   * Approved, and the token was refused as `unauthenticated` before any call made with it succeeded:
   * the reply that carried the latest token was lost, or a later poll replaced it. Poll the pairing
   * again and store the fresh token; the next step retries setup with it.
   */
  const reissue = Effect.fn("BanneretEnrolment.reissue")(function* (
    from: Approved,
    refusal: RelayCallError,
  ) {
    const key = yield* loadKey;
    if (Option.isNone(key)) {
      yield* whileStill(from, toNone("key_lost"));
      return 0;
    }
    const outcome = yield* pollPairing(from.relayOrigin, from.pairingId, key.value);
    if (Result.isFailure(outcome)) return yield* pollFailed(from, outcome.failure);
    const reply = outcome.success;
    switch (reply.state) {
      case "approved": {
        const { token } = reply;
        if (token === undefined || reply.machineId !== from.machineId) {
          // The relay saw this machine's token used, so it is not lost: some other refusal.
          yield* updateHealth(refusal);
          return nextBackoff();
        }
        const trust = offeredTrust(reply);
        if (Option.isNone(trust)) {
          yield* whileStill(from, updateHealth(invalidCapabilities()));
          return nextBackoff();
        }
        // Nothing is pinned while approved, so the latest approval's offer replaces the earlier one.
        yield* whileStill(
          from,
          Effect.gen(function* () {
            yield* setSecret(TOKEN_SECRET, Buffer.from(token, "utf8"));
            const machinePolicyKey = reply.machinePolicyPublicKey;
            if (
              current.state !== "approved" ||
              (Equal.equals(current.capabilitiesTrust, trust.value) &&
                current.machinePolicyKey === machinePolicyKey)
            )
              return;
            const { capabilitiesTrust: _, machinePolicyKey: _key, ...rest } = current;
            yield* persist({
              ...rest,
              ...(trust.value && { capabilitiesTrust: trust.value }),
              ...(machinePolicyKey !== undefined && { machinePolicyKey }),
            });
          }),
        );
        return nextBackoff();
      }
      case "refused":
      case "expired":
        yield* whileStill(
          from,
          toNone(reply.reason ?? reply.state, undefined, reply.account?.login),
        );
        return 0;
      case "pending":
      case "awaiting_approval":
        yield* whileStill(from, toNone("token_lost"));
        return 0;
    }
  });

  // One policy read at a time, so a slow answer cannot read as an older revision.
  const syncMachinePolicy = policyReads.withPermits(1)(
    Effect.gen(function* () {
      const from = current;
      if (from.state !== "configured" || !from.machinePolicy) return;
      if (!MachinePolicy.needsFetch(from.machinePolicy, advertisedPolicy)) return;
      const reply = yield* signedCall(from, "GET", MACHINE_POLICY_PATH).pipe(Effect.option);
      // An unreachable relay, or one that stopped serving it, leaves the applied policy in place.
      if (Option.isNone(reply)) return;
      yield* whileStill(
        from,
        Effect.suspend(() => {
          if (current.state !== "configured" || !current.machinePolicy) return Effect.void;
          const machinePolicy = MachinePolicy.receivePolicy(
            current.machinePolicy,
            current.relayOrigin,
            reply.value.body,
            current.pin?.trust.capabilitiesPublicKey,
          );
          return Equal.equals(machinePolicy, current.machinePolicy)
            ? Effect.void
            : persist({ ...current, machinePolicy }).pipe(Effect.uninterruptible);
        }),
      );
    }),
  );

  const finishSetup = Effect.fn("BanneretEnrolment.finishSetup")(function* (from: Approved) {
    // A keyless (or key-dropping) approval never replaces a pinned join: setup waits, the hold stays.
    if (from.held?.signingRequired && from.capabilitiesTrust === undefined) {
      yield* whileStill(from, updateHealth(invalidCapabilities()));
      return nextBackoff();
    }
    const outcome = yield* Effect.gen(function* () {
      const capabilities = yield* signedCall(from, "GET", CAPABILITIES_PATH);
      const read = yield* readEnrolledCapabilities(from, capabilities);
      if (read === undefined) return yield* badReply(capabilities);
      const { me, machineId, team, pauseResource, stamp } = read;
      const replacedLabel = yield* findReplaced(from, me.id);
      if (from.repairPending) {
        // A repair lifts the held safeguards, so it first reads the pause state. A relay with neither
        // chat nor pause keeps none; then the answer above, naming this machine, is the whole check.
        const keepsPauseState = pauseResource === true || !offersNoChat(capabilities.body);
        if (machineId !== from.machineId && (machineId !== undefined || !keepsPauseState))
          return yield* invalidCapabilities();
        if (keepsPauseState) {
          yield* readRelayPause(
            {
              pauseSupport: Effect.succeed(pauseResource === true),
              signedChat: (method, target) => signedCall(from, method, "/relay/v1/chat/" + target),
            },
            false,
          );
        }
      }
      return {
        me,
        replacedLabel,
        pauseResource,
        capabilities,
        stamp,
        community: team?.preset === "community",
      };
    }).pipe(Effect.result);
    if (Result.isFailure(outcome)) {
      // Unpinned: signedCall already moved to revoked. Pinned: the refusal holds, so back off.
      if (outcome.failure.code === "token_revoked") return isPinned(from) ? nextBackoff() : 0;
      if (outcome.failure.status === 401 && outcome.failure.code === "unauthenticated") {
        return yield* reissue(from, outcome.failure);
      }
      yield* whileStill(from, updateHealth(outcome.failure));
      return nextBackoff();
    }
    backoffMs = 0;
    const { me, replacedLabel, community, pauseResource, capabilities, stamp } = outcome.success;
    const lastOkAt = yield* nowIso;
    yield* whileStill(
      from,
      Effect.gen(function* () {
        yield* putWorkspace(from.relayOrigin, from.displayName);
        const featurePolicy = readBanneretFeaturePolicy(capabilities.body, yield* nowMs());
        const safeguards = readBanneretSafeguards(capabilities.body, yield* nowMs());
        const machinePolicy = MachinePolicy.joinedPolicy(
          from.machinePolicyKey,
          from.held?.machinePolicy,
        );
        advertisedPolicy = MachinePolicy.advertisedPolicy(capabilities.body);
        // The pin, its first verified stamp and the policy it carried are saved in one write.
        yield* persist(
          {
            state: "configured",
            ...(from.capabilitiesTrust &&
              stamp && {
                pin: { trust: rotatedTrust(from.capabilitiesTrust, capabilities), stamp },
              }),
            ...(readWorkflow(capabilities.body).pool && { sandboxesRequired: true }),
            ...(machinePolicy && { machinePolicy }),
            relayOrigin: from.relayOrigin,
            displayName: from.displayName,
            machineId: from.machineId,
            label: from.label,
            kind: from.kind,
            community,
            me,
            ...(featurePolicy !== undefined && { featurePolicy }),
            ...(safeguards !== undefined && { safeguards }),
            lastOkAt,
            ...(replacedLabel === undefined ? {} : { replacedLabel }),
            // The mark signedCall saved meanwhile, not the one this step started from.
            ...(isEnrolled(current) && current.counterMark !== undefined
              ? { counterMark: current.counterMark }
              : {}),
          },
          false,
        );
        etag = featurePolicy === null ? undefined : capabilities.etag;
        if (!chatPolicy.advertise(from.machineId, me.id, capabilities.body, yield* nowMs()))
          etag = undefined;
        secretPolicy.advertise(from.machineId, capabilities.body, stamp !== undefined);
        yield* requestScrub;
        pauseAdvertisement = { machineId: from.machineId, supported: pauseResource === true };
        health = "healthy";
        unreachableSince = undefined;
      }),
    );
    yield* syncMachinePolicy;
    return options.healthIntervalMs;
  });

  const touchLastOk = Effect.fn("BanneretEnrolment.touchLastOk")(function* (from: Configured) {
    const lastOkAt = yield* nowIso;
    yield* whileStill(
      from,
      Effect.sync(() => {
        if (current.state === "configured") current = { ...current, lastOkAt };
      }),
    );
  });

  const applyCapabilities = Effect.fn("BanneretEnrolment.applyCapabilities")(function* (
    from: Configured,
    reply: RelayReply,
    secretRevision: number,
    startedAt: number,
  ) {
    const read = reply.status === 304 ? undefined : yield* readEnrolledCapabilities(from, reply);
    const lastOkAt = yield* nowIso;
    const applied = yield* whileStill(
      from,
      Effect.gen(function* () {
        if (current.state !== "configured" || secretRevision !== secretPolicy.revision())
          return false;
        // Only a verified (signed) full answer, from a read that began after the latest refusal,
        // lifts it; an unsigned machine can only join again.
        if (
          suspended === from.machineId &&
          (reply.status === 304 ||
            read?.stamp === undefined ||
            startedAt !== refusals ||
            (yield* nowMs()) < liftAfterMs)
        )
          return false;
        suspended = undefined;
        // A verified answer, 304s included, moves a rotated pin and lifts both holds.
        const rotated = reply.capabilitiesNextKey !== undefined;
        if (current.refused || current.unverified || rotated) {
          const { refused: _, unverified: _unverified, ...lifted } = current;
          const pin = lifted.pin && {
            ...lifted.pin,
            trust: rotatedTrust(lifted.pin.trust, reply),
          };
          yield* persist({ ...lifted, ...(pin && { pin }) }).pipe(Effect.uninterruptible);
        }
        const healthChanged = health !== "healthy";
        health = "healthy";
        unreachableSince = undefined;
        if (healthChanged) yield* notify;
        if (reply.status === 304) {
          current = { ...current, lastOkAt };
          return true;
        }
        const advertised = readBanneretFeaturePolicy(reply.body, yield* nowMs());
        const {
          featurePolicy: previous,
          safeguards: previousSafeguards,
          me: previousMe,
          ...state
        } = current;
        hasAnswerGuidance = read !== undefined && advertisesGuidance(reply.body);
        if (read === undefined) {
          // Unpinned only: an answer that does not decode suspends advertised policy, as before.
          etag = undefined;
          if (advertised !== undefined && previous === undefined)
            yield* persist({ ...current, featurePolicy: null }).pipe(Effect.uninterruptible);
          return true;
        }
        const { me, team, pauseResource, stamp } = read;
        const community = team?.preset === "community";
        const sandboxesRequired = readWorkflow(reply.body).pool !== undefined;
        const policyNamed = MachinePolicy.advertisedPolicy(reply.body);
        if (policyNamed !== advertisedPolicy) {
          advertisedPolicy = policyNamed;
          yield* notify;
        }
        // Once advertised, only an explicit, fresh policy can change the locks.
        const usable = advertised !== null && (advertised !== undefined || previous === undefined);
        const featurePolicy = usable
          ? advertised
          : "id" in previousMe && previousMe.id === me.id
            ? (previous ?? null)
            : null;
        // A missing or malformed value keeps what this member last read, and never turns anything on.
        const safeguards =
          readBanneretSafeguards(reply.body, yield* nowMs()) ??
          ("id" in previousMe && previousMe.id === me.id ? previousSafeguards : undefined);
        if (
          stamp?.revision !== state.pin?.stamp.revision ||
          !Equal.equals(featurePolicy, previous) ||
          !Equal.equals(safeguards, previousSafeguards) ||
          community !== Boolean(state.community) ||
          sandboxesRequired !== Boolean(state.sandboxesRequired) ||
          !Equal.equals(me, previousMe)
        ) {
          const { sandboxesRequired: _, ...rest } = state;
          yield* persist({
            ...rest,
            ...(state.pin && stamp && { pin: { trust: state.pin.trust, stamp } }),
            ...(sandboxesRequired && { sandboxesRequired: true }),
            me,
            community,
            lastOkAt,
            ...(featurePolicy !== undefined && { featurePolicy }),
            ...(safeguards !== undefined && { safeguards }),
          }).pipe(Effect.uninterruptible);
        } else {
          current = { ...current, lastOkAt };
        }
        const currentVersion =
          !secretPolicy.pending(from.machineId) || reply.etag === `"${capabilitiesVersion}"`;
        const chatUsable =
          currentVersion && chatPolicy.advertise(from.machineId, me.id, reply.body, yield* nowMs());
        etag = usable && chatUsable ? reply.etag : undefined;
        if (currentVersion) secretPolicy.advertise(from.machineId, reply.body, isPinned(current));
        yield* requestScrub;
        pauseAdvertisement = { machineId: from.machineId, supported: pauseResource === true };
        return true;
      }),
    );
    // Not applied (the join or the secret policy changed meanwhile): the next read decides.
    return Option.getOrElse(applied, () => false);
  });

  // One capabilities read at a time, so a response from before a config change cannot restore old locks.
  const readCapabilities = (from: Configured, ifNoneMatch?: string, maxResponseBytes?: number) =>
    capabilityReads.withPermits(1)(
      Effect.gen(function* () {
        const latest = yield* whileStill(
          from,
          Effect.sync(() => current),
        );
        if (Option.isNone(latest) || latest.value.state !== "configured")
          return yield* invalidCapabilities();
        const secretRevision = secretPolicy.revision();
        const startedAt = refusals;
        return yield* signedCall(
          latest.value,
          "GET",
          CAPABILITIES_PATH,
          ifNoneMatch,
          undefined,
          maxResponseBytes,
        ).pipe(
          Effect.tap((reply) => applyCapabilities(from, reply, secretRevision, startedAt)),
          Effect.tapError((error) =>
            whileStill(
              from,
              Effect.suspend(() => {
                const unverified = error.code === "invalid_capabilities";
                return Effect.andThen(
                  unverified && health === "invalid_capabilities"
                    ? Effect.void
                    : Effect.andThen(updateHealth(error), saveRefusal),
                  unverified ? saveUnverified : Effect.void,
                );
              }),
            ),
          ),
        );
      }),
    );

  const scannerFor = (from: Configured) =>
    secretPolicy
      .scanner(
        from.machineId,
        readCapabilities(from),
        signedCall(from, "GET", SECRET_PATTERNS_PATH),
      )
      .pipe(Effect.tap(() => requestScrub));

  // The heartbeat (P1-15): machine facts, plus activity facts for this relay's Enterprise projects
  // only (Facts.ts). Its outcome is the machine's health; 401 token_revoked moves an unpinned join to
  // revoked in signedCall. While refused it only checks capabilities. A failed send only reschedules.
  const heartbeat = Effect.fn("BanneretEnrolment.heartbeat")(function* (from: Configured) {
    if (suspended === from.machineId) {
      const holdMs = liftAfterMs - (yield* nowMs());
      if (holdMs > 0) return holdMs;
      yield* readCapabilities(from).pipe(Effect.ignore);
      if (suspended === from.machineId) return nextBackoff();
      backoffMs = 0;
      // After a facts refusal, the next facts call is the probe: send it now.
      return factsRefusals > 0 ? 0 : options.healthIntervalMs;
    }
    const tasks = (yield* allows("tasksAndLeases", from.relayOrigin)) ? boardTasks : [];
    const shareUsage = yield* sharesUsageFrom(from);
    const collected = yield* facts.collect(
      from.relayOrigin,
      (links) => taskIdForLinks(tasks, links),
      shareUsage,
    );
    const signedPolicy = from.machinePolicy?.applied?.fingerprint;
    const body = factsRequestBody(
      {
        ...machineFacts(environmentId, from.label, from.kind),
        ...(from.community && { share: "hidden" }),
        ...from.sharing,
        ...(!shareUsage && { shareUsage: false }),
      },
      signedPolicy === undefined ? collected : { ...collected, policyFingerprint: signedPolicy },
    );
    const outcome = yield* signedCall(from, "POST", FACTS_PATH, undefined, body).pipe(
      Effect.result,
    );
    if (Result.isFailure(outcome)) {
      const error = outcome.failure;
      if (error.code === "token_revoked" && !isPinned(from)) return 0;
      if (suspended === from.machineId) {
        // A relay that still answers capabilities but refuses facts would flap every interval.
        factsRefusals++;
        const holdMs = Math.min(
          REFUSAL_HOLD_MAX_MS,
          options.healthIntervalMs * 2 ** Math.min(factsRefusals - 1, 16),
        );
        liftAfterMs = (yield* nowMs()) + holdMs;
        return holdMs;
      }
      if (error.code === SECRET_PATTERNS_UNAVAILABLE && secretPolicy.pending(from.machineId)) {
        yield* readCapabilities(from).pipe(Effect.ignore);
        return options.healthIntervalMs;
      }
      if (error.retryable || error.status === 0) {
        return error.retryAfterMs === undefined ? nextBackoff() : clampDelay(error.retryAfterMs);
      }
      return options.healthIntervalMs;
    }
    backoffMs = 0;
    factsRefusals = 0;
    liftAfterMs = 0;
    const reply = Option.getOrUndefined(decodeFactsReply(outcome.success.body));
    const refresh = yield* whileStill(
      from,
      Effect.sync(() => {
        if (current.state !== "configured") return false;
        snapshotEtag = reply?.snapshotEtag;
        const version = reply?.capabilitiesVersion;
        const versionDiffers = version !== undefined && `"${version}"` !== etag;
        const lastVersion =
          capabilitiesVersion === undefined ? current.pin?.stamp.etag : `"${capabilitiesVersion}"`;
        const versionChanged =
          version !== undefined &&
          (lastVersion === undefined ? versionDiffers : `"${version}"` !== lastVersion);
        if (versionChanged) {
          secretPolicy.invalidate(from.machineId);
          etag = undefined;
        }
        if (version !== undefined) capabilitiesVersion = version;
        return secretPolicy.pending(from.machineId) || versionDiffers || !("role" in from.me);
      }),
    );
    if (Option.isNone(refresh)) return options.healthIntervalMs;
    if (refresh.value) {
      yield* readCapabilities(from).pipe(Effect.ignore);
    } else {
      yield* touchLastOk(from);
    }
    yield* syncMachinePolicy;
    return options.healthIntervalMs;
  });

  const step = Effect.gen(function* () {
    if (!startupReconciled) {
      const result = yield* Effect.result(reconcileStartup);
      if (Result.isFailure(result)) return nextBackoff();
      startupReconciled = true;
    }
    const state = current;
    switch (state.state) {
      case "none":
      case "revoked":
        return "idle" as const;
      case "requested":
      case "awaiting_approval":
        return yield* pollOnce(state);
      case "approved":
        return yield* finishSetup(state);
      case "configured":
        return yield* heartbeat(state);
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Banneret relay step failed", cause).pipe(Effect.as(nextBackoff())),
    ),
  );

  // The wake signal is taken before the step, so a wake during the step is not lost.
  yield* Effect.forkIn(
    Effect.forever(
      Effect.suspend(() => {
        const signal = wakeSignal;
        stepping = true;
        return step.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              stepping = false;
              stepsDone++;
              if (refresh && stepsDone >= refresh.after) {
                Deferred.doneUnsafe(refresh.done, Effect.void);
                refresh = undefined;
              }
            }),
          ),
          Effect.tap(() => notify),
          Effect.flatMap((delay) =>
            delay === "idle"
              ? Deferred.await(signal)
              : Deferred.await(signal).pipe(
                  Effect.timeoutOrElse({ duration: delay, orElse: () => Effect.void }),
                ),
          ),
        );
      }),
    ),
    shared.scope,
  );

  const view = (): BanneretEnrolmentView => {
    const state = current;
    switch (state.state) {
      case "none":
        return {
          ...noneView(origin),
          ...(state.held?.featurePolicy !== undefined && {
            featurePolicy: state.held.featurePolicy,
          }),
          ...(state.held?.safeguards !== undefined && { safeguards: state.held.safeguards }),
          ...failedPolicy(state.held?.machinePolicy),
          ...policyLimits(state.held?.machinePolicy),
          ...(state.refusedLogin ? { refusedLogin: state.refusedLogin } : {}),
          ...(state.reason === undefined ? {} : { reason: state.reason }),
          ...(state.message === undefined ? {} : { message: state.message }),
          ...state.renew,
        };
      case "requested":
      case "awaiting_approval":
        return {
          state: state.state,
          workspaceId: enterpriseWorkspaceId(state.relayOrigin),
          relayOrigin: state.relayOrigin,
          displayName: state.displayName,
          pairingId: state.pairingId,
          label: state.label,
          confirmCode: state.confirmCode,
          browserUrl: state.browserUrl,
          expiresAt: state.expiresAt,
          ...(state.held?.featurePolicy !== undefined && {
            featurePolicy: state.held.featurePolicy,
          }),
          ...(state.held?.safeguards !== undefined && { safeguards: state.held.safeguards }),
          ...failedPolicy(state.held?.machinePolicy),
          ...policyLimits(state.held?.machinePolicy),
        };
      case "approved":
        return {
          state: "approved",
          workspaceId: enterpriseWorkspaceId(state.relayOrigin),
          relayOrigin: state.relayOrigin,
          displayName: state.displayName,
          pairingId: state.pairingId,
          machineId: state.machineId,
          label: state.label,
          ...(state.held?.featurePolicy !== undefined && {
            featurePolicy: state.held.featurePolicy,
          }),
          ...(state.held?.safeguards !== undefined && { safeguards: state.held.safeguards }),
          ...(failedClosed(state) && { featurePolicy: null }),
          ...failedPolicy(state.held?.machinePolicy),
          ...policyLimits(state.held?.machinePolicy),
          ...(health === undefined ? {} : { health }),
          ...(unreachableSince === undefined ? {} : { unreachableSince }),
        };
      case "configured": {
        const machinePolicy = MachinePolicy.policyStatus(state.machinePolicy, advertisedPolicy);
        return {
          state: "configured",
          workspaceId: enterpriseWorkspaceId(state.relayOrigin),
          relayOrigin: state.relayOrigin,
          displayName: state.displayName,
          machineId: state.machineId,
          label: state.label,
          ...(state.sharing && { sharing: state.sharing }),
          ...("role" in state.me ? { me: state.me } : { staleLogin: state.me.login }),
          ...(state.featurePolicy !== undefined && {
            featurePolicy: "id" in state.me ? state.featurePolicy : null,
          }),
          ...(state.safeguards !== undefined && { safeguards: state.safeguards }),
          ...(failedClosed(state) && { featurePolicy: null }),
          ...failedPolicy(state.machinePolicy),
          ...policyLimits(state.machinePolicy),
          ...(machinePolicy && { machinePolicy }),
          ...(state.replacedLabel === undefined ? {} : { replacedLabel: state.replacedLabel }),
          ...(health === undefined ? {} : { health }),
          ...(state.lastOkAt === undefined ? {} : { lastOkAt: state.lastOkAt }),
          ...(unreachableSince === undefined ? {} : { unreachableSince }),
        };
      }
      case "revoked":
        return {
          state: "revoked",
          workspaceId: enterpriseWorkspaceId(state.relayOrigin),
          relayOrigin: state.relayOrigin,
          displayName: state.displayName,
          label: state.label,
          refusedLogin: state.refusedLogin,
          reason: state.reason,
        };
    }
  };

  const start = Effect.fn("BanneretEnrolment.start")(function* (input: {
    readonly origin: string;
    readonly label: string;
    readonly kind: MachineKind;
  }) {
    const label = input.label.trim();
    if (!BANNERET_MACHINE_LABEL_PATTERN.test(label)) {
      return yield* fail(
        "The machine name may use letters, digits, spaces, dots, dashes and underscores (64 at most).",
      );
    }
    return yield* locked(
      Effect.gen(function* () {
        const before = current;
        // Joining again is also the replacement approval for a relay whose answers stopped verifying.
        const joinAgain =
          before.state === "none" ||
          before.state === "revoked" ||
          (before.state === "configured" &&
            (health === "refused" ||
              health === "unknown_machine" ||
              health === "invalid_capabilities")) ||
          (before.state === "approved" &&
            (health === "invalid_capabilities" || health === "refused"));
        if (!joinAgain) {
          return yield* fail("This machine is already joining or has joined this company.");
        }
        // A new attempt drops the previous one's last result, so it never shows during this one.
        if (
          onDisk &&
          before.state === "none" &&
          (before.reason !== undefined || before.message !== undefined)
        ) {
          yield* persist({
            state: "none",
            relayOrigin: origin,
            ...(before.held && { held: before.held }),
          });
        }
        const relay = yield* probeRelay(input.origin);
        if (relay.origin !== origin) return yield* fail("That is another relay's address.");
        // Beyond that cleared result, nothing is written until the relay has answered: a failed
        // join again keeps the old key, token and state.
        const seed = NodeCrypto.randomBytes(32);
        const key: MachineKey = keyFromSeed(seed);
        const started = yield* Effect.flatMap(nowMs(), (now) =>
          relayFetch({
            origin: relay.origin,
            method: "POST",
            target: "/relay/v1/enroll/start",
            body: {
              publicKey: key.publicKey,
              machine: machineFacts(environmentId, label, input.kind),
            },
            signer: { kind: "enrolment", key },
            nowMs: now,
          }).pipe(Effect.flatMap((reply) => decodeReply(StartReply, reply))),
        ).pipe(Effect.mapError((error) => plainFailure(error, relay.origin)));
        if (originOf(started.browserUrl) !== relay.origin) {
          return yield* fail("The relay's sign-in page is on another address, so joining stopped.");
        }
        if (urlCarries(started.browserUrl, started.confirmCode)) {
          return yield* fail("The relay put the code in its sign-in link, so joining stopped.");
        }
        const replacing = isEnrolled(before);
        // The last verified locks and pool rule stay in force until the replacement is set up.
        const held = heldOf(before, failedClosed(before));
        // A relay that answered for the first time gets its state file before any secret exists,
        // so start-up always finds a state to match the secrets against.
        if (!onDisk) {
          yield* persist({ state: "none", relayOrigin: origin });
          if (recovering()) {
            yield* removeSecret(NEXT_KEY_SECRET);
            yield* removeSecrets;
          }
        }
        yield* setSecret(replacing ? NEXT_KEY_SECRET : KEY_SECRET, seed);
        yield* persist(
          {
            state: "requested",
            relayOrigin: relay.origin,
            displayName: relay.displayName,
            pairingId: started.pairingId,
            confirmCode: started.confirmCode,
            browserUrl: started.browserUrl,
            expiresAt: started.expiresAt,
            label,
            kind: input.kind,
            startedAt: yield* nowIso,
            ...(held && { held }),
          },
          before.state === "configured" || recovering(),
        );
        health = undefined;
        unreachableSince = undefined;
        backoffMs = 0;
        if (replacing) {
          yield* setSecret(KEY_SECRET, seed);
          yield* removeSecret(NEXT_KEY_SECRET);
          yield* removeSecret(TOKEN_SECRET);
        }
        return view();
      }),
    ).pipe(Effect.tap(() => wake));
  });

  const cancel = locked(
    Effect.gen(function* () {
      if (current.state === "approved") {
        // The relay already approved this machine, so it stays listed until a company admin removes it.
        yield* toNone("forgotten");
        return view();
      }
      if (!isPending(current)) return yield* fail("There is no request to cancel.");
      yield* toNone("cancelled");
      return view();
    }),
  ).pipe(
    Effect.tap(() => wake),
    Effect.withSpan("BanneretEnrolment.cancel"),
  );

  const leave = Effect.fn("BanneretEnrolment.leave")(function* (
    mode: "revoke" | "forget",
    keepWorkspace = false,
  ) {
    const from = current;
    if (mode === "forget" && recovering() && from.state !== "configured") {
      yield* locked(
        Effect.gen(function* () {
          if (current !== from) return yield* fail("This enrolment has changed. Try again.");
          yield* removeSecret(NEXT_KEY_SECRET);
          yield* toNone("forgotten", undefined, undefined, false);
          if (!keepWorkspace) yield* tombstoneWorkspace(origin);
        }),
      );
      yield* wake;
      return view();
    }
    if (from.state === "revoked" && mode === "revoke") {
      yield* locked(
        Effect.gen(function* () {
          if (current !== from) return yield* fail("This enrolment has changed. Try again.");
          yield* toNone("left", undefined, undefined, false);
          if (!keepWorkspace) yield* tombstoneWorkspace(from.relayOrigin);
        }),
      );
      return view();
    }
    // While approved only forget is offered: setup never finished, so there may be no relay to tell.
    if (!isEnrolled(from) || (from.state === "approved" && mode !== "forget")) {
      return yield* fail("This machine has not joined a company.");
    }
    if (mode === "forget") {
      if (health === "healthy" || health === undefined) {
        return yield* fail("Forgetting is offered only while the relay cannot be reached.");
      }
    }
    // A relay that no longer knows this machine (404, or 401 `unauthenticated`) did not see it
    // leave: say so, so the person knows to join again rather than that they left.
    let unknown = false;
    if (mode === "revoke") {
      const outcome = yield* signedCall(
        from,
        "DELETE",
        `/relay/v1/machines/${encodeURIComponent(from.machineId)}`,
      ).pipe(Effect.result);
      if (Result.isFailure(outcome)) {
        const { status, code } = outcome.failure;
        unknown = status === 404 || (status === 401 && code === "unauthenticated");
        if (!unknown && code !== "token_revoked") {
          return yield* plainFailure(outcome.failure, from.displayName);
        }
      }
    }
    yield* locked(
      Effect.gen(function* () {
        if (isEnrolled(current) && current.machineId !== from.machineId) return;
        if (!isEnrolled(current) && current.state !== "revoked") return;
        if (mode === "forget") yield* toNone("forgotten", undefined, undefined, false);
        else if (unknown)
          yield* toNone(
            "unknown_machine",
            unknownMachineMessage(from.displayName),
            undefined,
            false,
          );
        else yield* toNone("left", undefined, undefined, false);
        if (!keepWorkspace) yield* tombstoneWorkspace(from.relayOrigin);
      }),
    );
    yield* wake;
    return view();
  });

  const requireConfigured = Effect.suspend(() => {
    const state = current;
    return state.state === "configured"
      ? Effect.succeed(state)
      : fail("This machine has not joined a company.");
  });

  const machines = Effect.fn("BanneretEnrolment.machines")(function* (cursor: string | undefined) {
    const from = yield* requireConfigured;
    const query = cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const reply = yield* signedCall(from, "GET", `/relay/v1/machines?limit=50${query}`).pipe(
      Effect.flatMap((reply) => decodeReply(MachinesReply, reply)),
      Effect.mapError((error) => plainFailure(error, from.displayName)),
    );
    return {
      items: reply.items.map((machine) => ({
        id: machine.id,
        label: machine.label,
        kind: machine.kind,
        poolHostId: machine.poolHostId,
        hostname: machine.hostname,
        os: machine.os,
        ownerLogin: machine.ownerLogin,
        connected: machine.connected,
        lastHeardAt: machine.lastHeardAt,
        revocable: machine.revocable ?? false,
        ...(machine.revokedAt === undefined ? {} : { revokedAt: machine.revokedAt }),
        thisMachine: machine.id === from.machineId,
        ...(machine.setup && machineSetup(machine.setup)),
        ...(advertisedPolicy !== undefined &&
          machine.revokedAt === undefined &&
          machine.policyFingerprint !== advertisedPolicy && { policyOutdated: true as const }),
      })),
      nextCursor: reply.nextCursor,
    };
  });

  const revokeMachine = Effect.fn("BanneretEnrolment.revokeMachine")(function* (machineId: string) {
    const from = yield* requireConfigured;
    if (machineId === from.machineId) return yield* fail("Use Leave to remove this machine.");
    const outcome = yield* signedCall(
      from,
      "DELETE",
      `/relay/v1/machines/${encodeURIComponent(machineId)}`,
    ).pipe(Effect.result);
    if (Result.isSuccess(outcome) || outcome.failure.status === 404) return;
    if (outcome.failure.status === 403) {
      return yield* fail("Only the machine's owner or a company admin can remove it.");
    }
    return yield* plainFailure(outcome.failure, from.displayName);
  });

  /**
   * The matching seam: which of these git remotes are in the company's repository list. Remotes
   * are hashed here; only the relay's list comes over the wire.
   */
  const matchRepositories = Effect.fn("BanneretEnrolment.matchRepositories")(function* (
    remoteUrls: ReadonlyArray<string>,
  ) {
    const from = yield* requireConfigured;
    const companyKeys = new Set<string>();
    const repositories: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const query: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const reply = yield* signedCall(from, "GET", `/relay/v1/repositories?limit=100${query}`).pipe(
        Effect.flatMap((reply) => decodeReply(RepositoriesReply, reply)),
        Effect.mapError((error) => plainFailure(error, from.displayName)),
      );
      for (const item of reply.items) {
        companyKeys.add(item.projectKey);
        repositories.push(item.name);
      }
      cursor = reply.nextCursor;
      if (cursor === null) break;
    }
    const matched = remoteUrls.slice(0, 1000).filter((remoteUrl) => {
      const key = projectKeyFromRemote(remoteUrl);
      return key !== null && companyKeys.has(key);
    });
    return { matched, repositories };
  });

  const configuredNow = Effect.suspend(() =>
    current.state === "configured" ? Effect.succeed(current) : notConfigured,
  );

  const signStream = Effect.fn("BanneretEnrolment.signStream")(function* (target: string) {
    const from = yield* configuredNow;
    if (!isRelayApiCall(from.relayOrigin, target)) return yield* notRelayApiError();
    const credentials = yield* loadCredentials;
    yield* awaitClock;
    const counterText = counter.next().toString();
    const sentAt = rfc3339(yield* nowMs());
    const signature = sign(credentials.key, {
      method: "GET",
      target,
      device: from.machineId,
      counter: counterText,
      sentAt,
      body: new Uint8Array(),
    });
    yield* saveCounterMark;
    return {
      origin: from.relayOrigin,
      headers: {
        Accept: "text/event-stream",
        Authorization: `Bearer ${credentials.token}`,
        "X-Banneret-Device": from.machineId,
        "X-Banneret-Counter": counterText,
        "X-Banneret-Sent-At": sentAt,
        "X-Banneret-Signature": signature,
      },
    };
  });

  const registerHostLock = yield* Semaphore.make(1);
  const service: RelayEnrolment = {
    origin,
    status: Effect.sync(view),
    start,
    cancel,
    leave,
    machines,
    revokeMachine,
    matchProjects: matchRepositories,
    nextChange: Effect.sync(() => Deferred.await(changeSignal)),
    secretScanner: configuredNow.pipe(
      Effect.flatMap(scannerFor),
      Effect.map(({ scanner }) => scanner),
    ),
    pauseSupport: configuredNow.pipe(
      Effect.flatMap((from) => {
        if (pauseAdvertisement?.machineId === from.machineId)
          return Effect.succeed(pauseAdvertisement.supported);
        return readCapabilities(from).pipe(
          Effect.flatMap((reply) => decodeReply(EnrolledCapabilities, reply)),
          Effect.map((capabilities) => capabilities.pauseResource === true),
        );
      }),
    ),
    signedChat: (method, path, body, namespace) =>
      Effect.flatMap(
        configuredNow,
        Effect.fnUntraced(function* (from) {
          let target = path;
          if (path.endsWith("/members/@me")) {
            if (!("id" in from.me))
              return yield* new RelayCallError({
                status: 0,
                code: "identity_pending",
                message: "Waiting for the relay to refresh your account.",
                retryable: true,
              });
            target = path.replace(/\/members\/@me$/, "/members/" + encodeURIComponent(from.me.id));
          }
          return yield* signedCall(
            from,
            method,
            (namespace === "roles" ? "/relay/v1/" : "/relay/v1/chat/") + target,
            undefined,
            body,
          );
        }),
      ),
    officeHeard: Effect.fn("BanneretEnrolment.officeHeard")(function* (ids) {
      const from = yield* requireConfigured;
      if (!ids.length || ids.length > 50 || ids.some((id) => !/^[a-zA-Z0-9_-]{1,64}$/.test(id)))
        return yield* fail("Invalid session selection.");
      return yield* signedCall(
        from,
        "GET",
        "/relay/v1/team/heartbeats?sessions=" + encodeURIComponent(ids.join(",")),
      ).pipe(
        Effect.flatMap((reply) => decodeReply(OfficeHeartbeats, reply)),
        Effect.mapError((error) => plainFailure(error, from.displayName)),
      );
    }),
    officeEdit: Effect.fn("BanneretEnrolment.officeEdit")(function* (action) {
      if (action.kind === "sharing") {
        yield* locked(
          Effect.gen(function* () {
            const from = yield* requireConfigured;
            yield* persist({
              ...from,
              sharing: { share: action.share, shareUsage: action.shareUsage },
            });
          }),
        );
        yield* wake;
        return;
      }
      const from = yield* requireConfigured;
      let path = "/relay/v1/team/me";
      let body;
      if (action.kind === "meeting") {
        if (!("role" in from.me) || !from.me.permissions.includes("relay.admin"))
          return yield* fail("Only company admins can edit meeting links.");
        if (action.meetingUrl !== null && !officeMeetingUrlValid(action.meetingUrl))
          return yield* fail("Enter a valid HTTPS meeting link.");
        if (action.board !== null && !/^[a-zA-Z0-9_-]{1,64}$/.test(action.board))
          return yield* fail("Invalid room.");
        path =
          "/relay/v1/team/" +
          (action.board === null ? "office" : "rooms/" + encodeURIComponent(action.board));
        body = { meetingUrl: action.meetingUrl };
      } else {
        if (action.status && Buffer.byteLength(action.status.text) > 80)
          return yield* fail("Status exceeds 80 bytes.");
        body = { presence: action.presence, status: action.status };
      }
      yield* signedCall(from, "PUT", path, undefined, body).pipe(
        Effect.mapError((error) => plainFailure(error, from.displayName)),
      );
    }),
    registerPersonalHost: registerHostLock.withPermits(1)(
      configuredNow.pipe(
        Effect.mapError((error) => new BanneretRelayError({ message: error.message })),
        Effect.flatMap((from) =>
          "id" in from.me
            ? registerPersonalPoolHost(from.relayOrigin, from.me.id, (publicKey) =>
                signedCall(from, "POST", personalPoolRegistrationPath, undefined, {
                  publicKey,
                }).pipe(Effect.map((reply) => reply.body)),
              )
            : fail("The company did not confirm the owner's identity."),
        ),
      ),
    ),
    poolFounder: (action) =>
      configuredNow.pipe(
        Effect.flatMap((from) =>
          signedCall(from, action ? "POST" : "GET", "/relay/v1/pool/founder", undefined, action),
        ),
        Effect.flatMap((reply) => decodeReply(PoolFounderView, reply)),
        Effect.mapError((error) => new BanneretRelayError({ message: error.message })),
      ),
    connectSandbox: Effect.fn("BanneretEnrolment.connectSandbox")(function* (
      id: string,
      operation?: string,
      expectedMachine?: string,
      expectedHost?: string,
    ) {
      const unavailable = () =>
        new BanneretRelayError({
          code: "outside_connection_unavailable",
          message: "The running outside sandbox could not be reached.",
        });
      const from = yield* configuredNow.pipe(Effect.mapError(unavailable));
      const [pool, receipt, key] = yield* Effect.all([
        signedCall(from, "GET", "/relay/v1/pool").pipe(
          Effect.flatMap((reply) => decodeReply(PoolResources, reply)),
          Effect.mapError(unavailable),
        ),
        signedCall(from, "GET", "/relay/v1/pool/sandboxes/" + encodeURIComponent(id)).pipe(
          Effect.flatMap((reply) => decodeReply(SandboxReceipt, reply)),
          Effect.mapError(unavailable),
        ),
        loadKey.pipe(Effect.mapError(unavailable)),
      ]);
      const row = pool.bookings.find((booking) => booking.id === id);
      const host = pool.hosts.find((host) => host.reporting && host.hostId === row?.hostId);
      const endpoint = host?.policy?.outsideEndpoint;
      if (
        receipt.id !== id ||
        receipt.state !== "running" ||
        receipt.control !== "outside" ||
        receipt.machineId === null ||
        (expectedMachine !== undefined && receipt.machineId !== expectedMachine) ||
        (expectedHost !== undefined && host?.hostId !== expectedHost) ||
        endpoint === undefined ||
        Option.isNone(key)
      )
        return yield* unavailable();
      return yield* connectOutsideSandbox(
        endpoint,
        {
          bookingId: receipt.id,
          requestingMachineId: from.machineId,
          sandboxMachineId: receipt.machineId,
        },
        key.value,
        operation,
      );
    }),
    sandbox: (action) =>
      configuredNow.pipe(
        Effect.flatMap(
          Effect.fnUntraced(function* (from) {
            const path = "/relay/v1/pool/sandboxes";
            if (action.kind === "launch") {
              const { hostId, size, image, taskId, control } = action;
              const capabilities = yield* readCapabilities(from);
              const flag = offersSandboxControl(capabilities.body);
              if (!flag && control === "outside")
                return yield* new RelayCallError({
                  status: 403,
                  code: "not_offered",
                  message: "This company does not offer outside sandbox control.",
                  retryable: false,
                });
              // The capabilities read above names the current policy; apply it before checking pins.
              yield* syncMachinePolicy;
              const unpinned =
                current.state === "configured" && !hostId.startsWith("personal-")
                  ? MachinePolicy.sandboxImageRefusal(
                      current.machinePolicy,
                      advertisedPolicy,
                      image,
                    )
                  : undefined;
              if (unpinned)
                return yield* new RelayCallError({ status: 403, ...unpinned, retryable: false });
              let mode = control;
              if (flag && mode === undefined) {
                // Nobody chose: take the company's default, within what the host offers.
                const { hosts } = yield* signedCall(from, "GET", "/relay/v1/pool").pipe(
                  Effect.flatMap((reply) => decodeReply(PoolResources, reply)),
                );
                const host = hosts.find((entry) => entry.hostId === hostId);
                const offered = host?.needsTemporaryAccount
                  ? (["outside"] as const)
                  : (host?.policy?.control ?? (["inside"] as const));
                const preferred = companyControl(capabilities.body);
                mode = offered.includes(preferred) ? preferred : (offered[0] ?? preferred);
              }
              return yield* signedCall(from, "POST", path, undefined, {
                hostId,
                size,
                image,
                taskId,
                ...(flag && { control: mode }),
              });
            }
            const target = path + "/" + encodeURIComponent(action.id);
            return yield* signedCall(
              from,
              action.kind === "read" ? "GET" : action.kind === "extend" ? "POST" : "DELETE",
              action.kind === "extend" ? target + "/extend" : target,
            );
          }),
        ),
        Effect.flatMap((reply) => decodeReply(SandboxReceipt, reply)),
        Effect.mapError(
          (error) => new BanneretRelayError({ message: error.message, code: error.code }),
        ),
      ),
    requestWorkspace: (hostId) =>
      configuredNow.pipe(
        Effect.flatMap((from) =>
          signedCall(from, "POST", "/relay/v1/pool/workspaces", undefined, { hostId }),
        ),
        Effect.flatMap((reply) => decodeReply(WorkspaceReceipt, reply)),
        Effect.mapError((error) => new BanneretRelayError({ message: error.message })),
      ),
    signedTakeover: (ref, requestId) =>
      Effect.flatMap(configuredNow, (from) =>
        signedCall(from, "POST", LEASE_TAKEOVER_PATH, undefined, { ref, requestId }),
      ),
    signedApprovalDecision: (id, decision) =>
      Effect.flatMap(configuredNow, (from) =>
        signedCall(
          from,
          "POST",
          `/relay/v1/approval-requests/${encodeURIComponent(id)}/decide`,
          undefined,
          decision,
        ),
      ),
    sharesUsage: configuredNow.pipe(
      Effect.flatMap(sharesUsageFrom),
      Effect.orElseSucceed(() => false),
    ),
    signedPersona: (personaId, command) =>
      Effect.flatMap(configuredNow, (from) =>
        signedCall(
          from,
          "POST",
          `/relay/v1/personas/${encodeURIComponent(personaId)}`,
          undefined,
          command,
        ),
      ),
    signedSourceToken: (sourceId, method) =>
      Effect.flatMap(configuredNow, (from) =>
        signedCall(
          from,
          method,
          `/relay/v1/sources/${encodeURIComponent(sourceId)}/token`,
          undefined,
          method === "POST" ? {} : undefined,
        ),
      ).pipe(
        // The relay does not issue for this source, so the sources read here have changed.
        Effect.tapError((error) =>
          error.status === 404
            ? Effect.andThen(
                Effect.sync(() => staleCapabilities++),
                notify,
              )
            : Effect.void,
        ),
      ),
    staleCapabilities: Effect.sync(() => staleCapabilities),
    signedMemoryCopy: Effect.fn("BanneretEnrolment.signedMemoryCopy")(function* (
      call: MemoryCopyCall,
    ) {
      const from = yield* configuredNow;
      const id = "id" in call ? call.id : undefined;
      const cursor = "cursor" in call ? call.cursor : undefined;
      const revision = "revision" in call ? call.revision : undefined;
      const envelope =
        call.method === "PUT"
          ? Option.getOrUndefined(decodeMemoryCopyEnvelope(call.envelope))
          : undefined;
      if (
        (id !== undefined && !isMemoryCopyToken(id)) ||
        (cursor !== undefined && !isMemoryCopyToken(cursor)) ||
        (revision !== undefined &&
          !isMemoryCopyToken(revision) &&
          !(call.method === "PUT" && revision === "absent")) ||
        (call.method === "PUT" && envelope === undefined)
      ) {
        return yield* new RelayCallError({
          status: 0,
          code: "malformed",
          message: "Invalid memory copy request.",
          retryable: false,
        });
      }
      const { body } = yield* readCapabilities(from);
      const capability = decodeMemoryCopyCapability(body);
      const versions = Option.isSome(capability)
        ? (capability.value.memory.envelopeVersions ?? [])
        : [];
      if (
        Option.isNone(capability) ||
        capability.value.memory.relayCopy !== true ||
        !versions.includes(MEMORY_COPY_VERSION)
      ) {
        return yield* new RelayCallError({
          status: 0,
          code: "feature_unavailable",
          message: "This company does not offer a supported encrypted memory copy.",
          retryable: false,
        });
      }
      if (current.state !== "configured" || current.machineId !== from.machineId)
        return yield* notConfigured;
      const target =
        MEMORY_COPY_PATH +
        (id === undefined ? "" : "/" + id) +
        (revision !== undefined ? "?revision=" + revision : cursor ? "?cursor=" + cursor : "");
      const reply = yield* signedCall(from, call.method, target, undefined, envelope);
      if (call.method === "DELETE") return reply;
      const decoded =
        id === undefined
          ? Option.getOrUndefined(decodeMemoryCopyPage(reply.body))
          : Option.getOrUndefined(
              Option.filter(
                decodeMemoryCopyNote(reply.body),
                (note) => note.id === id && versions.includes(note.envelope.version),
              ),
            );
      if (decoded === undefined) {
        return yield* new RelayCallError({
          status: reply.status,
          code: "bad_response",
          message: "The relay's memory copy answer did not match the request.",
          retryable: true,
        });
      }
      return { ...reply, body: decoded };
    }),
    signedGet: (target, options = {}) =>
      Effect.flatMap(configuredNow, (from) =>
        target === CAPABILITIES_PATH
          ? readCapabilities(from, options.ifNoneMatch, options.maxResponseBytes)
          : signedCall(
              from,
              "GET",
              target,
              options.ifNoneMatch,
              undefined,
              options.maxResponseBytes,
            ),
      ),
    snapshotEtag: Effect.sync(() => snapshotEtag),
    capabilitiesVersion: Effect.sync(() => capabilitiesVersion),
    hasAnswerGuidance: Effect.sync(() => hasAnswerGuidance),
    // The driver sends the heartbeat, so two facts calls never race. Callers join one refresh, and
    // each waits at most `confirmMs` from its own start.
    confirmCapabilitiesVersion: Effect.gen(function* () {
      const now = yield* nowMs();
      const joined = yield* Effect.sync(() => {
        if (refresh) return { done: refresh.done, started: false };
        if (
          current.state !== "configured" ||
          backoffMs > 0 ||
          now - lastConfirmMs < options.confirmMs
        )
          return undefined;
        lastConfirmMs = now;
        const done = Deferred.makeUnsafe<void>();
        refresh = { done, after: stepsDone + (stepping ? 2 : 1) };
        return { done, started: true };
      });
      if (joined === undefined) return capabilitiesVersion;
      if (joined.started) yield* wake;
      yield* Deferred.await(joined.done).pipe(
        Effect.timeoutOrElse({ duration: options.confirmMs, orElse: () => Effect.void }),
      );
      return capabilitiesVersion;
    }),
    sandboxesRequired: Effect.sync(() => heldOf(current)?.sandboxesRequired === true),
    installFeatureChoices: (enabled) =>
      Effect.sync(() => {
        allows = enabled;
      }),
    setBoardTasks: (tasks) =>
      Effect.sync(() => {
        boardTasks = tasks;
      }),
    signStream,
  };
  return service;
});

const make = Effect.fn("BanneretEnrolment.make")(function* (
  overrides: Partial<EnrolmentOptions> = {},
) {
  const options = { ...DEFAULT_OPTIONS, ...overrides };
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const relaysDir = path.join(config.stateDir, "banneret", "relays");

  let changeSignal = Deferred.makeUnsafe<void>();
  const changed = Effect.sync(() => {
    const signal = changeSignal;
    changeSignal = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(signal, Effect.void);
  });

  const shared: RelayShared = {
    accounts: yield* WorkspaceAccounts,
    options,
    fs,
    path,
    secrets: yield* ServerSecretStore.ServerSecretStore,
    environmentId: yield* (yield* ServerEnvironmentIdentity).getEnvironmentId,
    facts: yield* BanneretFacts,
    context: yield* Effect.context<ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path>(),
    clock: yield* Clock.Clock,
    relaysDir,
    scope: yield* Effect.scope,
    changed,
  };

  // Instances are added, never removed: a relay left or refused idles in `none` and calls nobody.
  const relays = new Map<string, RelayEnrolment>();
  const addLock = yield* Semaphore.make(1);

  // Start-up: one instance per state file whose name matches the origin inside it. Anything else
  // in the directory is ignored.
  const unreadable = new Set<string>();
  const mismatched: Array<{ name: string; hash: string; origin: string }> = [];
  const names = yield* fs
    .readDirectory(relaysDir)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.die(error),
      ),
    );
  for (const name of [...names].toSorted()) {
    const match = /^([0-9a-f]{16})\.json$/.exec(name);
    if (match === null) continue;
    const loaded = yield* fs
      .readFileString(path.join(relaysDir, name))
      .pipe(Effect.flatMap(decodePersisted), Effect.result);
    const relayOrigin = Result.isSuccess(loaded)
      ? normalizeOrigin(loaded.success.relayOrigin)
      : null;
    if (relayOrigin !== null && relayHash(relayOrigin) !== match[1]) {
      mismatched.push({ name, hash: match[1]!, origin: relayOrigin });
      continue;
    }
    if (Result.isFailure(loaded) || relayOrigin === null) {
      const detail = Result.isSuccess(loaded)
        ? "Invalid relay origin"
        : Schema.isSchemaError(loaded.failure)
          ? PersistenceDecodeError.fromSchemaError(name, loaded.failure).message
          : loaded.failure.message;
      yield* Effect.logWarning("Could not read saved company join", { file: name, detail });
      unreadable.add("ent-" + match[1]);
      continue;
    }
    relays.set(relayOrigin, yield* makeRelay(shared, relayOrigin, loaded.success, unreadable));
  }

  // Only the canonical hash addresses this relay's credentials. Inspect siblings after all
  // canonical joins have loaded so directory order cannot turn a duplicate into a re-join prompt.
  for (const { name, hash, origin } of mismatched) {
    const canonical = relays.get(origin);
    if (canonical && (yield* canonical.status).state === "configured") {
      yield* Effect.logWarning("Ignoring duplicate saved company join", {
        file: name,
        selected: relayHash(origin) + ".json",
      });
    } else {
      yield* Effect.logWarning("Could not read saved company join", {
        file: name,
        detail: "Relay origin does not match the file name",
      });
      unreadable.add("ent-" + hash);
    }
  }

  const lookup = (input: string) =>
    Effect.sync(() => {
      const relayOrigin = normalizeOrigin(input);
      return relayOrigin === null ? undefined : relays.get(relayOrigin);
    });
  const joined = (input: string) =>
    lookup(input).pipe(
      Effect.filterOrFail(
        (relay): relay is RelayEnrolment => relay !== undefined,
        () => new BanneretRelayError({ message: "This machine has not joined that company." }),
      ),
    );

  const relayFor = (origin: string) =>
    addLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = relays.get(origin);
        if (existing !== undefined) return existing;
        const added = yield* makeRelay(shared, origin, undefined, unreadable);
        relays.set(origin, added);
        yield* changed;
        return added;
      }),
    );

  const start = Effect.fn("BanneretEnrolment.start")(function* (input: {
    readonly origin: string;
    readonly label: string;
    readonly kind: MachineKind;
  }) {
    const address = parseBanneretRelayAddress(input.origin);
    if (!address.ok) return yield* fail(address.message);
    const relay = yield* relayFor(address.origin);
    return yield* relay.start({ ...input, origin: address.origin });
  });

  const service: EnrolmentService = {
    unreadableWorkspaces: Effect.sync(() => [...unreadable]),
    probe: probeRelay,
    list: Effect.suspend(() =>
      Effect.forEach(
        [...relays.values()].toSorted((a, b) => a.origin.localeCompare(b.origin)),
        (relay) => relay.status,
      ),
    ),
    machine: Effect.sync(() => ({
      environmentId: shared.environmentId,
      ...hostFacts(),
      ...(isSandboxRuntime && { sandbox: true as const }),
    })),
    status: (relayOrigin) =>
      Effect.flatMap(lookup(relayOrigin), (relay) =>
        relay === undefined
          ? Effect.succeed(noneView(normalizeOrigin(relayOrigin) ?? relayOrigin))
          : relay.status,
      ),
    relay: lookup,
    start,
    cancel: (relayOrigin) => Effect.flatMap(joined(relayOrigin), (relay) => relay.cancel),
    leave: Effect.fn("BanneretEnrolment.leaveRelay")(function* (relayOrigin, mode, keepWorkspace) {
      const origin = normalizeOrigin(relayOrigin);
      const relay = yield* mode === "forget" &&
      origin !== null &&
      unreadable.has(enterpriseWorkspaceId(origin))
        ? relayFor(origin)
        : joined(relayOrigin);
      return yield* relay.leave(mode, keepWorkspace);
    }),
    machines: (relayOrigin, cursor) =>
      Effect.flatMap(joined(relayOrigin), (relay) => relay.machines(cursor)),
    revokeMachine: (relayOrigin, machineId) =>
      Effect.flatMap(joined(relayOrigin), (relay) => relay.revokeMachine(machineId)),
    matchProjects: (relayOrigin, remoteUrls) =>
      Effect.flatMap(joined(relayOrigin), (relay) => relay.matchProjects(remoteUrls)),
    nextChange: Effect.sync(() => Deferred.await(changeSignal)),
  };
  return service;
});

/** What the Hub says when the relay no longer knows this machine. */
const unknownMachineMessage = (displayName: string) =>
  `${displayName} no longer knows this machine (the relay may have been reset). Join again.`;

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Whether `url` carries `code`, also once percent-decoded and ignoring case. */
function urlCarries(url: string, code: string): boolean {
  const needle = code.toUpperCase();
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // A malformed escape: the raw text is still checked.
  }
  return url.toUpperCase().includes(needle) || decoded.toUpperCase().includes(needle);
}

function isPending(state: Persisted): state is PendingState {
  return state.state === "requested" || state.state === "awaiting_approval";
}

function isEnrolled(state: Persisted): state is Enrolled {
  return state.state === "approved" || state.state === "configured";
}

export const layerWith = (options: Partial<EnrolmentOptions>) =>
  Layer.effect(BanneretEnrolment, make(options));

export const layer = layerWith({}).pipe(
  Layer.provide(Facts.layer),
  Layer.provideMerge(UsageGuardService.layer),
  Layer.provideMerge(PauseWorkspace.layer),
);

/** Handlers for the `banneretRelay.*` RPCs, spread into the WebSocket handler group. */
const requireSharedMachines = Effect.fn("BanneretEnrolment.sharedMachines")(function* (
  origin: string,
) {
  if (!(yield* featureEnabled("sharedMachines", origin)))
    return yield* new BanneretRelayError({
      code: "feature_unavailable",
      message: "Shared machines are off in this workspace.",
    });
});

const readPoolResources = (relay: RelayEnrolment) =>
  relay.signedGet("/relay/v1/pool").pipe(
    Effect.flatMap((reply) => decodeReply(PoolResources, reply)),
    // The relay's own refusal, such as its Shared machines feature being off, or a reply this Hub
    // cannot read, says why; anything else stays general.
    Effect.mapError(
      (error) =>
        new BanneretRelayError({
          message:
            error.relayExplained || error.code === "bad_response"
              ? error.message
              : "Pool resources are unavailable.",
        }),
    ),
  );

export const sandboxConnectHandler = (person: Effect.Effect<boolean>) =>
  Effect.fn("BanneretEnrolment.sandboxConnectRpc")(function* ({
    relayOrigin,
    id,
  }: {
    relayOrigin: string;
    id: string;
  }) {
    if (!(yield* person))
      return yield* new BanneretRelayError({
        code: "not_person",
        message: "Connect to the outside sandbox from a confirmed device.",
      });
    yield* requireSharedMachines(relayOrigin);
    const relay = yield* (yield* BanneretEnrolment).relay(relayOrigin);
    if (!relay?.connectSandbox) return yield* fail("This machine has not joined the company.");
    return yield* relay.connectSandbox(id);
  });

export const sandboxBooking = Effect.fn("BanneretEnrolment.sandbox")(function* (
  input: { relayOrigin: string; action: typeof SandboxAction.Type },
  person: Effect.Effect<boolean> = Effect.succeed(false),
) {
  const { relayOrigin, action } = input;
  if (action.kind === "launch" || action.kind === "extend")
    yield* requireSharedMachines(relayOrigin);
  const service = yield* BanneretEnrolment;
  const relay = yield* service.relay(relayOrigin);
  if (!relay) return yield* fail("This machine has not joined the company.");
  if ((action.kind === "launch" || action.kind === "cancel") && !(yield* person)) {
    // The relay reserves this host ID prefix. A cancellation supplies only a booking ID.
    const hostId =
      action.kind === "launch"
        ? action.hostId
        : (yield* readPoolResources(relay)).bookings.find(({ id }) => id === action.id)?.hostId;
    if (hostId === undefined) return yield* fail("This booking is unavailable in this Pool.");
    if (hostId.startsWith("personal-"))
      return yield* new BanneretRelayError({
        code: "not_person",
        message: "Use your confirmed Hub session to book or cancel a personal sandbox.",
      });
  }
  if (action.kind !== "launch") return yield* relay.sandbox(action);
  const control = yield* bookingControl(action.control, person);
  return yield* relay.sandbox({ ...action, ...(control && { control }) });
});

/** The mode a booking in this company takes when its person has saved none. */
export const companySandboxControl = Effect.fn("BanneretEnrolment.sandboxControlDefault")(
  function* (relayOrigin: string) {
    const relay = yield* (yield* BanneretEnrolment).relay(relayOrigin);
    if (!relay) return "inside" as const;
    return yield* relay.signedGet("/relay/v1/capabilities").pipe(
      // A company without selectable modes only runs inside sandboxes.
      Effect.map(({ body }) =>
        offersSandboxControl(body) ? companyControl(body) : ("inside" as const),
      ),
      Effect.orElseSucceed(() => "inside" as const),
    );
  },
);

export const poolResources = Effect.fn("BanneretEnrolment.pool")(function* (input: {
  readonly relayOrigin: string;
}) {
  const service = yield* BanneretEnrolment;
  const relay = yield* service.relay(input.relayOrigin);
  if (!relay) return yield* fail("This machine has not joined the company.");
  return yield* readPoolResources(relay);
});

export const personalPoolHandlers = (person: Effect.Effect<boolean>) => ({
  [BANNERET_RELAY_WS_METHODS.poolRegisterPersonal]: Effect.fn("BanneretEnrolment.personalPoolRpc")(
    function* (input: { readonly relayOrigin: string }) {
      if (!(yield* person))
        return yield* fail("Only the owner can register a personal host from a confirmed session.");
      yield* requireSharedMachines(input.relayOrigin);
      const relay = yield* (yield* BanneretEnrolment).relay(input.relayOrigin);
      if (!relay) return yield* fail("This machine has not joined the company.");
      return yield* relay.registerPersonalHost;
    },
  ),
});

export const seatRequestHandlers = (person: Effect.Effect<boolean>) => ({
  [BANNERET_RELAY_WS_METHODS.poolFounder]: Effect.fn("BanneretEnrolment.poolFounder")(
    function* (input: { relayOrigin: string; action?: PoolFounderAction | undefined }) {
      if (input.action !== undefined && !(yield* person))
        return yield* new BanneretRelayError({
          message: "Only a confirmed device of the person can decide a seat request.",
        });
      const service = yield* BanneretEnrolment;
      const relay = yield* service.relay(input.relayOrigin);
      if (!relay) return yield* fail("This machine has not joined the company.");
      return yield* relay.poolFounder(input.action);
    },
  ),
});

export const rpcHandlers = {
  [BANNERET_RELAY_WS_METHODS.tailscaleLogin]: () => Effect.promise(() => readTailscaleLogin()),
  [BANNERET_RELAY_WS_METHODS.resources]: (input: { readonly policy?: WarningPolicy | undefined }) =>
    readMachine(input.policy),
  [BANNERET_RELAY_WS_METHODS.folders]: () =>
    Effect.tryPromise({
      try: biggestFolders,
      catch: () => new BanneretRelayError({ message: "Home folder sizes could not be read." }),
    }),
  [BANNERET_RELAY_WS_METHODS.officeEdit]: Effect.fn("BanneretEnrolment.officeEditRpc")(
    function* (input: { relayOrigin: string; action: OfficeEdit }) {
      if (!(yield* featureEnabled("teamOffice", input.relayOrigin)))
        return yield* new BanneretRelayError({
          code: "feature_unavailable",
          message: "Team office is off in this workspace.",
        });
      const relay = yield* (yield* BanneretEnrolment).relay(input.relayOrigin);
      if (!relay) return yield* fail("This machine has not joined the company.");
      return yield* relay.officeEdit(input.action);
    },
  ),
  [BANNERET_RELAY_WS_METHODS.officeHeard]: Effect.fn("BanneretEnrolment.officeHeardRpc")(
    function* (input: { relayOrigin: string; ids: readonly string[] }) {
      if (!(yield* featureEnabled("teamOffice", input.relayOrigin)))
        return yield* new BanneretRelayError({
          code: "feature_unavailable",
          message: "Team office is off in this workspace.",
        });
      const relay = yield* (yield* BanneretEnrolment).relay(input.relayOrigin);
      if (!relay) return yield* fail("This machine has not joined the company.");
      return yield* relay.officeHeard(input.ids);
    },
  ),
  // Fails closed: the person-gated overlay in personGates.ts replaces this on the live server.
  ...seatRequestHandlers(Effect.succeed(false)),
  ...personalPoolHandlers(Effect.succeed(false)),
  ...localPoolHandlers(Effect.succeed(false)),
  [BANNERET_RELAY_WS_METHODS.sandboxConnect]: sandboxConnectHandler(Effect.succeed(false)),
  [BANNERET_RELAY_WS_METHODS.sandbox]: (input: Parameters<typeof sandboxBooking>[0]) =>
    sandboxBooking(input),
  [BANNERET_RELAY_WS_METHODS.requestWorkspace]: Effect.fn("BanneretEnrolment.requestWorkspace")(
    function* (input: { relayOrigin: string; hostId: string }) {
      yield* requireSharedMachines(input.relayOrigin);
      const service = yield* BanneretEnrolment;
      const relay = yield* service.relay(input.relayOrigin);
      if (!relay) return yield* fail("This machine has not joined the company.");
      return yield* relay.requestWorkspace(input.hostId);
    },
  ),
  [BANNERET_RELAY_WS_METHODS.pool]: poolResources,
  [BANNERET_RELAY_WS_METHODS.probe]: (input: { readonly origin: string }) =>
    Effect.flatMap(BanneretEnrolment, (enrolment) => enrolment.probe(input.origin)),
  [BANNERET_RELAY_WS_METHODS.status]: () =>
    Effect.flatMap(BanneretEnrolment, (enrolment) =>
      Effect.all({
        enrolments: enrolment.list,
        machine: enrolment.machine,
        unreadableWorkspaces: enrolment.unreadableWorkspaces,
      }),
    ),
  [BANNERET_RELAY_WS_METHODS.start]: (input: {
    readonly origin: string;
    readonly label: string;
    readonly kind: MachineKind;
  }) => Effect.flatMap(BanneretEnrolment, (enrolment) => enrolment.start(input)),
  [BANNERET_RELAY_WS_METHODS.cancel]: (input: { readonly relayOrigin: string }) =>
    Effect.flatMap(BanneretEnrolment, (enrolment) => enrolment.cancel(input.relayOrigin)),
  [BANNERET_RELAY_WS_METHODS.leave]: (input: {
    readonly relayOrigin: string;
    readonly mode: "revoke" | "forget";
    readonly keepWorkspace: boolean;
  }) =>
    Effect.flatMap(BanneretEnrolment, (enrolment) =>
      enrolment.leave(input.relayOrigin, input.mode, input.keepWorkspace),
    ),
  [BANNERET_RELAY_WS_METHODS.machines]: (input: {
    readonly relayOrigin: string;
    readonly cursor?: string | undefined;
  }) =>
    Effect.flatMap(BanneretEnrolment, (enrolment) =>
      enrolment.machines(input.relayOrigin, input.cursor),
    ),
  [BANNERET_RELAY_WS_METHODS.revokeMachine]: (input: {
    readonly relayOrigin: string;
    readonly machineId: string;
  }) =>
    Effect.flatMap(BanneretEnrolment, (enrolment) =>
      Effect.as(enrolment.revokeMachine(input.relayOrigin, input.machineId), {}),
    ),
  [BANNERET_RELAY_WS_METHODS.matchProjects]: (input: {
    readonly relayOrigin: string;
    readonly remoteUrls: ReadonlyArray<string>;
  }) =>
    Effect.flatMap(BanneretEnrolment, (enrolment) =>
      enrolment.matchProjects(input.relayOrigin, input.remoteUrls),
    ),
};
