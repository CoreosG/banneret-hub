import {
  MEMORY_COPY_VERSION,
  type MemoryCopyCapability,
  type MemoryCopyEnvelope,
  type MemoryCopyNote,
  CHAT_LIMITS_FLAG,
  CHAT_POLICY_FLAG,
  decodeConfigurableChatLimits,
  type ChatReviewPolicy,
  type ConfigurableChatLimits,
  type PermissionKey,
  type PersonaCommand,
} from "@t3tools/contracts";
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/extends-native-error -- a plain node:http test double with no Effect runtime.
import {
  chatPolicyTemplates,
  memberSafeguards,
  everyPermissionRole,
  namedPermissions,
  templates,
  type RoleWrite,
} from "./roles.ts";
import { editPresence, emptyCounts, leadSessions } from "./team.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeZlib from "node:zlib";
import type * as NodeNet from "node:net";
import { parseDocument } from "yaml";

import {
  BANNERET_AGENT_TOOLS,
  BANNERET_CHAT_TOOLS,
  BANNERET_POOL_TOOLS,
  foldLease,
  parseLeaseLine,
  takeoverRequestId,
  readLeaseTakeoverAttestation,
  type LeaseComment,
  type LeaseFoldResult,
} from "@t3tools/contracts";

import {
  CAPABILITIES_EXPIRES,
  CAPABILITIES_KEY_ROTATION,
  CAPABILITIES_REVISION,
  CAPABILITIES_SIGNATURE,
  CAPABILITIES_TTL_SECONDS,
  capabilitiesKeyRotationMessage,
  capabilitiesSignaturePrefix,
  banneretFeatureEnabled,
  clockState,
  leaseClock,
  readLeaseClockPolicy,
  LEASE_TAKEOVER_AGENT_FLAG,
  LEASE_TAKEOVER_FLAG,
  LEASE_TAKEOVER_HISTORY_FLAG,
  LEASE_TAKEOVER_PERMISSION,
  type LeaseClockPolicy,
  AGENT_ASK_POLICY_PATCH_FLAG,
  AGENT_ASK_ROUTING_FLAG,
  askHandle,
  type ChatAskTarget,
  BANNERET_MULTI_MAP_FLAG,
  BANNERET_STATUS_COLUMNS_FLAG,
  CHAT_PAUSE_CHANGED_EVENT,
  CHAT_SECRET_SCAN_FLAG,
  servedSkillsCanonical,
  APPROVAL_REQUESTS_FLAG,
  APPROVAL_REQUEST_NEEDS_KIND,
  APPROVAL_REQUEST_NEEDS_TITLE,
  type TeamPresenceEdit,
  type TeamPresenceValues,
  toolCapability,
} from "@t3tools/contracts";
import type {
  ApprovalDecisionInput,
  BanneretMapIndexEntry,
  BanneretBoardProject,
  BanneretBoardTask,
  BanneretProjectItem,
  BanneretFeature,
  BanneretFeatureLocks,
  CompanyMemoryPolicy,
  CompanyToolPolicy,
  ApprovalRequest,
  ApprovalRequestInput,
  ChatSecretPattern,
  ChatSecretPatterns,
  RelayOwners,
  RelayOwnershipFields,
  RelaySource,
  RelayWorkflow,
  ChatAnswer,
  ChatAsk,
  AgentAskPolicy,
  AgentAskRule,
  ChatSettingsPatch,
  ChatDecision,
  ChatConfirm,
  Handoff,
  ChatNewHandoff,
  HandoffAccept,
  ChatTask,
  ChatDelivery,
  ChatHandle,
  ChatRegister,
  ChatAct,
  ChatRefuse,
  ChatNewAsk,
  ChatWriteProgress,
  ChatMember,
  ChatAgentLane,
  ChatLaneViewSet,
  ChatPerson,
  ChatChange,
  ChatConversation,
  ChatCreate,
  ChatEdit,
  ChatMessage,
  ChatSystemDetail,
  ChatPatch,
  ChatNotifications,
  ChatPost,
  ChatRead,
  ChatSettings,
  PoolConfig,
  PoolFounderAction,
  PoolHostFacts,
  PoolNextRequest,
  PoolSandboxRequest,
  PoolStateUpdate,
  PoolCurrent,
} from "@t3tools/contracts";
import { createPersonas, type FakePersonaOptions } from "./personas.ts";
import { createPool, queueSettings, withQueueDefaults } from "./pool.ts";
import { openAlarmStore, type Alarm } from "./alarms.ts";
import { generateMachineKey, rawPublicKey, publicKeyFromBase64, verify } from "./signing.ts";
import {
  loadSpec,
  offersOwnedTool,
  ownershipError,
  readExample,
  readTemplateWorkflow,
  type SchemaName,
} from "./spec.ts";
import { checkStagePlan, type StagePlan } from "./stage-plan.ts";
import { mapGraph, resolveMapStatuses, type PlanItem } from "./map-graph.ts";

/**
 * A fake /relay/v1 relay: a test double and conformance target. By default everything lives in
 * memory, so every start is an empty store. Enrolment has no browser page; tests confirm, approve and refuse
 * pairings through the methods below or the HTTP control surface under /conformance/v1 (see FAKE.md).
 */

export type Role = string;
type Admission = "member" | "outside";
type OutsideReason =
  | "outside_check_pending"
  | "outside_grant_lost"
  | "outside_entry_removed"
  | "outside_2fa_off"
  | "outside_identity_mismatch";
export type Refusal =
  | "declined"
  | "not_staff"
  | "network_identity_mismatch"
  | "environment_enrolled"
  | Exclude<OutsideReason, "outside_check_pending">;
type Expiry = "code_expired" | "too_many_attempts" | "approval_expired";
type PairingState = "pending" | "awaiting_approval" | "approved" | "refused" | "expired";
type ErrorCode =
  | "stale_offer"
  | "pool_limit_reached"
  | "not_offered"
  | "feature_unavailable"
  | "capacity"
  | "malformed"
  | "secret_detected"
  | "persona_bundle_outdated"
  | "persona_model_not_allowed"
  | "persona_duty_held"
  | "persona_decision_closed"
  | "persona_grant_condition_failed"
  | "approval_already_decided"
  | "revision_mismatch"
  | "revision_required"
  | "approval_binding_changed"
  | "approval_head_changed"
  | "search_query_too_long"
  | "rate_limited"
  | "too_large"
  | "unauthenticated"
  | "token_revoked"
  | "bad_signature"
  | "signature_invalid"
  | "clock_skew"
  | "counter_reused"
  | "forbidden"
  | "network_identity_mismatch"
  | "not_found"
  | "agent_ask_off"
  | "agent_ask_paused"
  | "agent_ask_capped"
  | "agent_ask_depth"
  | "agent_ask_cycle"
  | "agent_ask_circle"
  | "agent_ask_declined_recently"
  | "agent_ask_no_home"
  | "review_same_owner"
  | "review_rounds_capped"
  | "handoff_not_holder"
  | "handoff_cannot_take"
  | "auto_accept_scope"
  | "ask_closed"
  | "handoff_closed"
  | "handoff_open"
  | "handoff_key_reused"
  | "role_permission_missing"
  | "chat_post_restricted"
  | "chat_not_member"
  | "chat_invite_restricted"
  | "chat_outsiders_not_allowed"
  | "chat_manage_restricted"
  | "chat_dm_restricted"
  | "chat_agent_capped"
  | "role_in_use"
  | "role_not_for_outside"
  | "invalid_safeguards"
  | "chat_request_closed"
  | "unavailable"
  | "internal";

export interface PersonInput {
  readonly login: string;
  readonly displayName?: string;
  readonly role?: Role;
  readonly admission?: Admission;
  readonly repoKeys?: readonly string[];
  readonly outsideReason?: OutsideReason;
  /** The person's registered network identity, checked only when `networkIdentityHeader` is set. */
  readonly networkIdentity?: string;
  /** Hold the pairing in `awaiting_approval` until `approvePairing` (a person new to the relay). */
  readonly awaitFounder?: boolean;
}

/** Checks that a public origin is a bare http(s) origin and returns it normalised; throws otherwise. */
export const parsePublicOrigin = (value: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`publicOrigin must be an origin such as https://host:8443, got "${value}"`);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.hostname === "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new Error(
      `publicOrigin must be a scheme, a host and an optional port with no path, got "${value}"`,
    );
  }
  return parsed.origin;
};

interface HealthSource {
  readonly id: string;
  readonly kind: string;
  /** Plain words for the source (at most 80 characters); a client shows it in place of the id. */
  readonly label?: string;
  readonly secret?: string;
  readonly measurement?: {
    label: string;
    state: "good" | "warning" | "bad" | "not_measured";
    observedAt: string | null;
    summary?: string;
  };
}

/** The default release reasons and sandbox hand-off, served when a test sets no workflow document. */
const DEFAULT_WORKFLOW: RelayWorkflow = {
  release: {
    reasons: [
      { id: "done", label: "Done", freeToContinueDefault: false },
      { id: "blocked", label: "Blocked", freeToContinueDefault: true },
      { id: "handing_over", label: "Handing over", freeToContinueDefault: true },
      { id: "out_of_usage", label: "Out of usage", freeToContinueDefault: true },
      { id: "wrong_approach", label: "Wrong approach", freeToContinueDefault: false },
      { id: "duplicate", label: "Duplicate", freeToContinueDefault: false },
      { id: "deprioritised", label: "Deprioritised", freeToContinueDefault: false },
    ],
  },
  sandboxHandoff: readTemplateWorkflow().sandboxHandoff,
};

export interface FakeRelayOptions extends Omit<RelayOwnershipFields, "sources" | "pool"> {
  /** A source's `check` may be left out: the fake reports it as `unchecked`. */
  readonly sources?: ReadonlyArray<Omit<RelaySource, "check"> & { check?: RelaySource["check"] }>;
  readonly answerGuidance?: Partial<Record<"question" | "review", string | null>>;
  readonly disabledDefaults?: readonly string[];
  readonly skills?: ReadonlyArray<{
    name: string;
    description: string;
    text: string;
    locked: boolean;
  }>;
  readonly memory?: Pick<MemoryCopyCapability, "personalRepo" | "relayCopy">;
  /** Each person's private memory copy is capped at 5,000 notes and 64 MiB unless set here. */
  readonly memoryCopyCap?: { readonly notes?: number; readonly bytes?: number };
  /** `templatePack: false` creates no role templates, only one `admin` role for the first person. */
  readonly roles?: { default?: string; outsideDefault?: string; templatePack?: boolean };
  /** The workflow review's address, served to enrolled callers. Omit to publish none. */
  readonly feedback?: { url: string };
  readonly pauseResource?: boolean;
  /** Omit to keep the catalog and persona operations unavailable. */
  readonly personas?: FakePersonaOptions;
  readonly approvalRequests?: {
    enabled?: boolean;
    types?: ReadonlyArray<
      {
        id: string;
        title: string;
        permission: string;
      } & (
        | { handling: "human" }
        | { handling: "persona"; persona?: string; nextStep?: string }
        | { handling: "auto"; autoRoles?: readonly string[] }
      )
    >;
  };
  readonly chat?:
    | boolean
    | {
        readonly enabled?: boolean;
        readonly agentAskPolicyPatch?: boolean;
        /** Advertise and take asks that name a person: the person's Hub chooses the agent. Default on. */
        readonly agentAskRouting?: boolean;
        readonly configurableLimits?: ConfigurableChatLimits;
        readonly reviewPolicy?: ChatReviewPolicy;
        readonly secretScan?: { publishPatterns?: boolean; patterns: readonly ChatSecretPattern[] };
        readonly defaultChannels?: readonly string[];
        readonly agentAsks?: {
          enabled?: boolean;
          pairOpen?: number;
          pairPerDay?: number;
          maxDepth?: number;
          sameQuestion?: number;
          declineCooloffSeconds?: number;
          defaultTimeout?: string;
          maxTimeout?: string;
        };
        readonly handoffs?: { enabled?: boolean; expireAfter?: string; stallAfter?: string };
        readonly reviews?: { enabled?: boolean };
        readonly requests?: {
          expireAfter?: string;
          retryAfterDecline?: string;
          maxPendingPerPerson?: number;
        };
        readonly deliveries?: { expireAfter?: string; inboxExpireAfter?: string };
        readonly channels?: { maxMembers?: number };
        /** The channel, by name, where each board's task threads live. */
        readonly boards?: readonly { board: string; channel: string }[];
        readonly taskLinks?: { readonly enabled?: boolean };
        /** False plays a relay without pinned conversations: no `pins` flag and no pin calls. */
        readonly pins?: boolean;
        /** The channels a Hub suggests pinning; absent leaves the Hub's default, empty turns it off. */
        readonly pinSuggestions?: readonly string[];
        /** False plays a relay without the agent lane and recipes: no `agent_lane` or `recipes` flag. */
        readonly agentLane?: boolean;
      };
  readonly officeFixture?: "company" | "community";
  readonly teamPreset?: "company" | "community";
  /**
   * The Team features the relay advertises (`team.features`). Unset advertises the four office features;
   * `wake` and `usage` show only when listed.
   */
  readonly teamFeatures?: readonly (
    | "presence"
    | "status"
    | "sharing"
    | "meeting_links"
    | "wake"
    | "usage"
  )[];
  readonly promote?: boolean;
  readonly search?: boolean;
  /**
   * False plays the shipped relay's chat flags: it advertises `agent_inbox` and `dms` but never `agents` or
   * `agent_dms`, though people can direct message agents there.
   */
  readonly agentDMFlags?: boolean;
  readonly pool?: PoolConfig;
  readonly poolClock?: () => number;
  readonly healthSources?: readonly HealthSource[];
  readonly criticalRecipients?: readonly string[];
  readonly dashboards?: ReadonlyArray<{ id: string; title: string; url: string; group?: string }>;
  readonly board?: {
    staleSeconds: number;
    expirySeconds: number;
    leaseTakeover?: LeaseClockPolicy;
    /** Also accept takeovers of agent claims, judged with their heartbeats. */
    leaseTakeoverAgent?: boolean;
  };
  /** Today's Stuck cutoff in seconds; unset sends none, so a client folds nothing. */
  readonly stuckFoldSeconds?: number;
  readonly alarmDatabase?: string;
  /** 0 (the default) picks a free port. */
  readonly port?: number;
  readonly host?: string;
  /**
   * The origin clients reach the fake at when it sits behind a proxy, such as `https://host:port` from Tailscale
   * Serve. Used for the absolute `browserUrl`. A scheme, a host and an optional port, no path. Default: the
   * request's Host header over http.
   */
  readonly publicOrigin?: string;
  readonly displayName?: string;
  /** Approve every pairing as `defaultPerson` as soon as it starts. Default true; the conformance suite turns it off. */
  readonly autoApprove?: boolean;
  readonly defaultPerson?: PersonInput;
  /** The optional network identity check: the request header that carries the caller's identity. Off by default. */
  readonly networkIdentityHeader?: string;
  readonly retryAfterMs?: number;
  /** Interval of the SSE comment line; the spec says 25 seconds. */
  readonly sseCommentMs?: number;
  /** The clock that ages the event log for the 24-hour resume bound. Tests move it to prove the reset. */
  readonly eventClock?: () => number;
  /** The clock that ages finished hand-offs for the 30-day removal. Tests move it. */
  readonly handoffClock?: () => number;
  /** Replaces the clock that expires queued deliveries, so a test can age one without waiting. */
  readonly deliveryClock?: () => number;
  /** Prints refused requests and invalid responses. */
  readonly log?: (line: string) => void;
}

interface Person {
  readonly displayName?: string;
  readonly id: string;
  readonly login: string;
  role: Role;
  admission: Admission;
  repoKeys?: readonly string[];
  outsideReason?: OutsideReason;
  networkIdentity: string | null;
  removed: boolean;
}

interface MachineFacts {
  readonly share?: "hidden" | "agents_only" | "agents_and_name";
  readonly shareUsage?: boolean;
  readonly environmentId: string;
  readonly label: string;
  readonly kind: string;
  readonly hostname: string;
  readonly poolHostId?: string;
  readonly os: string;
  readonly hubVersion: string;
  readonly policyFingerprint: string | null;
  readonly sandbox: { readonly enabled: boolean; readonly image: string | null };
  readonly setup?: { readonly state: string; readonly bundleSha?: string };
}

interface UsageFact {
  readonly provider: string;
  readonly window: string;
  readonly usedPercent: number;
  readonly resetsAt: string | null;
}

/**
 * README, Team: the team state of each session a heartbeat carries. Stopped sessions are kept for one hour; a wait whose
 * process is not running is a finished turn, so it is idle. `since` stays while the state stays.
 */
const nextTeamStates = (
  before: ReadonlyMap<string, TeamState>,
  facts: ReadonlyArray<{
    readonly sessionId: string;
    readonly state: string;
    readonly waiting?: string;
    readonly processRunning?: boolean;
  }>,
): ReadonlyMap<string, TeamState> => {
  const now = Date.now();
  const next = new Map<string, TeamState>();
  for (const fact of facts) {
    const state =
      fact.state === "stopped"
        ? "stopped"
        : fact.state === "working"
          ? "working"
          : fact.state === "waiting" &&
              fact.processRunning === true &&
              (fact.waiting === "permission" || fact.waiting === "question")
            ? "waiting"
            : "idle";
    const previous = before.get(fact.sessionId);
    next.set(fact.sessionId, {
      state,
      since: previous?.state === state ? previous.since : now,
    });
  }
  return next;
};

interface ActivityFact {
  readonly stopReason?: string;
  readonly sessionId: string;
  readonly parentSessionId?: string;
  readonly threadId: string;
  readonly branch?: string;
  readonly projectKey?: string;
  readonly taskId?: string;
  readonly provider: string;
  readonly state: "working" | "waiting" | "idle" | "stopped";
  readonly waiting?: "permission" | "question" | "input";
  readonly processRunning?: boolean;
  readonly lastSeenAt: string;
}

/** A session's state in the team file (README, Team), and since when it has held it. */
interface TeamState {
  readonly state: "working" | "waiting" | "idle" | "stopped";
  readonly since: number;
}

interface Pairing {
  readonly poolHost: boolean;
  readonly id: string;
  readonly code: string;
  readonly publicKey: NodeCrypto.KeyObject;
  readonly machine: MachineFacts;
  readonly networkIdentity: string | null;
  state: PairingState;
  expiresAt: number;
  wrongCodes: number;
  reason?: Refusal | Expiry;
  refusedLogin?: string;
  personId?: string;
  machineId?: string;
}

interface Machine {
  readonly poolHost: boolean;
  readonly id: string;
  readonly personId: string;
  readonly publicKey: NodeCrypto.KeyObject;
  /** The latest token's hash; null until the first poll after approval mints one. */
  tokenHash: string | null;
  /** Set by the first call authenticated with the token; ends re-issue on poll. */
  tokenUsed: boolean;
  readonly enrolledAt: number;
  facts: MachineFacts;
  sessions: ReadonlyArray<ActivityFact>;
  /** By session id: the team state of each session the latest heartbeat carried or retained. */
  teamStates: ReadonlyMap<string, TeamState>;
  usage: ReadonlyArray<UsageFact>;
  lastHeardAt: number | null;
  /** The 256 highest counters accepted, ascending. */
  readonly counters: bigint[];
  revokedAt: number | null;
}

interface NeedsItem {
  readonly owner?: PersonView;
  readonly askId?: string;
  readonly handoffId?: string;
  readonly personaRequestId?: string;
  readonly step?: Handoff["step"];
  readonly goal?: string;
  readonly ask?: ChatAsk;
  readonly count?: number;
  /** Recording order: the tie-break within a class and createdAt. Not sent. */
  readonly seq: number;
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly createdAt: string;
  readonly deepLink?: { readonly environmentId: string; readonly threadId: string };
}

interface RepositoryItem {
  readonly projectKey: string;
  readonly name: string;
  readonly url: string;
}

/** One head a person has had. `files` maps a kind (needs, health, ...) to `sha256:<hex>`. */
interface SnapshotHeadRecord {
  readonly files: Readonly<Record<string, string>>;
  /** The exact bytes served; its hash is the ETag. */
  readonly body: Buffer;
  /** `sha256:<hex>` of `body`, unquoted. */
  readonly etag: string;
  /** When a newer head replaced this one; null while it is the current head. */
  replacedAt: number | null;
}

/** A seeded board task. The lease clock is `lastSignalAt`; state is computed from it on every read. */
interface PersonView {
  readonly id: string;
  readonly login: string;
}

/** The sign-off record of a seeded task (README, Checked). Validity is decided when it is seeded. */
interface CheckedRecord {
  readonly by: PersonView;
  readonly at: number;
  readonly valid: boolean;
  readonly ignoredReason?: string;
}

interface HistoryScope {
  readonly board: BoardConfig;
  readonly projectKey: string | null;
  readonly draft: boolean;
}

interface FeedRecord {
  readonly id: string;
  readonly type: string;
  readonly at: number;
  readonly author: PersonView | null;
  readonly importance: string;
  readonly summary: string;
  readonly task: BanneretBoardTask | null;
  readonly scope: HistoryScope | null | undefined;
  readonly status: string | null;
  /** Only on `released` entries (README, Lease protocol). */
  readonly release?: {
    readonly reason: string;
    readonly freeToContinue: boolean;
    readonly reasonText?: string;
    readonly note?: string;
  };
}

/** The tracker issue behind a task, when a test seeds one: the lease comes from the fold, not from `holder`. */
interface TrackerIssue {
  comments: Array<LeaseComment>;
  assignees: Array<string>;
  labels: Array<string>;
  readonly writers: ReadonlyArray<string>;
  /** How many counted releases already made a feed entry. */
  releasesFed: number;
  readonly takeoverEventsFed: Set<string>;
}

interface GraveyardRecord {
  readonly task: BanneretBoardTask;
  readonly scope: HistoryScope | null | undefined;
  readonly cause: string;
  readonly ruledAt: number;
  readonly by: PersonView | null;
}

/** What the relay's configured stage plan currently gives it (README, Map and the stage plan). */
type StagePlanSource =
  | {
      readonly kind: "ok";
      readonly plan: StagePlan;
      readonly statuses: ReadonlyMap<string, string>;
      readonly partial: boolean;
    }
  | {
      readonly kind: "broken";
      readonly reason: "malformed" | "unreachable";
      readonly detail: string;
      readonly since: number;
    };

interface PrApprovals {
  required: number;
  have: number;
  codeOwners: { required: boolean; owners: string[]; satisfiedBy?: PersonView[] };
  lastPushApproval: boolean;
  lastPushSatisfied: boolean;
  stale: boolean;
}
const noApprovalRule: PrApprovals = {
  required: 0,
  have: 0,
  codeOwners: { required: false, owners: [] },
  lastPushApproval: false,
  lastPushSatisfied: true,
  stale: false,
};
interface LinkedPr {
  readonly baseBranch: string;
  readonly approvals: PrApprovals | null;
  readonly author: string;
  readonly candidates: string[];
  readonly headSha?: string;
  readonly approvalOnly: boolean;
  readonly number: number;
  readonly state: string;
  readonly checks: string | null;
  readonly mergedAt: number | null;
}

interface BoardConfig {
  readonly id: string;
  readonly title: string;
  readonly mode?: "dev" | "status";
  readonly project?: BanneretBoardProject;
  readonly viewers?: ReadonlyArray<string>;
}

interface BoardTask {
  readonly projectItem?: BanneretProjectItem;
  readonly repository?: string;
  readonly id: string;
  readonly title: string;
  readonly taskUrl?: string;
  readonly askerUrls?: ReadonlyMap<string, string>;
  /** The id of the board that shows the task. */
  readonly board: string;
  column: string;
  status: string;
  holder: { readonly id: string; readonly login: string } | null;
  /** Linked pull requests, oldest first. `mergedAt` is internal: it feeds Today's Shipped block. */
  prs: Array<LinkedPr>;
  readonly openedAt: number;
  closedAt: number | null;
  preview: { readonly state: string; readonly url?: string } | null;
  checked: CheckedRecord | null;
  readonly forcedLeaseState: "paused" | "conflict" | null;
  /** The tracker could not be read, so nobody can say who holds the task. */
  readonly leaseUnknown: boolean;
  readonly tracker: TrackerIssue | null;
  readonly branch: string | null;
  readonly projectKey: string | null;
  readonly restsOn: ReadonlyArray<string>;
  since: number;
  lastSignalAt: number;
}

interface RelayEvent {
  readonly id: number;
  readonly at: number;
  readonly type: string;
  readonly data: unknown;
  /** Null: every person. */
  readonly personId: string | null;
  readonly machineId?: string;
}

interface Stream {
  readonly personId: string;
  readonly machineId: string;
  readonly response: NodeHttp.ServerResponse;
}

interface OrchestratorDesignationRecord {
  readonly slot: string;
  readonly machineId: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly revision: string;
  readonly previous?: {
    readonly environmentId: string;
    readonly threadId: string;
    readonly settle?: true;
  };
}

class RelayError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;
  readonly current?: PoolCurrent;
  constructor(
    code: ErrorCode,
    message: string,
    details?: Record<string, unknown>,
    current?: PoolCurrent,
  ) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
    if (current) this.current = current;
  }
}

const STATUS: Record<ErrorCode, number> = {
  capacity: 409,
  malformed: 400,
  secret_detected: 400,
  persona_bundle_outdated: 409,
  persona_model_not_allowed: 403,
  persona_duty_held: 409,
  persona_decision_closed: 409,
  persona_grant_condition_failed: 409,
  approval_already_decided: 409,
  approval_binding_changed: 409,
  revision_mismatch: 412,
  revision_required: 428,
  approval_head_changed: 409,
  search_query_too_long: 400,
  stale_offer: 409,
  pool_limit_reached: 409,
  not_offered: 403,
  feature_unavailable: 403,
  rate_limited: 429,
  too_large: 413,
  unauthenticated: 401,
  token_revoked: 401,
  bad_signature: 401,
  signature_invalid: 401,
  clock_skew: 401,
  counter_reused: 401,
  forbidden: 403,
  network_identity_mismatch: 403,
  not_found: 404,
  agent_ask_off: 403,
  agent_ask_paused: 403,
  agent_ask_capped: 403,
  agent_ask_depth: 403,
  agent_ask_cycle: 403,
  agent_ask_circle: 403,
  agent_ask_declined_recently: 403,
  agent_ask_no_home: 403,
  review_same_owner: 403,
  review_rounds_capped: 403,
  handoff_not_holder: 403,
  handoff_cannot_take: 403,
  auto_accept_scope: 403,
  ask_closed: 409,
  handoff_closed: 409,
  handoff_open: 409,
  handoff_key_reused: 409,
  role_permission_missing: 403,
  chat_post_restricted: 403,
  chat_not_member: 403,
  chat_invite_restricted: 403,
  chat_outsiders_not_allowed: 403,
  chat_manage_restricted: 403,
  chat_dm_restricted: 403,
  chat_agent_capped: 403,
  role_in_use: 409,
  role_not_for_outside: 409,
  invalid_safeguards: 400,
  chat_request_closed: 409,
  unavailable: 503,
  internal: 500,
};

const PREFIX = "/relay/v1";
const CONTROL_PREFIX = "/conformance/v1";
const MAX_BODY_BYTES = 1024 * 1024;
const CLOCK_SKEW_MS = 2 * 60 * 1000;
const PAIRING_MS = 10 * 60 * 1000;
const AWAITING_APPROVAL_MS = 7 * 24 * 60 * 60 * 1000;
const WRONG_CODES_BEFORE_EXPIRY = 5;
const NOT_HEARD_FROM_MS = 90 * 1000;
/** README, Team: sessions of a machine silent this long leave the team file. */
const TEAM_FORGET_MS = 24 * 60 * 60 * 1000;
const TEAM_PEOPLE_MAX = 500;
const TEAM_SESSIONS_MAX = 300;
const HEARTBEAT_SECONDS = 30;
const EVENT_LOG_SIZE = 1000;
const EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;
const HANDOFF_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const TODAY_BLOCK_MAX = 20;
const COUNTER_MAX = 9223372036854775807n;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const COUNTER_PATTERN = /^(0|[1-9][0-9]{0,18})$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9+/]{86}==$/;
const COUNTER_WINDOW = 256;

const BOARD_COLUMNS = [
  { id: "free", title: "Free" },
  { id: "taken", title: "Taken" },
  { id: "validating", title: "Validating" },
  { id: "stuck", title: "Stuck" },
  { id: "shipped", title: "Shipped" },
] as const;
/** The fake's boards until a `board/seed` names others (README, "Board and leases"). */
const DEFAULT_BOARDS: ReadonlyArray<BoardConfig> = [
  { id: "platform", title: "Platform" },
  { id: "ops", title: "Ops" },
];
const STATUS_WHY: Readonly<Record<string, string>> = {
  ruled_dead: "The issue was closed as not planned.",
  checked: "A sign-off role holder checked it after the merge.",
  sent_back: "The work was sent back after review or merge.",
  needs_you: "Something on it needs a person.",
  blocked: "It waits on a task that is blocked.",
  built: "The pull request merged and nobody has checked it yet.",
  planned: "Open and none of the other statuses apply.",
};
// Snapshot retention (README, Snapshot): a file stays readable while one of the person's last 16 heads names it, or
// a head replaced less than 10 minutes ago does.
const SNAPSHOT_KEEP_HEADS = 16;
const SNAPSHOT_KEEP_MS = 10 * 60 * 1000;
const SNAPSHOT_MACHINES_MAX = 500;
const SNAPSHOT_REPOSITORIES_MAX = 1000;
const SNAPSHOT_HASH_PATTERN = /^[0-9a-f]{64}$/;
// The Timestamp schema: RFC 3339 in UTC, ending in Z.
const SENT_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const spec = loadSpec();

const randomId = (prefix: string) =>
  `${prefix}_${NodeCrypto.randomBytes(9).toString("base64url").replace(/[-_]/g, "x")}`;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const confirmCode = () =>
  Array.from(NodeCrypto.randomBytes(8), (byte) => BASE32[byte % 32]).join("");
const sha256Hex = (bytes: Buffer) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const hashToken = (token: string) => NodeCrypto.createHash("sha256").update(token).digest("hex");
const iso = (ms: number) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

const encodeCursor = (offset: number) =>
  `c_${Buffer.from(JSON.stringify({ o: offset })).toString("base64url")}`;
const decodeCursor = (cursor: string): number => {
  try {
    if (!cursor.startsWith("c_")) throw new Error("prefix");
    const parsed = JSON.parse(Buffer.from(cursor.slice(2), "base64url").toString("utf8")) as {
      o?: unknown;
    };
    if (typeof parsed.o === "number" && Number.isInteger(parsed.o) && parsed.o >= 0)
      return parsed.o;
  } catch {
    // Falls through to the refusal below.
  }
  throw new RelayError("malformed", "The cursor is not one this relay issued.", {
    field: "cursor",
  });
};

// Choose the longest prefix that fits, including the serialized cursor and enclosing object.
function boundedPage<T>(
  rows: readonly T[],
  offset: number,
  limit: number,
  bytes: number,
  envelope: (items: readonly T[], cursor: string | null) => unknown,
) {
  let low = 0,
    high = Math.min(limit, Math.max(0, rows.length - offset));
  const cursor = (length: number) =>
    offset + length < rows.length ? encodeCursor(offset + length) : null;
  if (
    Buffer.byteLength(JSON.stringify(envelope(rows.slice(offset, offset + high), cursor(high)))) >
    bytes
  ) {
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (
        Buffer.byteLength(JSON.stringify(envelope(rows.slice(offset, offset + mid), cursor(mid)))) >
        bytes
      )
        high = mid - 1;
      else low = mid;
    }
  }
  return { items: rows.slice(offset, offset + high), nextCursor: cursor(high) };
}

const pageParams = (query: URLSearchParams) => {
  const cursor = query.get("cursor");
  const limitText = query.get("limit");
  if (cursor !== null && (cursor.length < 1 || cursor.length > 512)) {
    throw new RelayError("malformed", "The cursor is too long.", { field: "cursor" });
  }
  let limit = 50;
  if (limitText !== null) {
    if (!/^[1-9][0-9]{0,2}$/.test(limitText) || Number(limitText) > 100) {
      throw new RelayError("malformed", "limit must be a whole number from 1 to 100.", {
        field: "limit",
      });
    }
    limit = Number(limitText);
  }
  return { offset: cursor === null ? 0 : decodeCursor(cursor), limit };
};

// GET /needs order: the class of the kind (README "Needs you"), then oldest first, then recording order.
const NEEDS_CLASS: Readonly<Record<string, number>> = {
  thread_question: 1,
  thread_approval: 1,
  agent_ask: 2,
  review_request: 2,
  handoff_offer: 2,
  handoff_stalled: 2,
  chat_ask: 1,
  chat_join_requests: 2,
  agent_inbox: 3,
  pull_request: 2,
  pr_approval: 2,
  [APPROVAL_REQUEST_NEEDS_KIND]: 2,
  waiting_for_approver: 2,
  promotion: 2,
  review_question: 2,
  health: 2,
  mention: 3,
  agent_message: 3,
  agent_question: 3,
  other: 5,
  recommendation: 4,
};
const UNKNOWN_KIND_CLASS = 5;
const needsClass = (kind: string) => NEEDS_CLASS[kind] ?? UNKNOWN_KIND_CLASS;
const byUrgency = (items: ReadonlyArray<NeedsItem>) =>
  items.toSorted(
    (a, b) =>
      needsClass(a.kind) - needsClass(b.kind) ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.seq - b.seq,
  );
const needsView = ({ seq: _seq, ...item }: NeedsItem) => item;

const page = <T>(items: ReadonlyArray<T>, offset: number, limit: number) => ({
  items: items.slice(offset, offset + limit),
  nextCursor: offset + limit < items.length ? encodeCursor(offset + limit) : null,
});

const headerValue = (request: NodeHttp.IncomingMessage, name: string): string | undefined => {
  const value = request.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
};

const readBody = (request: NodeHttp.IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    request.on("end", () => {
      if (size > MAX_BODY_BYTES) {
        reject(new RelayError("too_large", "The request body is larger than 1 MiB."));
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    request.on("error", reject);
  });

const parseJson = (body: Buffer, schema: SchemaName, strict = false): unknown => {
  const text = body.toString("utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new RelayError("malformed", "The body is not JSON.");
  }
  if (
    strict &&
    parseDocument(text, { schema: "json" }).errors.some(({ code }) => code === "DUPLICATE_KEY")
  )
    throw new RelayError("malformed", "The body has a duplicate member.");
  const problem = spec.check(schema, value);
  if (problem !== null) {
    throw new RelayError("malformed", "The body does not match the relay v1 schema.", {
      schema,
      problem: problem.slice(0, 400),
    });
  }
  return value;
};

/** A role write: `safeguards` left out keeps the stored value, `{}` clears it, `null` is refused. */
const parseRoleWrite = (body: Buffer, stored: RoleWrite | undefined): RoleWrite => {
  let sent: unknown;
  try {
    sent = JSON.parse(body.toString("utf8"));
  } catch {
    sent = undefined;
  }
  if (
    typeof sent === "object" &&
    sent !== null &&
    "safeguards" in sent &&
    spec.check("RoleSafeguards", sent.safeguards) !== null
  )
    throw new RelayError("invalid_safeguards", "The safeguards are not valid.");
  const { safeguards, ...role } = parseJson(body, "RoleWrite") as RoleWrite;
  const next = safeguards ?? stored?.safeguards;
  return { ...role, ...(next && Object.keys(next).length > 0 && { safeguards: next }) };
};

export interface FakeRelay {
  /** The relay's origin, such as http://127.0.0.1:41234. */
  readonly url: string;
  /** `${url}/relay/v1`. */
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
  /** The person types `code` on the relay page after signing in. */
  readonly confirmPairing: (pairingId: string, code: string, person: PersonInput) => PairingState;
  /** A founder approves a pairing waiting in `awaiting_approval`. */
  readonly approvePairing: (pairingId: string) => PairingState;
  readonly refusePairing: (pairingId: string, reason: Refusal) => PairingState;
  readonly expirePairing: (pairingId: string) => PairingState;
  /** Confirms by confirm code with the right code, then approves if a founder must. */
  readonly approve: (confirmCode: string, person?: PersonInput) => PairingState;
  readonly refuse: (confirmCode: string, reason: Refusal) => PairingState;
  /** Adds needs-you items for the machine's owner and sends `needs.changed` (and `mention` for mentions). */
  readonly seedNeeds: (machineId: string, count: number, kind?: string) => void;
  /** Adds `count` repositories (`example-org/repo-N`) to the company list, in recording order. */
  readonly seedRepositories: (count: number) => void;
  /** Changes the capabilities document and sends `capabilities.changed`. */
  readonly bumpCapabilities: () => string;
  /** Lets the local harness construct signed responses with controlled revisions and expiry. */
  readonly signCapabilities: (
    parts: Parameters<typeof capabilitiesSignaturePrefix>[0],
    bytes: Uint8Array,
  ) => Record<string, string>;
  /** Signs with a new capabilities key from now on, with a rotation record signed by the old one. */
  readonly rotateCapabilitiesKey: () => void;
  /** Sets the feature locks and, with them, the company's Banneret tool and Memory rules. */
  readonly setFeatureLocks: (
    locks?: BanneretFeatureLocks,
    toolPolicy?: CompanyToolPolicy,
    memoryPolicy?: CompanyMemoryPolicy,
  ) => string;
  /**
   * A config change of owners and sources while running: validated as at start, then the capabilities
   * document changes. Chat and health keep their owners, since their routes are fixed at start.
   */
  readonly setOwnership: (
    next: Pick<FakeRelayOptions, "owners" | "sources" | "workspacePlugins">,
  ) => string;
  readonly publishBundle: (bundleSha: string) => void;
  /** An admin's edit of the company's skills: serves the new set and emits `bundle.changed`. */
  readonly setSkills: (
    skills: NonNullable<FakeRelayOptions["skills"]>,
    disabledDefaults?: readonly string[],
  ) => string;
  /** Removes a person: their machines are revoked and `staff.removed` goes to everyone. */
  readonly removeStaff: (login: string) => void;
  /** What a source's server would learn about a token. The fake has no introspection route. */
  readonly introspectSource: (sourceId: string, token: string) => SourceIntrospection;
}

export type SourceIntrospection =
  | { readonly active: false }
  | {
      readonly active: true;
      readonly personId: string;
      readonly login?: string;
      readonly expiresAt: string;
    };

const SOURCE_TOKEN_MS = 30 * 24 * 60 * 60_000;

export const startFakeRelay = async (options: FakeRelayOptions = {}): Promise<FakeRelay> => {
  const publicOrigin =
    options.publicOrigin === undefined ? undefined : parsePublicOrigin(options.publicOrigin);
  let capabilitiesKey = generateMachineKey();
  /** The key before the last rotation; while set, every proof carries the rotation record. */
  let previousCapabilitiesKey: typeof capabilitiesKey | undefined;
  const rotationRecord = (origin: string, previous: typeof capabilitiesKey) => {
    const message = capabilitiesKeyRotationMessage({
      origin,
      publicKey: previous.publicKey,
      nextPublicKey: capabilitiesKey.publicKey,
    });
    const signature = NodeCrypto.sign(null, Buffer.from(message, "utf8"), previous.privateKey);
    return `${capabilitiesKey.publicKey} ${signature.toString("base64")}`;
  };
  const signCapabilities: FakeRelay["signCapabilities"] = (parts, bytes) => ({
    etag: parts.etag,
    "cache-control": "no-store",
    ...(previousCapabilitiesKey && {
      [CAPABILITIES_KEY_ROTATION]: rotationRecord(parts.origin, previousCapabilitiesKey),
    }),
    [CAPABILITIES_REVISION]: parts.revision,
    [CAPABILITIES_EXPIRES]: parts.expires,
    [CAPABILITIES_SIGNATURE]: NodeCrypto.sign(
      null,
      Buffer.concat([Buffer.from(capabilitiesSignaturePrefix(parts), "utf8"), bytes]),
      capabilitiesKey.privateKey,
    ).toString("base64"),
  });
  const configuredChat = typeof options.chat === "object" ? options.chat : undefined;
  const ownsChatByDefault =
    options.chat === true || (configuredChat !== undefined && configuredChat.enabled !== false);
  let owners: RelayOwners = options.owners ?? {
    tasks: { owner: "banneret", leases: "banneret" },
    skills: { owner: "banneret" },
    memory: { owner: "banneret" },
    search: { owner: "banneret" },
    chat: { owner: ownsChatByDefault ? "banneret" : "off" },
    health: { owner: options.healthSources?.length ? "banneret" : "off" },
    changes: { owner: "banneret" },
    identity: { owner: "banneret" },
    repoAccess: { owner: "banneret" },
  };
  // A source that has not been checked yet says so, as a relay does before its first check.
  const checkedSources = (sources: FakeRelayOptions["sources"]) =>
    (sources ?? []).map((source) => ({
      ...source,
      check: source.check ?? { state: "unchecked" as const },
    }));
  let workspacePlugins = options.workspacePlugins;
  const ownershipProblem = (
    next: RelayOwners,
    sources: ReturnType<typeof checkedSources>,
    plugins = workspacePlugins,
  ) =>
    spec.check("CapabilityOwners", next) ??
    sources.map((source) => spec.check("CapabilitySource", source)).find(Boolean) ??
    (plugins !== undefined ? spec.check("WorkspacePlugins", plugins) : null) ??
    (plugins?.some(
      (entry) =>
        entry.background &&
        !options.healthSources?.some((source) => source.id === entry.background?.healthSourceId),
    )
      ? "Unknown background health source."
      : null) ??
    ownershipError({ owners: next, sources, ...(plugins && { workspacePlugins: plugins }) });
  let pluginSources = checkedSources(options.sources);
  const relayIssues = (sourceId: string) =>
    pluginSources.some(
      ({ id, auth }) => id === sourceId && auth.kind === "bearer_per_person" && !!auth.issuer,
    );
  /** One live token for each source and machine. */
  const sourceTokens = new Map<string, { token: string; expiresAt: number; machineId: string }>();
  const sourceTokenKey = (sourceId: string, machineId: string) =>
    JSON.stringify([sourceId, machineId]);
  const {
    featureLocks: initialLocks,
    toolPolicy: initialToolPolicy,
    memoryPolicy: initialMemoryPolicy,
    ...workflow
  }: RelayWorkflow = options.workflow ?? DEFAULT_WORKFLOW;
  const validateLocks = (locks: unknown, tools?: unknown, memory?: unknown) => {
    if (
      (locks !== undefined && spec.check("FeatureLocks", locks)) ||
      (tools !== undefined && spec.check("ToolPolicy", tools)) ||
      (memory !== undefined && spec.check("MemoryPolicy", memory))
    )
      throw new RelayError("malformed", "Invalid feature lock configuration.");
  };
  validateLocks(initialLocks, initialToolPolicy, initialMemoryPolicy);
  let featureLocks = initialLocks === undefined ? undefined : structuredClone(initialLocks);
  let toolPolicy = initialToolPolicy === undefined ? undefined : structuredClone(initialToolPolicy);
  let memoryPolicy =
    initialMemoryPolicy === undefined ? undefined : structuredClone(initialMemoryPolicy);
  const featureOn = (feature: BanneretFeature) =>
    banneretFeatureEnabled(feature, (key) => featureLocks?.[key]?.enabled);
  const requireFeatures = (...features: BanneretFeature[]) => {
    if (features.some((feature) => !featureOn(feature)))
      throw new RelayError("feature_unavailable", "This feature is off in this workspace.");
  };
  const invalid = spec.check("Workflow", workflow) ?? ownershipProblem(owners, pluginSources);
  if (invalid) throw new Error(invalid);
  const poolConfig =
    options.pool &&
    withQueueDefaults(
      options.pool,
      options.workflow === undefined
        ? {
            wait_limit: "2h",
            time_limit: "2h",
            idle_limit: "20m",
            extension: "never",
            per_person: { running: 1, waiting: 1 },
          }
        : (workflow.pool?.sandboxes ?? {}),
    );
  if (poolConfig) {
    if (
      poolConfig.sandboxes?.required === "on" &&
      (!poolConfig.enabled || !poolConfig.sandboxes.images?.length)
    )
      throw new Error("pool.sandboxes.required: on needs an enabled Pool and sandbox images.");
    const invalidPool = spec.check("PoolConfig", poolConfig);
    if (invalidPool) throw new Error("Invalid pool configuration. " + invalidPool);
  }
  const { pool: _workflowPool, ...publishedWorkflow } = workflow;
  const chatEnabled = owners.chat.owner === "banneret";
  const chatConfig = chatEnabled ? configuredChat : undefined;
  const secretScan = configuredChat?.secretScan;
  const patterns = secretScan?.patterns ?? [];
  const secretPatterns: ChatSecretPatterns = {
    version: "sha256:" + sha256Hex(Buffer.from(JSON.stringify(patterns))),
    patterns,
  };
  // The exact bytes `GET /chat/secret-patterns` sends (sendJson), so signed capabilities bind them.
  const secretPatternDigest =
    "sha256:" + sha256Hex(Buffer.from(JSON.stringify(secretPatterns), "utf8"));
  if (
    spec.check("ChatSecretPatterns", secretPatterns) ||
    new Set(patterns.map(({ id }) => id)).size !== patterns.length
  )
    throw new Error("Invalid fake secret scan fixture.");
  const secretMatchers = patterns.map(({ pattern, ignoreCase }) => {
    try {
      return new RegExp(pattern, ignoreCase ? "i" : "");
    } catch {
      throw new Error("Invalid fake secret scan fixture.");
    }
  });
  const scanSecrets = (...fields: readonly unknown[]) => {
    const visit = (value: unknown): boolean => {
      if (typeof value === "string") return secretMatchers.some((pattern) => pattern.test(value));
      if (Array.isArray(value)) return value.some(visit);
      return value !== null && typeof value === "object" && Object.values(value).some(visit);
    };
    if (secretMatchers.length && fields.some(visit))
      throw new RelayError("secret_detected", "The content appears to contain a secret.");
  };
  const approvalRequestsEnabled = options.approvalRequests?.enabled === true;
  const approvalTypes = new Map(
    (options.approvalRequests?.types ?? []).map((type) => [type.id, type]),
  );
  type StoredApproval = Omit<
    ApprovalRequest,
    "typeTitle" | "handling" | "persona" | "nextStep" | "canDecide"
  >;
  const memoryNotes = new Map<string, Map<string, MemoryCopyNote>>();
  const memoryCopyCap = { notes: 5_000, bytes: 64 * 1024 * 1024, ...options.memoryCopyCap };
  const envelopeBytes = (envelope: MemoryCopyEnvelope) =>
    Buffer.byteLength(JSON.stringify(envelope));
  // Per person, per slot: who holds the role, and who held it before the last change.
  const designations = new Map<string, Map<string, OrchestratorDesignationRecord>>();
  const memoryCapability = options.memory && {
    ...options.memory,
    ...(options.memory.relayCopy === true && { envelopeVersions: [MEMORY_COPY_VERSION] }),
  };
  const approvalRecords = new Map<string, StoredApproval>();
  // Task threads are on only where a board names its channel.
  const taskLinksEnabled = !!chatConfig?.boards?.length && chatConfig.taskLinks?.enabled !== false;
  const defaultNames = chatConfig?.defaultChannels ?? (chatEnabled ? ["general"] : []);
  const duration = (value: string) => {
    const match = /^(\d+)(s|m|h|d)$/.exec(value);
    if (!match) throw new Error("Invalid chat duration: " + value);
    return (
      Number(match[1]) *
      { s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2] as "s" | "m" | "h" | "d"]
    );
  };
  const agentAskPolicyPatch = chatEnabled && chatConfig?.agentAskPolicyPatch !== false;
  const pauseResource = options.pauseResource !== false;
  const agentAsksEnabled = chatConfig?.agentAsks?.enabled === true;
  const agentAskRouting = agentAsksEnabled && chatConfig?.agentAskRouting !== false;
  const handoffsEnabled = chatConfig?.handoffs?.enabled === true;
  const reviewsEnabled = agentAsksEnabled && chatConfig?.reviews?.enabled === true;
  /** The ask and hand-off tools, which need `agents.ask`. */
  const askToolFlags = new Map<string, boolean>([
    ["banneret_agent_ask", agentAsksEnabled],
    ["banneret_agent_answer", agentAsksEnabled],
    ["banneret_chat_handles", agentAsksEnabled],
    ["banneret_handoff_offer", handoffsEnabled],
  ]);
  /** With chat on, a relay offers the chat tools by itself (README, "Chat tools follow chat"). */
  const chatToolOn = (name: string) =>
    askToolFlags.get(name) ??
    (BANNERET_CHAT_TOOLS.some((tool) => tool === name)
      ? chatEnabled && (name !== "banneret_chat_search" || options.search !== false)
      : true);
  const cfg = chatConfig?.agentAsks;
  const limits = (() => {
    if (chatConfig?.configurableLimits === undefined) return;
    try {
      return decodeConfigurableChatLimits(chatConfig.configurableLimits);
    } catch (error) {
      throw new Error("Invalid chat.limits: " + String(error), { cause: error });
    }
  })();
  const postsPerMinute = limits?.rate.postsPerMinute ?? 10;
  const postsPerHour = limits?.rate.postsPerHour ?? 120;
  const reviewPolicy = chatConfig?.reviewPolicy;
  const chatPolicyEnabled = reviewPolicy !== undefined;
  const maxText = limits?.maxTextBytes ?? 16384;
  const askLimits = {
    pairOpen: cfg?.pairOpen ?? 3,
    pairPerDay: cfg?.pairPerDay ?? 20,
    maxDepth: cfg?.maxDepth ?? 2,
    sameQuestion: limits?.rate.agentAsks.sameQuestion ?? cfg?.sameQuestion ?? 3,
    declineCooloffSeconds:
      limits?.rate.agentAsks.declineCooloffSeconds ?? cfg?.declineCooloffSeconds ?? 3600,
    defaultTimeoutSeconds: duration(cfg?.defaultTimeout ?? "4h") / 1000,
    maxTimeoutSeconds: Math.min(604800, duration(cfg?.maxTimeout ?? "7d") / 1000),
  };
  const handoffLimits = {
    expireAfterSeconds: duration(chatConfig?.handoffs?.expireAfter ?? "24h") / 1000,
    stallAfterSeconds: duration(chatConfig?.handoffs?.stallAfter ?? "30m") / 1000,
  };
  const requestLifetime = duration(chatConfig?.requests?.expireAfter ?? "14d");
  const declineCooldown = duration(chatConfig?.requests?.retryAfterDecline ?? "7d");
  const deliveryLifetime = duration(chatConfig?.deliveries?.expireAfter ?? "24h");
  const inboxLifetime = duration(chatConfig?.deliveries?.inboxExpireAfter ?? "7d");
  const maxPending = chatConfig?.requests?.maxPendingPerPerson ?? 5;
  const maxMembers = limits?.maxChannelMembers ?? chatConfig?.channels?.maxMembers ?? 200;
  if (spec.check("ChatDefaultChannels", defaultNames))
    throw new Error("Invalid chat.defaultChannels.");
  const board = options.board ?? { staleSeconds: 21600, expirySeconds: 86400 };
  if (spec.check("LeaseClocks", board) || board.expirySeconds <= board.staleSeconds)
    throw new Error("Invalid lease clocks.");
  if (
    options.stuckFoldSeconds !== undefined &&
    !(
      Number.isInteger(options.stuckFoldSeconds) &&
      options.stuckFoldSeconds >= 1 &&
      options.stuckFoldSeconds <= 31536000
    )
  )
    throw new Error("Invalid stuck cutoff.");
  const takeoverPolicy = readLeaseClockPolicy(board.leaseTakeover);
  if (board.leaseTakeover !== undefined && !takeoverPolicy)
    throw new Error("Invalid takeover clocks.");
  let takeoverHistoryAvailable = takeoverPolicy !== undefined;
  const clock = takeoverPolicy && leaseClock(takeoverPolicy);
  const leaseStaleMs = board.staleSeconds * 1000;
  const leaseExpiryMs = board.expirySeconds * 1000;
  const dashboards = options.dashboards ?? [];
  if (
    spec.check("Dashboards", dashboards) ||
    new Set(dashboards.map((d) => d.id)).size !== dashboards.length ||
    dashboards.some((d) => !URL.canParse(d.url) || new URL(d.url).protocol !== "https:")
  )
    throw new Error("Invalid dashboard.");
  const sources = new Map((options.healthSources ?? []).map((source) => [source.id, source]));
  if (sources.size !== (options.healthSources?.length ?? 0) || sources.size > 20)
    throw new Error("Invalid health sources.");
  for (const source of sources.values()) {
    if (
      spec.check("Id", source.id) ||
      !/^[a-z][a-z0-9_]{0,31}$/.test(source.kind) ||
      (source.label !== undefined &&
        (typeof source.label !== "string" || source.label === "" || source.label.length > 80)) ||
      (source.secret !== undefined && (typeof source.secret !== "string" || !source.secret))
    )
      throw new Error("Invalid health source.");
  }
  if (
    options.criticalRecipients !== undefined &&
    (!Array.isArray(options.criticalRecipients) ||
      options.criticalRecipients.some((id) => spec.check("Id", id)))
  )
    throw new Error("Invalid critical recipients.");
  const measurements = [...sources.values()]
    .filter((source) => source.measurement || !source.secret)
    .map((source) => ({
      ...(source.measurement ?? { label: source.id, state: "not_measured", observedAt: null }),
      ...(source.label === undefined ? {} : { label: source.label }),
      source: source.id,
      id: source.id,
      kind: source.kind,
    }));
  if (spec.check("HealthBlock", { state: "ok", items: measurements, alarms: [], notMeasured: [] }))
    throw new Error("Invalid health measurement.");
  const alarms = sources.size ? openAlarmStore(options.alarmDatabase ?? ":memory:") : undefined;
  const rates = new Map<string, { until: number; count: number }>();
  const sourceIds = [...sources.keys()];
  const activeAlarms = () => alarms?.active(sourceIds) ?? [];
  // Today serves each alarm with its source's plain-words name; a webhook body cannot carry it.
  const alarmViews = () =>
    activeAlarms().map((alarm) => {
      const label = sources.get(alarm.sourceId)?.label;
      return label === undefined ? alarm : { ...alarm, sourceLabel: label };
    });
  const startedAt = Date.now();
  const log = options.log ?? (() => undefined);
  const autoApprove = options.autoApprove ?? true;
  const templatePack = options.roles?.templatePack ?? true;
  const defaultPerson: PersonInput = options.defaultPerson ?? {
    login: "ada-example",
    ...(templatePack && { role: "founder" }),
  };
  const retryAfterMs = options.retryAfterMs ?? 2000;
  const identityHeader = options.networkIdentityHeader;

  const roleTemplates = !templatePack ? {} : reviewPolicy ? chatPolicyTemplates() : templates;
  const roles = new Map(Object.entries(roleTemplates));
  const { catalog } = readExample("roles.json") as { catalog: ReadonlyArray<PermissionKey> };
  const personaPermissionVisible = (permission: string) =>
    !!options.personas || !permission.startsWith("persona.");
  const roleCatalog = catalog.filter(
    ({ id }) => (reviewPolicy || id !== "agents.autoAccepted") && personaPermissionVisible(id),
  );
  if (!templatePack) roles.set("admin", everyPermissionRole(roleCatalog));
  const roleOf = (p: Person) => roles.get(p.role)!;
  const has = (p: Person, key: string) => roleOf(p).permissions[key] === true;
  const roleRef = (p: Person) => ({ id: p.role, name: roles.get(p.role)?.name ?? p.role });
  const personRef = (p: Person) => ({ id: p.id, login: p.login });
  const account = (p: Person) => ({ ...personRef(p), role: roleRef(p), admission: p.admission });
  const people = new Map<string, Person>();
  const peopleByLogin = new Map<string, Person>();
  const machines = new Map<string, Machine>();
  const pool = createPool(
    poolConfig,
    (code, message, current) => {
      throw new RelayError(code, message, undefined, current);
    },
    (owner, proof) => {
      const machine = machines.get(proof.machineId);
      const person = people.get(owner);
      if (
        machine?.personId === owner &&
        machine.revokedAt === null &&
        rawPublicKey(machine.publicKey) === proof.publicKey &&
        person &&
        !person.removed
      )
        return person.admission;
      return undefined;
    },
    options.poolClock,
    (owner, machineId, image) => {
      const machine = machines.get(machineId);
      return (
        machine !== undefined &&
        !machine.poolHost &&
        machine.revokedAt === null &&
        machine.tokenUsed &&
        machine.personId === owner &&
        machine.facts.sandbox.enabled &&
        machine.facts.sandbox.image?.endsWith("@" + image) === true
      );
    },
  );
  const poolHosts = new Set(poolConfig?.hosts.map((h) => h.id));
  const pairings = new Map<string, Pairing>();
  const machinesByToken = new Map<string, Machine>();
  const needs = new Map<string, NeedsItem[]>();
  const events: RelayEvent[] = [];
  const streams = new Set<Stream>();
  const eventClock = options.eventClock ?? (() => Date.now());
  const handoffClock = options.handoffClock ?? (() => Date.now());
  let nextEventId = 1;
  let nextNeedsSeq = 1;
  const repositories: RepositoryItem[] = [];
  /** Snapshot files, stored once by the hash of their bytes. Holding a file grants nothing: reads check the heads. */
  const snapshotFiles = new Map<string, Buffer>();
  /** Per person, oldest head first. The last one is current. */
  const snapshotHeads = new Map<string, SnapshotHeadRecord[]>();
  /** Board tasks in seeding order. Relay-wide. */
  let boardTasks: BoardTask[] = [];
  let boards: ReadonlyArray<BoardConfig> = DEFAULT_BOARDS;
  // The fake has a work tracker once a board is seeded; until then Today's Shipped block is not configured.
  let boardSeeded = false;
  // A seeded board counts as read whole unless the seed says it is partial.
  let boardPartial = false;
  /** Derived entries, newest first. Relay-wide. */
  let feedRecords: FeedRecord[] = [];
  let graveyardRecords: GraveyardRecord[] = [];
  /** The configured stage plan; null means none is configured, so the map is not advertised. */
  let stagePlan: StagePlanSource | null = null;
  let multiplePlans: ReadonlyArray<
    BanneretMapIndexEntry & { readonly source: StagePlanSource }
  > | null = null;
  let plansSince = startedAt;
  const holderIds = new Map<string, string>();
  let capabilitiesRevision = 1;
  const capabilitiesVersion = () => `c-${capabilitiesRevision}`;

  const unrestricted = (p: Person) =>
    roleOf(p).permissions["scope.boards"] === "all" && !p.repoKeys && p.admission !== "outside";
  const repoAllowed = (p: Person, key: string | null) =>
    (!p.repoKeys && p.admission !== "outside") || (!!key && !!p.repoKeys?.includes(key));
  const personas =
    options.personas &&
    createPersonas(options.personas, {
      fail: (code, message) => {
        throw new RelayError(code, message);
      },
      has: (id, permission) => {
        const person = people.get(id);
        return !!person && !person.removed && has(person, permission);
      },
      role: (id) => people.get(id)?.role,
      repo: (id, repository) => {
        const person = people.get(id);
        return (
          !!person &&
          !person.removed &&
          repoAllowed(person, "sha256:" + sha256Hex(Buffer.from(repository)))
        );
      },
      channel: (id, channelId) => {
        const person = people.get(id);
        const channel = channels.get(channelId);
        if (!person || person.removed || !channel || !visible(channel, id)) return undefined;
        if (channel.dmKey) return "dm";
        return !channel.archived && rights(channel, person).post ? "channel" : undefined;
      },
      ownsAgent: (id, agentId, environmentId) => {
        const handle = handles.get(agentId)?.view;
        const machine = handle && machines.get(handle.machine.id);
        return (
          handle?.owner.id === id &&
          !!machine &&
          machine.revokedAt === null &&
          (environmentId === undefined || machine.facts.environmentId === environmentId)
        );
      },
      canReadSource: (id, source) => {
        const c = channels.get(source.channelId);
        const m = messages.get(source.messageId);
        return (
          !!c &&
          !c.dmKey &&
          !!m &&
          !m.deleted &&
          m.conversationId === c.id &&
          visible(c, id) &&
          !hidden(m, id)
        );
      },
      canUseAgent: (id, machineId, agentId, environmentId) => {
        const handle = handles.get(agentId)?.view;
        return (
          handle?.owner.id === id &&
          handle.machine.id === machineId &&
          (environmentId === undefined ||
            machines.get(machineId)?.facts.environmentId === environmentId)
        );
      },
      machineActive: (id) => machines.get(id)?.revokedAt === null,
      scan: scanSecrets,
    });
  const personaNeeds = (person: Person): NeedsItem[] =>
    (personas?.approvals(person.id) ?? []).map(({ id, createdAt }, seq) => ({
      id: "persona-need-" + id.slice(0, 32),
      personaRequestId: id,
      seq,
      kind: "review_question",
      title: "A request needs your decision",
      createdAt,
    }));
  const boardInScope = (p: Person, board: string | undefined) => {
    const scope = roleOf(p).permissions["scope.boards"];
    return !!board && (scope === "all" || (Array.isArray(scope) && scope.includes(board)));
  };
  const boardAllowed = (p: Person, board: string | undefined) => {
    const config = boards.find((entry) => entry.id === board);
    const inScope = boardInScope(p, board);
    if (config?.project) return inScope && config.viewers?.includes(p.login) === true;
    return (
      unrestricted(p) ||
      (inScope &&
        (repoAllowed(p, null) ||
          boardTasks.some((task) => task.board === board && repoAllowed(p, task.projectKey))))
    );
  };
  const taskAllowed = (p: Person, t: BoardTask) =>
    boardAllowed(p, t.board) &&
    (t.projectItem?.draftId !== undefined || repoAllowed(p, t.projectKey));
  const recordAllowed = (p: Person, id: string | null) => {
    const task = boardTasks.find((entry) => entry.id === id);
    return task === undefined ? unrestricted(p) : taskAllowed(p, task);
  };
  const reposFor = (p: Person) =>
    repositories.filter(
      (r) =>
        unrestricted(p) ||
        boardTasks.some((t) => t.projectKey === r.projectKey && taskAllowed(p, t)),
    );
  const peopleAllowed = (p: Person, id: string) =>
    id === p.id || roleOf(p).permissions["scope.people"] === "all" || shared(p.id, id);
  const admitToDefaultChannels = (person: Person) => {
    if (person.removed || person.admission !== "member" || !has(person, "channels.seePublic"))
      return;
    for (const channel of defaultChannels) {
      if (channel.members.has(person.id)) continue;
      if (channel.members.size >= maxMembers) {
        log(
          `Skipped automatic admission to #${channel.name} for ${person.login}: channel is full.`,
        );
        continue;
      }
      channel.members.add(person.id);
    }
  };
  const personFor = (input: PersonInput): Person => {
    const existing = peopleByLogin.get(input.login);
    if (existing && !existing.removed) {
      if (
        input.role &&
        (!roles.has(input.role) ||
          (existing.admission === "outside" && !roles.get(input.role)?.forOutside))
      )
        throw new RelayError("role_not_for_outside", "Choose an eligible role.");
      // Enrolling a second machine preserves the current staff assignment.
      if (input.networkIdentity !== undefined) existing.networkIdentity = input.networkIdentity;
      return existing;
    }
    const person: Person = {
      // A lease seeded for this login before it enrolled already carries an id; keep it.
      id: holderIds.get(input.login) ?? randomId("p"),
      login: input.login,
      ...(input.displayName && { displayName: input.displayName }),
      role:
        input.role ??
        (!templatePack && people.size === 0
          ? "admin"
          : input.admission === "outside"
            ? (options.roles?.outsideDefault ?? "outside")
            : (options.roles?.default ?? (reviewPolicy ? "member" : "staff"))),
      ...(input.repoKeys && { repoKeys: input.repoKeys }),
      admission: input.admission ?? "member",
      ...(input.outsideReason && { outsideReason: input.outsideReason }),
      networkIdentity: input.networkIdentity ?? null,
      removed: false,
    };
    if (!roles.has(person.role) || (person.admission === "outside" && !roleOf(person).forOutside))
      throw new RelayError("role_not_for_outside", "Choose a role allowed for this person.");
    admitToDefaultChannels(person);
    people.set(person.id, person);
    peopleByLogin.set(person.login, person);
    return person;
  };

  const writeEvent = (stream: Stream, event: RelayEvent) => {
    stream.response.write(
      `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`,
    );
  };

  // Resume reaches back over the smaller of the last 1000 events and the retention window (24 hours).
  const pruneEvents = () => {
    const oldestKept = eventClock() - EVENT_RETENTION_MS;
    while (
      events.length > EVENT_LOG_SIZE ||
      (events[0] !== undefined && events[0].at < oldestKept)
    ) {
      events.shift();
    }
  };

  const emit = (
    type: string,
    schema: SchemaName,
    data: unknown,
    personId: string | null,
    machineId?: string,
  ) => {
    const problem = spec.check(schema, data);
    if (problem !== null) throw new Error(`fake relay built an invalid ${type} event: ${problem}`);
    const event: RelayEvent = {
      id: nextEventId++,
      at: eventClock(),
      type,
      data,
      personId,
      ...(machineId && { machineId }),
    };
    events.push(event);
    pruneEvents();
    for (const stream of streams) {
      if (
        (personId === null || stream.personId === personId) &&
        (!machineId || stream.machineId === machineId)
      )
        writeEvent(stream, event);
    }
  };

  const sendOnly = (stream: Stream, type: string, schema: SchemaName, data: unknown) => {
    const problem = spec.check(schema, data);
    if (problem !== null) throw new Error(`fake relay built an invalid ${type} event: ${problem}`);
    writeEvent(stream, {
      id: nextEventId++,
      at: eventClock(),
      type,
      data,
      personId: stream.personId,
    });
  };

  const closeStreams = (match: (stream: Stream) => boolean) => {
    for (const stream of streams) {
      if (match(stream)) {
        streams.delete(stream);
        stream.response.end();
      }
    }
  };

  const revokeMachine = (machine: Machine) => {
    if (!machine.poolHost) pool.retirePersonal("personal-" + machine.id);
    machine.revokedAt = Date.now();
    pool.revokeBookings({ machineId: machine.id });
    closeStreams((stream) => stream.machineId === machine.id);
    refreshAllHeads();
  };

  const isOpen = (pairing: Pairing) =>
    pairing.state === "pending" || pairing.state === "awaiting_approval";

  const expire = (pairing: Pairing, reason: Expiry, at: number) => {
    pairing.state = "expired";
    pairing.reason = reason;
    pairing.expiresAt = at;
  };

  const settleExpiry = (pairing: Pairing) => {
    if (isOpen(pairing) && Date.now() > pairing.expiresAt) {
      expire(
        pairing,
        pairing.state === "pending" ? "code_expired" : "approval_expired",
        pairing.expiresAt,
      );
    }
  };

  const finishApproval = (pairing: Pairing, person: Person) => {
    // One live machine per environment. The same owner enrolling again replaces the old machine.
    for (const machine of machines.values()) {
      if (
        machine.revokedAt !== null ||
        machine.poolHost !== pairing.poolHost ||
        machine.facts.environmentId !== pairing.machine.environmentId
      )
        continue;
      if (machine.personId !== person.id) {
        pairing.state = "refused";
        pairing.reason = "environment_enrolled";
        return;
      }
      revokeMachine(machine);
    }
    const machine: Machine = {
      id: randomId("m"),
      personId: person.id,
      poolHost: pairing.poolHost,
      publicKey: pairing.publicKey,
      tokenHash: null,
      tokenUsed: false,
      enrolledAt: Date.now(),
      facts: pairing.machine,
      sessions: [],
      teamStates: new Map(),
      usage: [],
      lastHeardAt: null,
      counters: [],
      revokedAt: null,
    };
    machines.set(machine.id, machine);
    refreshAllHeads();
    pairing.state = "approved";
    pairing.machineId = machine.id;
  };

  /**
   * Re-issue on poll: until a token is used, every poll after approval mints a fresh one and the one
   * before it stops working. Nothing is minted for a revoked machine or a removed person.
   */
  const reissueToken = (machine: Machine): string | undefined => {
    if (machine.tokenUsed || machine.revokedAt !== null) return undefined;
    if (people.get(machine.personId)?.removed !== false) return undefined;
    const token = `rdt_${NodeCrypto.randomBytes(32).toString("base64url")}`;
    if (machine.tokenHash !== null) machinesByToken.delete(machine.tokenHash);
    machine.tokenHash = hashToken(token);
    machinesByToken.set(machine.tokenHash, machine);
    return token;
  };

  const pairingById = (pairingId: string): Pairing => {
    const pairing = pairings.get(pairingId);
    if (!pairing) throw new RelayError("not_found", "No such pairing.");
    settleExpiry(pairing);
    return pairing;
  };

  const confirmPairing = (pairingId: string, code: string, input: PersonInput): PairingState => {
    const pairing = pairingById(pairingId);
    if (pairing.state !== "pending") return pairing.state;
    if (code !== pairing.code) {
      pairing.wrongCodes += 1;
      if (pairing.wrongCodes >= WRONG_CODES_BEFORE_EXPIRY) {
        expire(pairing, "too_many_attempts", Date.now());
      }
      return pairing.state;
    }
    const isNew =
      !peopleByLogin.get(input.login) || peopleByLogin.get(input.login)?.removed === true;
    const person = personFor(input);
    pairing.personId = person.id;
    if (identityHeader !== undefined && pairing.networkIdentity !== person.networkIdentity) {
      pairing.state = "refused";
      pairing.reason = "network_identity_mismatch";
      return pairing.state;
    }
    if (pairing.poolHost && !has(person, "pool.manage")) {
      pairing.state = "refused";
      pairing.reason = "declined";
      return pairing.state;
    }
    if (input.awaitFounder === true && isNew) {
      pairing.state = "awaiting_approval";
      pairing.expiresAt = Date.now() + AWAITING_APPROVAL_MS;
      return pairing.state;
    }
    finishApproval(pairing, person);
    return pairing.state;
  };

  const approvePairing = (pairingId: string): PairingState => {
    const pairing = pairingById(pairingId);
    const person = pairing.personId ? people.get(pairing.personId) : undefined;
    if (pairing.state === "awaiting_approval" && person) finishApproval(pairing, person);
    return pairing.state;
  };

  const refusePairing = (pairingId: string, reason: Refusal, login?: string): PairingState => {
    const pairing = pairingById(pairingId);
    if (isOpen(pairing)) {
      if (!pairing.poolHost && !pairing.personId && !login)
        throw new RelayError("malformed", "Supply the signed-in login for a refused pairing.");
      if (login) pairing.refusedLogin = login;
      pairing.state = "refused";
      pairing.reason = reason;
    }
    return pairing.state;
  };

  const expirePairing = (pairingId: string): PairingState => {
    const pairing = pairingById(pairingId);
    if (isOpen(pairing)) {
      expire(
        pairing,
        pairing.state === "pending" ? "code_expired" : "approval_expired",
        Date.now(),
      );
    }
    return pairing.state;
  };

  const pairingByCode = (code: string): Pairing => {
    for (const pairing of pairings.values()) if (pairing.code === code) return pairing;
    throw new RelayError("not_found", "No pairing has that confirm code.");
  };

  interface Signed {
    readonly counter: string;
    readonly sentAt: string;
    readonly signature: string;
  }

  const signingHeaders = (request: NodeHttp.IncomingMessage): Signed => {
    const counter = headerValue(request, "X-Banneret-Counter");
    const sentAt = headerValue(request, "X-Banneret-Sent-At");
    const signature = headerValue(request, "X-Banneret-Signature");
    const missing = (header: string) =>
      new RelayError("bad_signature", `${header} is missing or malformed.`, { header });
    if (counter === undefined || !COUNTER_PATTERN.test(counter) || BigInt(counter) > COUNTER_MAX) {
      throw missing("X-Banneret-Counter");
    }
    if (sentAt === undefined || !SENT_AT_PATTERN.test(sentAt) || Number.isNaN(Date.parse(sentAt))) {
      throw missing("X-Banneret-Sent-At");
    }
    if (signature === undefined || !SIGNATURE_PATTERN.test(signature)) {
      throw missing("X-Banneret-Signature");
    }
    return { counter, sentAt, signature };
  };

  const checkSignature = (
    request: NodeHttp.IncomingMessage,
    signed: Signed,
    publicKey: NodeCrypto.KeyObject,
    device: string,
    body: Buffer,
  ) => {
    const parts = {
      method: request.method ?? "GET",
      target: request.url ?? "/",
      device,
      counter: signed.counter,
      sentAt: signed.sentAt,
      body,
    };
    if (!verify(publicKey, parts, signed.signature)) {
      throw new RelayError("signature_invalid", "The request signature does not verify.");
    }
    if (Math.abs(Date.now() - Date.parse(signed.sentAt)) > CLOCK_SKEW_MS) {
      throw new RelayError(
        "clock_skew",
        "X-Banneret-Sent-At is more than 2 minutes from the relay's clock.",
        {
          header: "X-Banneret-Sent-At",
        },
      );
    }
  };

  const enrolmentSignature = (
    request: NodeHttp.IncomingMessage,
    publicKey: NodeCrypto.KeyObject,
    body: Buffer,
  ) => {
    if (
      headerValue(request, "Authorization") !== undefined ||
      headerValue(request, "X-Banneret-Device") !== undefined
    ) {
      throw new RelayError(
        "unauthenticated",
        "Enrolment calls carry no Authorization and no X-Banneret-Device.",
      );
    }
    const signed = signingHeaders(request);
    if (signed.counter !== "0") {
      throw new RelayError("bad_signature", "Enrolment calls use counter 0.", {
        header: "X-Banneret-Counter",
      });
    }
    checkSignature(request, signed, publicKey, "", body);
  };

  interface Caller {
    readonly machine: Machine;
    readonly person: Person;
  }

  const authenticate = (
    request: NodeHttp.IncomingMessage,
    body: Buffer,
    hostCall = false,
  ): Caller => {
    const authorization = headerValue(request, "Authorization");
    const match = authorization === undefined ? null : /^Bearer (\S+)$/.exec(authorization);
    if (!match?.[1]) {
      throw new RelayError("unauthenticated", "A device token is required.", {
        header: "Authorization",
      });
    }
    const machine = machinesByToken.get(hashToken(match[1]));
    if (!machine) throw new RelayError("unauthenticated", "Unknown device token.");
    if (machine.revokedAt !== null)
      throw new RelayError(
        "token_revoked",
        "This machine was revoked; enrol again.",
        people.get(machine.personId)?.outsideReason
          ? { reason: people.get(machine.personId)!.outsideReason }
          : undefined,
      );
    if (machine.poolHost !== hostCall)
      throw new RelayError("forbidden", "Wrong credential for this route.");
    if (hostCall && machine.facts.environmentId.startsWith("personal-")) {
      const parent = machines.get(machine.facts.environmentId.slice("personal-".length));
      if (!parent || parent.revokedAt !== null || parent.personId !== machine.personId)
        throw new RelayError("not_offered", "Personal host is unavailable.");
    }
    const device = headerValue(request, "X-Banneret-Device");
    if (device === undefined || !ID_PATTERN.test(device) || device !== machine.id) {
      throw new RelayError(
        "unauthenticated",
        "X-Banneret-Device does not name this token's machine.",
        {
          header: "X-Banneret-Device",
        },
      );
    }
    const signed = signingHeaders(request);
    checkSignature(request, signed, machine.publicKey, device, body);
    // The window holds the 256 highest counters accepted. Refused: a repeat, or, once the window is full, a
    // counter below its lowest (the 256th highest). Anything else is accepted.
    const counter = BigInt(signed.counter);
    const lowest = machine.counters[0];
    const full = machine.counters.length >= COUNTER_WINDOW;
    if (machine.counters.includes(counter) || (full && lowest !== undefined && counter < lowest)) {
      throw new RelayError("counter_reused", "This request was already received.", {
        header: "X-Banneret-Counter",
      });
    }
    const person = people.get(machine.personId);
    if (person?.admission === "outside" && person.outsideReason) {
      const reason = person.outsideReason;
      throw new RelayError(
        reason === "outside_check_pending" ? "unavailable" : "token_revoked",
        reason === "outside_check_pending"
          ? "Outside access could not be checked."
          : "Outside access ended.",
        { reason },
      );
    }
    if (!person || person.removed)
      throw new RelayError("token_revoked", "This person was removed.");
    if (
      identityHeader !== undefined &&
      headerValue(request, identityHeader) !== person.networkIdentity
    ) {
      throw new RelayError(
        "network_identity_mismatch",
        "The caller's network identity is not the machine owner's.",
      );
    }
    const at = machine.counters.findIndex((value) => value > counter);
    machine.counters.splice(at === -1 ? machine.counters.length : at, 0, counter);
    if (machine.counters.length > COUNTER_WINDOW) machine.counters.shift();
    machine.tokenUsed = true;
    return { machine, person };
  };

  const publicCapabilities = () => ({
    displayName: options.displayName ?? "Example Company",
    iconUrl: null,
    enrolment: { start: "/relay/v1/enroll/start", browser: "/enroll" },
  });

  const machineView = (machine: Machine, viewer: Person) => {
    const owner = people.get(machine.personId);
    const revoked = machine.revokedAt !== null;
    return {
      id: machine.id,
      environmentId: machine.facts.environmentId,
      ownerId: machine.personId,
      ownerLogin: owner?.login ?? "unknown",
      label: machine.facts.label,
      kind: machine.facts.kind,
      ...(machine.facts.poolHostId ? { poolHostId: machine.facts.poolHostId } : {}),
      hostname: machine.facts.hostname,
      os: machine.facts.os,
      hubVersion: machine.facts.hubVersion,
      policyFingerprint: machine.facts.policyFingerprint,
      sandbox: machine.facts.sandbox,
      ...(machine.facts.setup && { setup: machine.facts.setup }),
      enrolledAt: iso(machine.enrolledAt),
      lastHeardAt: machine.lastHeardAt === null ? null : iso(machine.lastHeardAt),
      connected:
        !revoked &&
        machine.lastHeardAt !== null &&
        Date.now() - machine.lastHeardAt <= NOT_HEARD_FROM_MS,
      revocable: !revoked && (machine.personId === viewer.id || has(viewer, "relay.admin")),
      ...(machine.revokedAt === null ? {} : { revokedAt: iso(machine.revokedAt) }),
    };
  };

  const liveMachines = () =>
    [...machines.values()]
      .filter((machine) => !machine.poolHost && machine.revokedAt === null)
      .toSorted(
        (a, b) =>
          (b.lastHeardAt ?? -1) - (a.lastHeardAt ?? -1) ||
          b.enrolledAt - a.enrolledAt ||
          a.id.localeCompare(b.id),
      );

  const visibleToColleagues = (machine: Machine) =>
    !machine.poolHost && machine.revokedAt === null && machine.facts.share === "agents_and_name";

  const visibleMachines = (viewer: Person) => [
    ...liveMachines().filter(
      (m) =>
        m.personId === viewer.id ||
        (has(viewer, "hub.machinesAll") && (has(viewer, "relay.admin") || visibleToColleagues(m))),
    ),
    ...[...machines.values()]
      .filter(
        (machine) =>
          !machine.poolHost &&
          machine.revokedAt !== null &&
          (machine.personId === viewer.id || has(viewer, "relay.admin")),
      )
      .toSorted((a, b) => (b.revokedAt ?? 0) - (a.revokedAt ?? 0) || a.id.localeCompare(b.id)),
  ];

  const notConfigured = (source: string) => ({
    state: "not_measured",
    items: [],
    notMeasured: [{ source, reason: "not_configured", since: iso(startedAt) }],
  });

  const outstanding = (pr: LinkedPr) =>
    pr.state === "open" &&
    pr.approvals !== null &&
    (pr.approvals.have < pr.approvals.required ||
      (pr.approvals.codeOwners.required && !pr.approvals.codeOwners.satisfiedBy?.length) ||
      (pr.approvals.lastPushApproval && !pr.approvals.lastPushSatisfied));
  const candidates = (pr: LinkedPr) =>
    outstanding(pr)
      ? pr.candidates.flatMap((login) => {
          const person = peopleByLogin.get(login);
          return person && !person.removed && person.login !== pr.author
            ? [{ id: person.id, login: person.login }]
            : [];
        })
      : [];
  const approvalNeeds = (viewer: Person) =>
    boardTasks
      .filter((t) => taskAllowed(viewer, t))
      .flatMap((task) =>
        task.prs.flatMap((pr) => {
          if (
            !outstanding(pr) ||
            !pr.approvalOnly ||
            pr.checks === "failing" ||
            pr.checks === "pending"
          )
            return [];
          const author = pr.author === viewer.login;
          if (!author && !candidates(pr).some((p) => p.id === viewer.id)) return [];
          const kind = author ? "waiting_for_approver" : "pr_approval";
          return [
            {
              seq: pr.number,
              id: sha256Hex(Buffer.from(JSON.stringify([kind, task.id, pr.number]))),
              kind,
              title: `#${pr.number} ${task.title}`.slice(0, 300),
              url: prUrl(task, pr.number),
              createdAt: iso(task.openedAt),
            },
          ];
        }),
      );
  const receivesCriticalAlarms = (person: Person) =>
    has(person, "hub.health") &&
    (options.criticalRecipients?.includes(person.id) ?? has(person, "alarms.critical"));
  const personalNeeds = (person: Person) => {
    const critical = receivesCriticalAlarms(person)
      ? activeAlarms().filter((a) => a.severity === "critical")
      : [];
    return byUrgency([
      ...(needs.get(person.id) ?? []).filter(
        (i) => i.kind !== "health" || has(person, "hub.health"),
      ),
      ...workNeeds(person),
      ...chatNeeds(person),
      ...requestNeeds(person),
      ...approvalNeeds(person),
      ...approvalRequestNeeds(person),
      ...personaNeeds(person),
      ...(has(person, "pool.manage") ? pool.needs().map((need, seq) => ({ ...need, seq })) : []),
      ...critical.map((a, seq) => ({
        seq,
        id: sha256Hex(Buffer.from(JSON.stringify([a.sourceId, a.id, a.firedAt]))),
        kind: "health",
        title: a.title,
        createdAt: a.firedAt,
        ...(a.url ? { url: a.url } : {}),
      })),
    ]).map(needsView);
  };

  const approvalViews = () =>
    new Map(
      [...people.values()]
        .filter((person) => !person.removed)
        .map(
          (person) =>
            [
              person,
              JSON.stringify([
                ...approvalNeeds(person),
                ...approvalRequestNeeds(person),
                ...personaNeeds(person),
              ]),
            ] as const,
        ),
    );
  const notifyApprovalChanges = (before: Map<Person, string>) => {
    for (const [person, previous] of before) {
      if (
        previous !==
        JSON.stringify([
          ...approvalNeeds(person),
          ...approvalRequestNeeds(person),
          ...personaNeeds(person),
        ])
      ) {
        emit(
          "needs.changed",
          "NeedsChangedEvent",
          { at: iso(Date.now()), count: personalNeeds(person).length },
          person.id,
        );
      }
    }
  };

  // The needs-you, working, stuck and health blocks of Today for one person. Reads no visit state.
  const todayBlocks = (person: Person) => {
    const now = Date.now();
    const own = personalNeeds(person);
    const working = liveMachines().flatMap((machine) => {
      if (!machine.facts.share || machine.facts.share === "hidden") return [];
      const owner = people.get(machine.personId);
      const heard = machine.lastHeardAt !== null && now - machine.lastHeardAt <= NOT_HEARD_FROM_MS;
      const stateOf = (session: ActivityFact) =>
        machine.teamStates.get(session.sessionId)?.state ?? session.state;
      // README, Working: only agents that are working or waiting on someone; a machine not heard from has none.
      const live = machine.sessions.filter(
        (session) =>
          heard &&
          (stateOf(session) === "working" || stateOf(session) === "waiting") &&
          peopleAllowed(person, machine.personId) &&
          recordAllowed(person, session.taskId ?? taskForBranch(session)?.id ?? null),
      );
      const first = live[0];
      if (!owner || !first) return [];
      const since = machine.teamStates.get(first.sessionId)?.since;
      return [
        {
          person: { id: owner.id, login: owner.login },
          ...(first.branch === undefined ? {} : { branch: first.branch }),
          sessions: live.length,
          state: stateOf(first),
          ...(since === undefined ? {} : { since: iso(since) }),
          deepLink: { environmentId: machine.facts.environmentId, threadId: first.threadId },
        },
      ];
    });
    return {
      needsYou: { state: "ok", ...page(own, 0, TODAY_BLOCK_MAX), notMeasured: [] },
      working: { state: "ok", items: working.slice(0, TODAY_BLOCK_MAX), notMeasured: [] },
      stuck: {
        ...notConfigured("work_tracker"),
        ...(options.stuckFoldSeconds === undefined
          ? {}
          : { foldAfterSeconds: options.stuckFoldSeconds }),
      },
      health:
        sources.size === 0 || !has(person, "hub.health")
          ? undefined
          : {
              state: "ok",
              items: has(person, "health.details")
                ? measurements
                : measurements.filter((item) => item.state !== "not_measured"),
              alarms: alarmViews(),
              notMeasured: [],
            },
    };
  };

  // README, Shipped: one item per merged pull request since the last visit (all of them before a first visit),
  // newest first. Each carries its own `pr` and the task's `ref`, so a client never joins Shipped to the board.
  const shippedBlock = (person: Person, since: number | null) => {
    const items = boardTasks
      .flatMap((task, index) =>
        task.prs.flatMap((pr) =>
          !taskAllowed(person, task) ||
          pr.mergedAt === null ||
          (since !== null && pr.mergedAt <= since)
            ? []
            : [{ task, index, pr, mergedAt: pr.mergedAt }],
        ),
      )
      .toSorted((a, b) => b.mergedAt - a.mergedAt)
      .slice(0, TODAY_BLOCK_MAX)
      .map(({ task, index, pr, mergedAt }) => {
        const ref = taskRefView(task, index).ref;
        return {
          task: { id: task.id, title: task.title, url: ref.url },
          pr: { number: pr.number, url: prUrl(task, pr.number), repo: ref.scope },
          ref,
          summary: `${task.title} merged.`.slice(0, 300),
          mergedAt: iso(mergedAt),
          live: "no_deploy",
        };
      });
    return { state: "ok", items, notMeasured: [] };
  };

  const today = (caller: Caller, since: number | null) => {
    const now = Date.now();
    const blocks = todayBlocks(caller.person);
    return {
      generatedAt: iso(now),
      needsYou: blocks.needsYou,
      shipped: boardSeeded ? shippedBlock(caller.person, since) : notConfigured("work_tracker"),
      working: blocks.working,
      stuck: blocks.stuck,
      health: blocks.health,
    };
  };

  // Board and leases (README, Board and leases). State is computed from the lease age on every read.
  const leaseState = (task: BoardTask, now: number): string => {
    if (task.forcedLeaseState !== null) return task.forcedLeaseState;
    const age = now - task.lastSignalAt;
    return age >= leaseExpiryMs ? "expired" : age >= leaseStaleMs ? "stale" : "active";
  };

  const personRefFor = (login: string): PersonView => {
    const known = peopleByLogin.get(login);
    const id =
      known?.id ??
      holderIds.get(login) ??
      (() => {
        const created = randomId("p");
        holderIds.set(login, created);
        return created;
      })();
    return { id, login };
  };

  const taskRefView = (
    task: {
      readonly id: string;
      readonly title: string;
      readonly openedAt: number;
      readonly closedAt: number | null;
      readonly repository?: string;
      readonly board?: string;
      readonly projectItem?: BanneretProjectItem;
    },
    index: number,
  ) => {
    const project = boards.find(({ id }) => id === task.board)?.project;
    const draft = project && task.projectItem?.draftId ? task.projectItem : undefined;
    const repository = task.repository ?? "example-org/example-app";
    return {
      id: task.id,
      title: task.title,
      ref:
        draft && project
          ? {
              tracker: "github",
              host: project.host,
              scope: project.id,
              key: draft.id,
              url: `urn:banneret:project:${encodeURIComponent(project.id)}:${encodeURIComponent(draft.id)}`,
            }
          : {
              tracker: "github",
              host: project?.host ?? "github.com",
              scope: repository,
              key: String(index + 1),
              url: `https://${project?.host ?? "github.com"}/${repository}/issues/${index + 1}`,
            },
      openedAt: iso(task.openedAt),
      closedAt: task.closedAt === null ? null : iso(task.closedAt),
    };
  };
  const prUrl = (task: BoardTask, number: number) => {
    const host = boards.find(({ id }) => id === task.board)?.project?.host ?? "github.com";
    return `https://${host}/${task.repository ?? "example-org/example-app"}/pull/${number}`;
  };

  const approvalTask = ({ taskId, projectKey }: ApprovalRequestInput) =>
    boardTasks.find((task) => task.id === taskId && task.projectKey === projectKey);
  const approvalTaskUrl = (task: BoardTask) =>
    task.taskUrl ?? taskRefView(task, boardTasks.indexOf(task)).ref.url;
  const approvalChange = (task: BoardTask, url: string) =>
    task.prs.find((change) => change.state === "open" && prUrl(task, change.number) === url);
  const canSeeApproval = (viewer: Person, record: StoredApproval) => {
    const task = approvalTask(record);
    return !viewer.removed && approvalTypes.has(record.type) && !!task && taskAllowed(viewer, task);
  };
  const canApproveRequest = (viewer: Person, record: StoredApproval) =>
    canSeeApproval(viewer, record) && has(viewer, approvalTypes.get(record.type)!.permission);

  const settleApprovals = () => {
    if (personas) {
      for (const task of boardTasks) {
        const host = boards.find(({ id }) => id === task.board)?.project?.host ?? "github.com";
        const repository = (
          host +
          "/" +
          (task.repository ?? "example-org/example-app")
        ).toLowerCase();
        for (const { number, headSha } of task.prs) {
          if (headSha) personas.observeHead(repository, number, headSha.toLowerCase());
        }
      }
    }
    for (const [id, record] of approvalRecords) {
      if (record.staleAt || record.decision?.outcome === "declined" || boardPartial) continue;
      const task = approvalTask(record);
      const change = task && approvalChange(task, record.changeUrl);
      const decider = record.decision && people.get(record.decision.decider.id);
      if (
        change?.headSha !== record.head ||
        (task && approvalTaskUrl(task) !== record.taskUrl) ||
        (record.decision && (!decider || !canApproveRequest(decider, record)))
      )
        approvalRecords.set(id, { ...record, staleAt: iso(Date.now()) });
    }
  };

  function approvalRequestNeeds(person: Person): NeedsItem[] {
    return [...approvalRecords.values()].flatMap((record, seq) =>
      (!record.decision || record.staleAt) && canApproveRequest(person, record)
        ? [
            {
              seq,
              id: record.id,
              kind: APPROVAL_REQUEST_NEEDS_KIND,
              title: APPROVAL_REQUEST_NEEDS_TITLE,
              createdAt: record.createdAt,
            },
          ]
        : [],
    );
  }

  const approvalView = (person: Person, record: StoredApproval): ApprovalRequest => {
    const type = approvalTypes.get(record.type)!;
    return {
      ...record,
      typeTitle: type.title,
      handling: type.handling,
      ...(type.handling === "persona" &&
        type.persona && {
          persona: type.persona,
          ...(type.nextStep && { nextStep: type.nextStep }),
        }),
      canDecide: !record.decision && !record.staleAt && canApproveRequest(person, record),
    };
  };

  // No board card: the task comes from the plan ref. The id is derived from the ref, so it is stable and opaque.
  // The fake cannot read an issue, so the title is the plan item's title, the issue counts as opened when the fake
  // started, and it is open.
  const refOnlyTask = (ref: NonNullable<StagePlan["items"][number]["task"]>, title: string) => ({
    id: `ref_${sha256Hex(Buffer.from(JSON.stringify([ref.tracker, ref.host, ref.scope, ref.key]))).slice(0, 24)}`,
    title,
    ref: {
      tracker: ref.tracker,
      host: ref.host,
      scope: ref.scope,
      key: ref.key,
      url: `https://${ref.host}/${ref.scope}/issues/${ref.key}`,
    },
    openedAt: iso(startedAt),
    closedAt: null,
  });

  const foldTracker = (
    tracker: TrackerIssue,
    now: number,
    onTransition?: Parameters<typeof foldLease>[1],
  ): LeaseFoldResult =>
    foldLease(
      {
        comments: tracker.comments,
        assignees: tracker.assignees,
        labels: tracker.labels,
        founders: [...peopleByLogin.values()]
          .filter((person) => !person.removed && has(person, "leases.releaseOthers"))
          .map((person) => person.login),
        now: iso(now),
        ...(takeoverPolicy && { leaseTakeover: takeoverPolicy }),
      },
      onTransition,
    );

  // The lease a card shows. A tracker-backed task folds its comments; `active` then ages from the holder's latest
  // comment or heartbeat, while `conflict` and `incomplete` never age.
  const leaseOf = (task: BoardTask, now: number) => {
    if (task.tracker === null) {
      return task.holder === null
        ? undefined
        : {
            holder: task.holder,
            claim: task.holder.login + "/private",
            state: leaseState(task, now),
            since: iso(task.since),
            lastSignalAt: iso(task.lastSignalAt),
            staleAt: iso(task.lastSignalAt + leaseStaleMs),
            expiresAt: iso(task.lastSignalAt + leaseExpiryMs),
          };
    }
    const result = foldTracker(task.tracker, now);
    const folded = result.lease;
    if (folded === null) return undefined;
    const holder = folded.holder;
    const claim = task.tracker.comments.find(
      (c) =>
        c.author?.toLowerCase() === holder.toLowerCase() &&
        c.createdAt === folded.since &&
        c.updatedAt === c.createdAt,
    );
    const line = claim && parseLeaseLine(claim.body);
    const agent = result.timing?.agent ?? (line?.kind === "claim" ? line.agent : undefined);
    const suffix = takeoverPolicy ? agent?.replace(/^person-/, "") : agent;
    const named =
      suffix &&
      liveMachines().some(
        (m) =>
          m.personId === peopleByLogin.get(holder)?.id &&
          m.facts.share === "agents_and_name" &&
          (m.id === suffix || m.facts.label.replace(/[^A-Za-z0-9._-]+/g, "-") === suffix),
      );
    const latestComment = task.tracker.comments
      .filter(
        (comment) =>
          comment.author !== null && comment.author.toLowerCase() === holder.toLowerCase(),
      )
      .reduce((latest, comment) => Math.max(latest, Date.parse(comment.createdAt)), 0);
    const since = folded.since === null ? task.since : Date.parse(folded.since);
    const lastSignalAt = Math.max(latestComment, task.lastSignalAt, since);
    if (takeoverPolicy) {
      const timing = result.timing;
      const signal =
        timing?.kind === "agent"
          ? Math.max(timing.lastSignalAt, task.lastSignalAt)
          : (timing?.lastSignalAt ?? since);
      const deadlines = timing && clock?.(timing.kind, signal);
      return {
        holder: personRefFor(holder),
        claim: holder + "/" + (named ? suffix : "private"),
        state:
          folded.state === "active" || folded.state === "stale" || folded.state === "expired"
            ? clockState(now, deadlines)
            : folded.state,
        since: iso(since),
        lastSignalAt: iso(signal),
        staleAt: deadlines ? iso(deadlines.staleAt) : null,
        expiresAt: deadlines ? iso(deadlines.expiresAt) : null,
        ...(result.takeover && { takeover: result.takeover }),
      };
    }
    const age = now - lastSignalAt;
    return {
      holder: personRefFor(holder),
      claim: holder + "/" + (named ? suffix : "private"),
      state:
        folded.state !== "active"
          ? folded.state
          : age >= leaseExpiryMs
            ? "expired"
            : age >= leaseStaleMs
              ? "stale"
              : "active",
      since: iso(since),
      lastSignalAt: iso(lastSignalAt),
      staleAt: iso(lastSignalAt + leaseStaleMs),
      expiresAt: iso(lastSignalAt + leaseExpiryMs),
    };
  };

  const lastReleaseOf = (task: BoardTask, now: number) => {
    if (task.tracker === null) return undefined;
    const last = foldTracker(task.tracker, now).lastRelease;
    return last === null ? undefined : { ...last, by: personRefFor(last.by) };
  };

  // README, "Free and Taken": the tracker's assignees, or the seeded holder for a task without
  // tracker fields (a take assigns the taker).
  const assigneesOf = (task: BoardTask) =>
    task.tracker !== null
      ? task.tracker.assignees.map(personRefFor)
      : task.holder === null
        ? []
        : [task.holder];

  const cardView = (task: BoardTask, index: number, now: number, viewer?: Person) => {
    const lease = leaseOf(task, now);
    const lastRelease = lastReleaseOf(task, now);
    // A held task that is not active is in Stuck, never Free; a held task never sits in Free.
    const held = lease !== undefined;
    const column =
      held && lease.state !== "active" && lease.state !== "paused"
        ? "stuck"
        : task.column === "free" &&
            (held || (task.tracker !== null && task.tracker.assignees.length > 0))
          ? "taken"
          : task.column;
    const status = held && lease.state === "conflict" ? "needs_you" : task.status;
    const statusWhy =
      held && lease.state === "conflict"
        ? "Two people claim this task."
        : held && lease.state === "incomplete"
          ? `A take or release by ${lease.holder.login} did not finish on the tracker.`
          : held && (lease.state === "stale" || lease.state === "expired")
            ? `${lease.holder.login} has been quiet, so the claim is ${lease.state}.`
            : (STATUS_WHY[status] ?? STATUS_WHY.planned ?? "");
    return {
      task: taskRefView(task, index),
      kind: task.projectItem?.draftId === undefined ? "issue" : "draft",
      ...(task.projectItem && { projectItem: task.projectItem }),
      column,
      status,
      statusWhy,
      ...(lease === undefined ? {} : { lease }),
      ...(lastRelease === undefined ? {} : { lastRelease }),
      assignees: assigneesOf(task),
      prs: task.prs.map((pr) => {
        const canApprove = candidates(pr);
        return {
          number: pr.number,
          url: prUrl(task, pr.number),
          state: pr.state,
          ...(pr.headSha && { headSha: pr.headSha }),
          baseBranch: pr.baseBranch,
          approvals: pr.approvals,
          canApprove: canApprove.map((p) =>
            !viewer || peopleAllowed(viewer, p.id) ? p : { login: p.login },
          ),
          youCanApprove: canApprove.some((p) => p.id === viewer?.id),
          ...(pr.checks === null ? {} : { checks: { state: pr.checks } }),
        };
      }),
      restsOn: viewer ? task.restsOn.filter((id) => recordAllowed(viewer, id)) : task.restsOn,
    };
  };

  // One file per board and the index with each board's counts, after every column rule. Task ids and keys stay
  // relay-wide: a card's index is its place in the whole seed, whichever board shows it.
  const boardFiles = (viewer: Person) => {
    const now = Date.now();
    return boards
      .filter((board) => boardAllowed(viewer, board.id))
      .map((config) => {
        const mode = config.mode ?? "dev";
        const columns =
          mode === "status"
            ? config.project!.statusOptions.map(({ id, title }) => ({ id, title }))
            : BOARD_COLUMNS;
        const own = boardTasks.flatMap((task, index) => {
          if (task.board !== config.id || !taskAllowed(viewer, task)) return [];
          const card = cardView(task, index, now, viewer);
          return [
            {
              ...card,
              column: mode === "status" ? (card.projectItem?.status ?? "no_status") : card.column,
            },
          ];
        });
        const counts: Record<string, number> = Object.fromEntries(columns.map(({ id }) => [id, 0]));
        for (const card of own) counts[card.column] = (counts[card.column] ?? 0) + 1;
        const project = config.project;
        const target = project?.conversionTarget;
        const targetVisible =
          project && target && repoAllowed(viewer, repositoryKey(target.repository, project.host));
        const { conversionTarget: _target, ...details } = project ?? {};
        return {
          entry: {
            id: config.id,
            title: config.title,
            mode,
            source: { kind: project ? "project" : "filter" },
            counts,
          },
          file: {
            state: "ok",
            notMeasured: [],
            columns,
            cards: own,
            ...(project && {
              project: { ...details, ...(targetVisible && { conversionTarget: target }) },
            }),
          },
        };
      });
  };

  const repositoryKey = (repository: string, host = "github.com") =>
    `sha256:${NodeCrypto.createHash("sha256").update(`${host}/${repository}`.toLowerCase()).digest("hex")}`;

  // README, Map and the stage plan.
  const unblocked = (status: string, merged: boolean) =>
    status === "blocked" ? (merged ? "built" : "planned") : status;

  const mapFiles = (viewer: Person): ReadonlyArray<readonly [string, SchemaName, unknown]> => {
    const sources = new Map(
      multiplePlans === null
        ? stagePlan === null
          ? []
          : [["", stagePlan] as const]
        : multiplePlans.map(({ id, source }) => [id, source] as const),
    );
    if (sources.size === 0 && multiplePlans === null) return [];

    const showAll = unrestricted(viewer);
    const visiblePlans = multiplePlans?.filter(({ location }) => {
      if (showAll) return true;
      if (location.source === "file") return false;
      const key = repositoryKey(location.repo);
      if (roleOf(viewer).permissions["scope.boards"] === "all" && viewer.repoKeys) {
        return viewer.repoKeys.includes(key) || viewer.repoKeys.includes(location.repo);
      }
      return boardTasks.some(
        (task) =>
          (task.projectKey === key || task.projectKey === location.repo) &&
          taskAllowed(viewer, task),
      );
    });
    const visibleIds = new Set(visiblePlans?.map(({ id }) => id) ?? [""]);

    const graph = mapGraph(
      new Map([...sources].map(([id, source]) => [id, source.kind === "ok" ? source.plan : null])),
    );
    const now = Date.now();
    const refKey = (ref: NonNullable<PlanItem["task"]>) =>
      JSON.stringify([ref.tracker, ref.host, ref.scope, ref.key]);
    const cards = new Map<string, ReturnType<typeof cardView>>();
    for (const [index, task] of boardTasks.entries()) {
      if (!taskAllowed(viewer, task)) continue;
      const view = cardView(task, index, now);
      const ref = view.task.ref;
      const key = refKey({ ...ref, host: ref.host ?? "" });
      if (!cards.has(key)) cards.set(key, view);
    }
    const findCard = (item: PlanItem): ReturnType<typeof cardView> | undefined =>
      item.task === undefined ? undefined : cards.get(refKey(item.task));
    const ownOf = (status: string) => ({
      status,
      statusWhy: STATUS_WHY[status] ?? STATUS_WHY.planned ?? "",
    });
    const resolve = resolveMapStatuses(graph.order, (planId, item) => {
      if (!visibleIds.has(planId)) return undefined;
      const card = findCard(item);
      if (card !== undefined) {
        return card.status === "blocked"
          ? ownOf(
              unblocked(
                card.status,
                card.prs.some((pr) => pr.state === "merged"),
              ),
            )
          : { status: card.status, statusWhy: card.statusWhy };
      }
      if (!showAll) return undefined;
      if (item.task !== undefined)
        return { status: "planned", statusWhy: "The tracker issue is not on the board yet." };
      const source = sources.get(planId);
      return ownOf(
        unblocked(
          source?.kind === "ok" ? (source.statuses.get(item.id) ?? "planned") : "planned",
          false,
        ),
      );
    });

    const fileFor = (id: string, source: StagePlanSource) => {
      const badLink = graph.malformed.get(id);
      if (source.kind === "broken" || badLink !== undefined) {
        const reason = source.kind === "broken" ? source.reason : "malformed";
        const detail = source.kind === "broken" ? source.detail : (badLink ?? "");
        return {
          state: "not_measured",
          notMeasured: [
            {
              source: "stage_plan",
              reason,
              since: iso(source.kind === "broken" ? source.since : plansSince),
              detail:
                showAll || reason === "unreachable"
                  ? detail.slice(0, 240)
                  : "The stage plan breaks a rule.",
            },
          ],
          stages: [],
          items: [],
          counters: { byStatus: {}, byStage: {} },
        };
      }
      const { plan } = source;
      const stages = plan.stages.toSorted((a, b) => a.order - b.order);
      const stageRank = new Map(stages.map((stage, index) => [stage.id, index]));
      const items = plan.items
        .toSorted((a, b) => (stageRank.get(a.stageId) ?? 0) - (stageRank.get(b.stageId) ?? 0))
        .flatMap((item) => {
          const resolved = resolve(id, item.id);
          if (resolved === undefined) return [];
          const { status, statusWhy, restsOn, blockedBy } = resolved;
          return [
            {
              id: item.id,
              stageId: item.stageId,
              title: item.title,
              status,
              statusWhy,
              ...(item.task === undefined
                ? {}
                : { task: findCard(item)?.task ?? refOnlyTask(item.task, item.title) }),
              restsOn,
              blockedBy,
            },
          ];
        });
      const byStatus: Record<string, number> = Object.create(null);
      const byStage: Record<string, Record<string, number>> = Object.fromEntries(
        stages.map((stage) => [stage.id, Object.create(null)]),
      );
      for (const item of items) {
        byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
        const stage = byStage[item.stageId]!;
        stage[item.status] = (stage[item.status] ?? 0) + 1;
      }
      const partial = [
        ...(source.partial
          ? [{ source: "tracker_issues", reason: "unreachable", since: iso(plansSince) }]
          : []),
        ...(graph.partial.has(id)
          ? [{ source: "stage_plan", reason: "unreachable", since: iso(plansSince) }]
          : []),
      ];
      return {
        state: partial.length > 0 ? "partial" : "ok",
        notMeasured: partial,
        stages,
        items,
        counters: { byStatus, byStage },
      };
    };
    return [
      ...(visiblePlans === undefined
        ? []
        : [
            [
              "maps",
              "SnapshotMaps",
              { maps: visiblePlans.map(({ id, title, location }) => ({ id, title, location })) },
            ] as const,
          ]),
      ...[...sources].flatMap(([id, source]) =>
        visibleIds.has(id)
          ? [[id ? `map.${id}` : "map", "SnapshotMap", fileFor(id, source)] as const]
          : [],
      ),
    ];
  };

  // TaskRead omits the project item, which belongs to the project board card.
  const taskView = (task: BoardTask, index: number, viewer: Person) => {
    const { projectItem: _projectItem, ...card } = cardView(task, index, Date.now(), viewer);
    return {
      ...card,
      ...(task.preview === null ? {} : { preview: task.preview }),
      ...(task.checked === null
        ? {}
        : {
            checked: {
              by: task.checked.by,
              at: iso(task.checked.at),
              valid: task.checked.valid,
              ...(task.checked.ignoredReason === undefined
                ? {}
                : { ignoredReason: task.checked.ignoredReason }),
            },
          }),
    };
  };

  // README, Feed and graveyard. Entries are stored newest first and paged by offset, like the other lists.
  const historyScope = (task: BoardTask): HistoryScope | undefined => {
    const board = boards.find(({ id }) => id === task.board);
    return (
      board && {
        board,
        projectKey: task.projectKey,
        draft: task.projectItem?.draftId !== undefined,
      }
    );
  };
  const historyAllowed = (viewer: Person, scope: HistoryScope | null | undefined) => {
    if (scope === null) return unrestricted(viewer);
    if (!scope || !boardInScope(viewer, scope.board.id)) return false;
    const current = boards.find(({ id }) => id === scope.board.id);
    if (!current || (current.project && !current.viewers?.includes(viewer.login))) return false;
    const project = scope.board.project;
    if (
      project &&
      (current.project?.id !== project.id ||
        current.project.host.toLowerCase() !== project.host.toLowerCase() ||
        !scope.board.viewers?.includes(viewer.login))
    )
      return false;
    return scope.draft || repoAllowed(viewer, scope.projectKey);
  };
  const feedEntryView = (record: FeedRecord) => ({
    id: record.id,
    type: record.type,
    at: iso(record.at),
    ...(record.author === null ? {} : { author: record.author }),
    importance: record.importance,
    summary: record.summary,
    ...(record.task === null ? {} : { link: record.task.ref.url, task: record.task }),
    ...(record.status === null ? {} : { status: record.status }),
    ...record.release,
  });
  const graveyardEntryView = (record: GraveyardRecord) => ({
    task: record.task,
    cause: record.cause,
    ruledAt: iso(record.ruledAt),
    ...(record.by === null ? {} : { by: record.by }),
    link: record.task.ref.url,
  });
  const SNAPSHOT_FEED_MAX = 100;
  const feedFile = (viewer: Person) =>
    page(
      feedRecords.filter((r) => historyAllowed(viewer, r.scope)).map(feedEntryView),
      0,
      SNAPSHOT_FEED_MAX,
    );
  const graveyardFile = (viewer: Person) =>
    page(
      graveyardRecords.filter((r) => historyAllowed(viewer, r.scope)).map(graveyardEntryView),
      0,
      SNAPSHOT_FEED_MAX,
    );
  const entriesPage = <T>(p: { items: T[]; nextCursor: string | null }) => ({
    entries: p.items,
    nextCursor: p.nextCursor,
  });
  // The board task a fact without a taskId works on, by its branch and projectKey, as for lease heartbeats.
  const taskForBranch = (fact: ActivityFact) =>
    fact.branch === undefined
      ? undefined
      : boardTasks.find(
          (task) =>
            task.branch === fact.branch &&
            (task.projectKey === null || task.projectKey === fact.projectKey),
        );

  const presence = new Map<string, TeamPresenceValues>();
  const meetings = new Map<string, string>();
  const scopedPresence = (viewer: Person, personId: string): TeamPresenceValues => {
    const { seatBoard, ...state } = presence.get(personId) ?? {};
    return { ...state, ...(seatBoard && boardAllowed(viewer, seatBoard) && { seatBoard }) };
  };
  const teamPeople = (viewer: Person) =>
    [...people.values()]
      .filter((p) => !p.removed && peopleAllowed(viewer, p.id))
      .sort((a, b) => a.login.localeCompare(b.login))
      .map((p) => ({
        ...account(p),
        ...(p.displayName && { displayName: p.displayName }),
        ...scopedPresence(viewer, p.id),
      }));

  const fixtureSessions: {
    board: string;
    heardAt: number;
    session: { id: string; personId: string; provider: string; state: string; since: string };
  }[] = [];
  const teamSessions = (viewer: Person) => {
    const now = Date.now();
    const rows = liveMachines()
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .flatMap((machine) => {
        const heardAt = machine.lastHeardAt;
        if (
          !machine.facts.share ||
          machine.facts.share === "hidden" ||
          heardAt === null ||
          now - heardAt > TEAM_FORGET_MS
        )
          return [];
        return machine.sessions.flatMap((fact) => {
          const team = machine.teamStates.get(fact.sessionId);
          if (!team || (team.state === "stopped" && now - team.since >= 3600000)) return [];
          const stale = team.state !== "stopped" && now - heardAt > NOT_HEARD_FROM_MS;
          const task = fact.taskId
            ? boardTasks.find(({ id }) => id === fact.taskId)
            : taskForBranch(fact);
          // A named task must resolve before its visibility can be checked.
          if ((fact.taskId && !task) || (task && !taskAllowed(viewer, task))) return [];
          const board = task?.board;
          const handle = [...handles.values()].find(
            (h) => h.view.machine.id === machine.id && h.threadRef === fact.threadId,
          );
          return [
            {
              board,
              heardAt,
              session: {
                id: fact.sessionId,
                personId: machine.personId,
                provider: fact.provider,
                ...(handle && { handle: label(handle.view) }),
                ...(task && { taskId: task.id }),
                ...(fact.parentSessionId && { parentId: fact.parentSessionId }),
                ...(machine.facts.share === "agents_and_name" && { machineId: machine.id }),
                state: stale ? "not_heard_from" : team.state,
                ...(team.state === "stopped" &&
                  machine.facts.shareUsage &&
                  fact.stopReason && {
                    stopReason:
                      fact.stopReason === "error"
                        ? "failed"
                        : fact.stopReason === "killed"
                          ? "interrupted"
                          : fact.stopReason,
                  }),
                ...(!stale && team.state === "waiting" && { waiting: fact.waiting }),
                since: iso(stale ? heardAt : team.since),
              },
            },
          ];
        });
      });
    rows.push(...fixtureSessions);
    const scoped = rows.filter(
      (r) =>
        peopleAllowed(viewer, r.session.personId) &&
        (r.board === undefined || boardAllowed(viewer, r.board)),
    );
    const visibleIds = new Map(
      [...Map.groupBy(scoped, (r) => r.session.personId)].map(([id, owned]) => [
        id,
        new Set(owned.map((r) => r.session.id)),
      ]),
    );
    for (const { session } of rows) {
      if (
        session.parentId === session.id ||
        !visibleIds.get(session.personId)?.has(session.parentId ?? "")
      )
        delete session.parentId;
    }
    return scoped;
  };

  /** The chat handle of a person's main orchestrator, when this caller's message would wake it now. */
  const wakeableMain = (caller: Person, ownerId: string): string | undefined => {
    const main = designations.get(ownerId)?.get("main");
    const found =
      main &&
      [...handles].find(
        ([, h]) =>
          h.view.owner.id === ownerId &&
          h.view.machine.id === main.machineId &&
          h.threadRef === main.threadId,
      );
    if (!found || held(ownerId)) return undefined;
    const [id, { view }] = found;
    if (view.wake === "nobody") return undefined;
    if (!dmAllowed(caller, new Set([caller.id, id]))) return undefined;
    if (caller.id === ownerId) return id;
    return view.wake === "everyone" &&
      (reviewPolicy || caller.admission !== "outside") &&
      has(caller, "agents.wakeOthers")
      ? id
      : undefined;
  };

  /**
   * The highest percentage per provider window across the machines a person shares usage from, past
   * resets left out.
   */
  const personUsage = (personId: string): UsageFact[] => {
    const now = Date.now();
    const highest = new Map<string, UsageFact>();
    for (const machine of liveMachines()) {
      if (
        machine.personId !== personId ||
        !machine.facts.share ||
        machine.facts.share === "hidden" ||
        !machine.facts.shareUsage ||
        machine.lastHeardAt === null ||
        now - machine.lastHeardAt > TEAM_FORGET_MS
      )
        continue;
      for (const fact of machine.usage) {
        if (fact.resetsAt !== null && Date.parse(fact.resetsAt) <= now) continue;
        const key = `${fact.provider} ${fact.window}`;
        if (fact.usedPercent > (highest.get(key)?.usedPercent ?? -1)) highest.set(key, fact);
      }
    }
    return [...highest]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, fact]) => fact)
      .slice(0, 32);
  };

  const teamPage = <K extends string, T>(
    key: K,
    rows: readonly T[],
    offset: number,
    limit: number,
    bytes: number,
  ) => {
    const page = boundedPage(rows, offset, limit, bytes, (items, nextCursor) => ({
      [key]: items,
      nextCursor,
    }));
    return { [key]: page.items, nextCursor: page.nextCursor };
  };

  const teamSummary = (
    viewer: Person,
    staff: ReturnType<typeof teamPeople>,
    rows: ReturnType<typeof teamSessions>,
  ) => {
    const owners = Map.groupBy(rows, (row) => row.session.personId);
    const desks = new Map(boards.map((b) => [b.id, new Set<string>()]));
    const active = new Map(boards.map((b) => [b.id, new Set<string>()]));
    const counts = new Map(boards.map((b) => [b.id, emptyCounts()]));
    const hallway = emptyCounts();
    for (const task of boardTasks) {
      const holder = leaseOf(task, Date.now())?.holder;
      if (holder && peopleAllowed(viewer, holder.id) && taskAllowed(viewer, task))
        desks.get(task.board)?.add(holder.id);
    }
    const agents = [...owners]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([personId, owned]) => {
        const boardFor = new Map(owned.map((r) => [r.session.id, r.board]));
        const waiting = new Map<string, number>();
        for (const row of owned) {
          if (!row.board) continue;
          desks.get(row.board)?.add(personId);
          if (row.session.state !== "stopped") active.get(row.board)?.add(personId);
          waiting.set(row.board, 0);
        }
        const total = emptyCounts();
        for (const { session, state } of leadSessions(owned.map((r) => r.session))) {
          total[state]++;
          const board = boardFor.get(session.id);
          const roomCounts = board ? counts.get(board)! : hallway;
          roomCounts[state]++;
          if (board && state === "waiting") waiting.set(board, (waiting.get(board) ?? 0) + 1);
        }
        return {
          personId,
          counts: total,
          rooms: boards
            .filter((b) => waiting.has(b.id))
            .map((b) => ({ board: b.id, waiting: waiting.get(b.id)! })),
        };
      });
    for (const p of staff) {
      if (p.presence !== "available" && p.presence !== "focusing") continue;
      const seat =
        p.seatBoard && desks.get(p.seatBoard)?.has(p.id)
          ? p.seatBoard
          : boards.find((b) => desks.get(b.id)?.has(p.id))?.id;
      if (seat) active.get(seat)?.add(p.id);
    }
    const rooms = boards
      .filter((b) => boardAllowed(viewer, b.id))
      .map((b) => ({
        board: b.id,
        counts: counts.get(b.id)!,
        desks: desks.get(b.id)!.size,
        active: active.get(b.id)!.size,
        ...(meetings.has(b.id) && { meetingUrl: meetings.get(b.id) }),
      }));
    return {
      rooms,
      hallway: { counts: hallway },
      agents,
      office: meetings.has("") ? { meetingUrl: meetings.get("") } : {},
      people: { total: staff.length },
    };
  };
  const teamFiles = (viewer: Person): ReadonlyArray<readonly [string, SchemaName, unknown]> => {
    if (!has(viewer, "hub.team")) return [];
    const staff = teamPeople(viewer);
    const rows = teamSessions(viewer);
    const { agents, ...summary } = teamSummary(viewer, staff, rows);
    const first = boundedPage(agents, 0, agents.length, 65536, (items, nextCursor) => ({
      ...summary,
      agents: items,
      agentsNextCursor: nextCursor,
    }));
    const roomFile = (board?: string) =>
      teamPage(
        "sessions",
        rows.filter((r) => r.board === board).map((r) => r.session),
        0,
        TEAM_SESSIONS_MAX,
        96 * 1024,
      );
    return [
      [
        "team",
        "SnapshotTeam",
        { ...summary, agents: first.items, agentsNextCursor: first.nextCursor },
      ],
      [
        "team.people",
        "SnapshotTeamPeople",
        teamPage("people", staff, 0, TEAM_PEOPLE_MAX, 160 * 1024),
      ],
      ["team.hallway", "SnapshotTeamRoom", roomFile()],
      ...boards
        .filter((b) => boardAllowed(viewer, b.id))
        .map((b) => [`team.room.${b.id}`, "SnapshotTeamRoom", roomFile(b.id)] as const),
    ];
  };

  // Snapshot (README, Snapshot). A head is rebuilt on every change and on every read, so a served head is always
  // current. Files are content-addressed and shared, but a read checks the caller's own retained heads.
  const buildSnapshotFiles = (
    person: Person,
    sharedTeam = teamFiles(person),
  ): Record<string, string> => {
    const blocks = todayBlocks(person);
    const machineList = liveMachines()
      .filter(
        (machine) =>
          (machine.personId === person.id || has(person, "hub.machinesAll")) &&
          machine.facts.share === "agents_and_name",
      )
      .map((machine) => machineView(machine, person));
    const entries: ReadonlyArray<readonly [string, SchemaName, unknown]> = [
      ["needs", "SnapshotNeeds", blocks.needsYou],
      ...(blocks.health ? [["health", "HealthBlock", blocks.health] as const] : []),
      ["work", "SnapshotWork", { working: blocks.working, stuck: blocks.stuck }],
      [
        "machines",
        "SnapshotMachines",
        {
          items: machineList.slice(0, SNAPSHOT_MACHINES_MAX),
          truncated: machineList.length > SNAPSHOT_MACHINES_MAX,
        },
      ],
      [
        "repositories",
        "SnapshotRepositories",
        {
          items: reposFor(person).slice(0, SNAPSHOT_REPOSITORIES_MAX),
          truncated: reposFor(person).length > SNAPSHOT_REPOSITORIES_MAX,
        },
      ],
      ...(() => {
        const files = boardFiles(person);
        return [
          ["boards", "SnapshotBoards", { boards: files.map((board) => board.entry) }],
          ...files.map(
            (board) => [`board.${board.entry.id}`, "SnapshotBoard", board.file] as const,
          ),
        ] as ReadonlyArray<readonly [string, SchemaName, unknown]>;
      })(),
      ...mapFiles(person),
      ["feed", "FeedPage", entriesPage(feedFile(person))],
      ["graveyard", "GraveyardPage", entriesPage(graveyardFile(person))],
      ...sharedTeam,
    ];
    const refs: Record<string, string> = {};
    for (const [kind, schema, value] of entries) {
      const problem = spec.check(schema, value);
      if (problem !== null)
        throw new Error(`fake relay built an invalid snapshot ${kind}: ${problem}`);
      const bytes = Buffer.from(JSON.stringify(value), "utf8");
      const hex = sha256Hex(bytes);
      // Stored before any head names it.
      snapshotFiles.set(hex, bytes);
      refs[kind] = `sha256:${hex}`;
    }
    return refs;
  };

  // Heads that still count for retention, and the removal of files nobody's retained heads name any more.
  const pruneSnapshots = () => {
    const now = Date.now();
    const named = new Set<string>();
    for (const [personId, heads] of snapshotHeads) {
      const person = people.get(personId);
      if (!person || person.removed) {
        snapshotHeads.delete(personId);
        continue;
      }
      const kept = heads.filter(
        (head, index) =>
          index >= heads.length - SNAPSHOT_KEEP_HEADS ||
          head.replacedAt === null ||
          now - head.replacedAt < SNAPSHOT_KEEP_MS,
      );
      snapshotHeads.set(personId, kept);
      for (const head of kept) for (const ref of Object.values(head.files)) named.add(ref.slice(7));
    }
    for (const hex of snapshotFiles.keys()) if (!named.has(hex)) snapshotFiles.delete(hex);
  };

  const refreshHead = (person: Person, sharedTeam = teamFiles(person)): SnapshotHeadRecord => {
    const refs = buildSnapshotFiles(person, sharedTeam);
    const heads = snapshotHeads.get(person.id) ?? [];
    const current = heads.at(-1);
    if (
      current !== undefined &&
      Object.keys(refs).length === Object.keys(current.files).length &&
      Object.entries(refs).every(([kind, ref]) => current.files[kind] === ref)
    ) {
      pruneSnapshots();
      return current;
    }
    const now = Date.now();
    const head = {
      generatedAt: iso(now),
      files: refs,
    };
    const problem = spec.check("SnapshotHead", head);
    if (problem !== null) throw new Error(`fake relay built an invalid snapshot head: ${problem}`);
    const body = Buffer.from(JSON.stringify(head), "utf8");
    if (current !== undefined) current.replacedAt = now;
    const record: SnapshotHeadRecord = {
      files: refs,
      body,
      etag: `sha256:${sha256Hex(body)}`,
      replacedAt: null,
    };
    snapshotHeads.set(person.id, [...heads, record]);
    pruneSnapshots();
    return record;
  };

  // Rebuilds the head of every person who has one: any change to facts, needs, machines or repositories can move
  // a head, and the work and machines files are relay-wide.
  const refreshAllHeads = () => {
    if (snapshotHeads.size === 0) return;

    for (const personId of snapshotHeads.keys()) {
      const person = people.get(personId);
      if (person && !person.removed) refreshHead(person);
    }
    pruneSnapshots();
  };

  // A file is readable only while one of the caller's retained heads names it.
  const readableSnapshotFile = (person: Person, hex: string): Buffer | undefined => {
    pruneSnapshots();
    const ref = `sha256:${hex}`;
    const named = (snapshotHeads.get(person.id) ?? []).some((head) =>
      Object.values(head.files).includes(ref),
    );
    return named ? snapshotFiles.get(hex) : undefined;
  };

  // `If-None-Match`: one or more comma-separated tags; any equal to the current tag matches.
  const matchesEtag = (header: string | undefined, etag: string) =>
    header !== undefined && header.split(",").some((tag) => tag.trim() === etag);

  const seedNeeds = (machineId: string, count: number, kind = "thread_question") => {
    const machine = machines.get(machineId);
    if (!machine) throw new RelayError("not_found", "No such machine.");
    const list = needs.get(machine.personId) ?? [];
    needs.set(machine.personId, list);
    const at = iso(Date.now());
    for (let index = 0; index < count; index += 1) {
      const item: NeedsItem = {
        seq: nextNeedsSeq++,
        id: randomId("n"),
        kind,
        title: `Seeded item ${list.length + 1}`,
        createdAt: at,
        ...(kind.startsWith("thread_")
          ? { deepLink: { environmentId: machine.facts.environmentId, threadId: "th_seeded" } }
          : {}),
      };
      list.push(item);
      if (kind === "mention") {
        emit("mention", "MentionEvent", { at, item: needsView(item) }, machine.personId);
      }
    }
    refreshAllHeads();
    const owner = people.get(machine.personId);
    if (owner)
      emit(
        "needs.changed",
        "NeedsChangedEvent",
        { at, count: personalNeeds(owner).length },
        machine.personId,
      );
  };

  const seedRepositories = (count: number) => {
    for (let index = 0; index < count; index += 1) {
      const name = `example-org/repo-${repositories.length + 1}`;
      repositories.push({
        projectKey: repositoryKey(name),
        name,
        url: `https://github.com/${name}`,
      });
    }
    refreshAllHeads();
  };

  const bumpCapabilities = () => {
    capabilitiesRevision += 1;
    emit(
      "capabilities.changed",
      "CapabilitiesChangedEvent",
      { at: iso(Date.now()), capabilitiesVersion: capabilitiesVersion() },
      null,
    );
    return capabilitiesVersion();
  };

  const setFeatureLocks = (
    locks?: BanneretFeatureLocks,
    tools?: CompanyToolPolicy,
    memory?: CompanyMemoryPolicy,
  ) => {
    validateLocks(locks, tools, memory);
    featureLocks = locks === undefined ? undefined : structuredClone(locks);
    toolPolicy = tools === undefined ? undefined : structuredClone(tools);
    memoryPolicy = memory === undefined ? undefined : structuredClone(memory);
    return bumpCapabilities();
  };

  const setOwnership = (
    next: Pick<FakeRelayOptions, "owners" | "sources" | "workspacePlugins">,
  ) => {
    const nextOwners = next.owners ?? owners;
    const nextSources = next.sources ? checkedSources(next.sources) : pluginSources;
    const nextPlugins = next.workspacePlugins ?? workspacePlugins;
    const problem =
      ownershipProblem(nextOwners, nextSources, nextPlugins) ??
      (workspacePlugins?.some(
        ({ mcp }) =>
          mcp &&
          nextSources.some((s) => s.id === mcp.sourceId) &&
          !nextPlugins?.some((entry) => entry.mcp?.sourceId === mcp.sourceId),
      )
        ? "Withdraw the managed source and its entry together."
        : null) ??
      (["chat", "health"] as const)
        .filter((fixed) => JSON.stringify(nextOwners[fixed]) !== JSON.stringify(owners[fixed]))
        .map((fixed) => `${fixed} keeps the owner it started with.`)[0];
    if (problem) throw new Error(`Invalid ownership change: ${problem}`);
    for (const [key] of sourceTokens) {
      const id = JSON.parse(key)[0];
      const before = pluginSources.find((source) => source.id === id);
      const after = nextSources.find((source) => source.id === id);
      if (
        !after ||
        before?.url !== after.url ||
        JSON.stringify(before.auth) !== JSON.stringify(after.auth)
      )
        sourceTokens.delete(key);
    }
    owners = nextOwners;
    pluginSources = nextSources;
    workspacePlugins = nextPlugins;
    return bumpCapabilities();
  };

  const introspectSource = (sourceId: string, token: string): SourceIntrospection => {
    for (const [key, issued] of sourceTokens) {
      if (issued.token !== token || key !== sourceTokenKey(sourceId, issued.machineId)) continue;
      const machine = machines.get(issued.machineId);
      const person = machine && people.get(machine.personId);
      if (!relayIssues(sourceId) || !person || person.removed || machine.revokedAt !== null) break;
      if (issued.expiresAt <= Date.now()) break;
      return {
        active: true,
        personId: person.id,
        login: person.login,
        expiresAt: iso(issued.expiresAt),
      };
    }
    return { active: false };
  };

  const publishBundle = (bundleSha: string) =>
    emit("bundle.changed", "BundleChangedEvent", { at: iso(Date.now()), bundleSha }, null);
  let skills = options.skills;
  let disabledDefaults = options.disabledDefaults ?? [];
  const responseGuides = () => {
    const selected = { ...options.answerGuidance };
    for (const [kind, name] of [
      ["question", "answer-a-question"],
      ["review", "review-a-change"],
    ] as const) {
      if (selected[kind] !== undefined) continue;
      if (skills?.some((entry) => entry.locked && entry.name === name)) selected[kind] = name;
      else if (disabledDefaults.includes(name)) selected[kind] = null;
    }
    return Object.keys(selected).length ? selected : undefined;
  };
  const bundleShaOf = (set: NonNullable<FakeRelayOptions["skills"]>) =>
    NodeCrypto.createHash("sha256")
      .update(servedSkillsCanonical(set), "utf8")
      .digest("hex")
      .slice(0, 40);
  const setSkills = (
    next: NonNullable<FakeRelayOptions["skills"]>,
    disabled = disabledDefaults,
  ) => {
    disabledDefaults = disabled;
    skills = next;
    const bundleSha = bundleShaOf(next);
    publishBundle(bundleSha);
    return bundleSha;
  };

  const ownersAllowingDmReads = new Set<string>();
  const preferences = new Map<string, ChatNotifications>();
  const pinsEnabled = chatConfig?.pins !== false;
  const agentLaneEnabled = chatConfig?.agentLane !== false;
  /** By channel id, then handle id: the agents subscribed to that conversation's agent lane, with their public descriptions. */
  const laneSubs = new Map<string, Map<string, string | undefined>>();
  const subscribed = (c: Channel, handleId: string) =>
    handles.has(handleId) &&
    laneSubs.get(c.id)?.has(handleId) === true &&
    (!!c.dmKey || c.members.has(handleId));
  /** A subscription ends with its handle, or when it is taken off: what was queued for it dies too. */
  const endLaneSubscription = (conversationId: string, handleId: string) => {
    laneSubs.get(conversationId)?.delete(handleId);
    for (const d of deliveries.values())
      if (
        d.row.handleId === handleId &&
        d.row.message.conversationId === conversationId &&
        d.row.message.lane === "agents" &&
        ["pending", "claimed"].includes(d.row.state)
      )
        d.row = { ...d.row, state: "expired" };
  };
  /** By `cursorKey`. `order` is the pin's place among its person's pins. */
  const pins = new Map<string, { person: string; channel: Channel; order: number }>();
  let pinSeq = 0;
  /** A pin belongs to the membership, so it ends with it. */
  const dropEndedPins = () => {
    for (const [key, pin] of pins) if (!pin.channel.members.has(pin.person)) pins.delete(key);
  };
  type Access = Extract<ChatConversation, { kind: "channel" }>["access"];
  const channelAccess = (template = "team"): Access => ({
    visibility: ["private", "shared"].includes(template) ? "private" : "public",
    join: ["private", "shared"].includes(template)
      ? "invite"
      : template === "community"
        ? "request"
        : "open",
    outsiders: template === "community" ? "listed" : template === "shared" ? "invited" : "none",
    post: template === "announcement" ? "managers" : "everyone",
    replies: "everyone",
    invite: ["announcement", "community", "shared"].includes(template) ? "managers" : "members",
  });
  const policyDefault: AgentAskPolicy = {
    default: "approve",
    auto: [],
    maxTokens: 200000,
    maxSeconds: 900,
    autoDecision: "relay",
  };
  const policies = new Map<string, AgentAskPolicy>();
  const policyFor = (id: string) => policies.get(id) ?? policyDefault;
  const paused = new Set<string>();
  let companyPaused = false;
  // Someone the relay does not know counts as outside.
  const outside = (personId: string) => people.get(personId)?.admission !== "member";
  const held = (ownerId: string) => companyPaused || paused.has(ownerId);
  // An outside collaborator wakes only their own agents.
  const mayWake = (fromId: string, ownerId: string) => fromId === ownerId || !outside(fromId);
  const mayAutoAcceptFrom = (p: Person | undefined) =>
    !!p && !p.removed && (!outside(p.id) || (!!reviewPolicy && has(p, "agents.autoAccepted")));
  const autoRuleMatches = (
    asker: Person,
    originId: string,
    askerHandle: string,
    kind: "question" | "review",
    ownerId: string,
  ) =>
    mayAutoAcceptFrom(asker) &&
    mayAutoAcceptFrom(people.get(originId)) &&
    policyFor(ownerId).auto.some(
      (r) =>
        r.kinds.some((k) => k === kind) &&
        ("person" in r.from
          ? r.from.person.id === asker.id
          : "agent" in r.from
            ? r.from.agent === askerHandle
            : (reviewPolicy || !roleOf(asker).forOutside) && r.from.role.id === asker.role),
    );
  /** Whether this agent may post in the ask's home thread. */
  const agentMayPostIn = (c: Channel, root: ChatMessage, handleId: string) =>
    !(
      (c.agents === "mentions_only" &&
        ![...messages.values()].some(
          (m) => (m.threadRootId ?? m.id) === root.id && m.mentions.some((t) => t.id === handleId),
        )) ||
      (c.access.visibility === "private" &&
        !c.members.has(handleId) &&
        !follows.get(root.id)?.has(handleId))
    );
  const askOwner = (ask: ChatAsk | undefined) =>
    ask?.to.kind === "person" ? ask.to.person.id : ask?.to.owner.id;
  /**
   * What a reader may see of a routed ask: the owner's choice stays with the owner until the agent answers, and
   * its answer names the agent.
   */
  const askView = (full: ChatAsk, personId: string): ChatAsk => {
    // The rule match is the answering owner's own: nobody else reads it.
    const ask: ChatAsk =
      full.ruleMatch && askOwner(full) !== personId
        ? (({ ruleMatch: _match, ...rest }) => rest)(full)
        : full;
    if (ask.to.kind !== "routed" || ask.to.owner.id === personId) return ask;
    const { handle: _handle, conversationId: _home, ...to } = ask.to;
    // A rule's mark waits with the owner's Hub too, until the ask opens.
    if (ask.state === "waiting_owner" && (ask.byRule || ask.reason === "auto_accepted")) {
      const { byRule: _rule, reason: _reason, ...rest } = ask;
      return { ...rest, to };
    }
    return { ...ask, to };
  };
  const activeAsk = (ask: ChatAsk) => ["waiting_owner", "open", "draft"].includes(ask.state);
  const drafts = new Map<string, NonNullable<ChatAsk["answer"]>>();
  const handoffs = new Map<string, Handoff>();
  const offerKeys = new Map<string, string>();
  const stalledNotified = new Set<string>();
  const stepSince = new Map<string, number>();
  const wakeDefaults = new Map<string, ChatHandle["wake"]>();
  type Channel = {
    dmKey?: string;
    id: string;
    name: string;
    purpose: string;
    access: Access;
    managers: Set<string>;
    agents: ChatConversation["agents"];
    archived: boolean;
    members: Set<string>;
  };
  const channels = new Map<string, Channel>();
  type Handle = { view: ChatHandle; threadRef: string };
  const handles = new Map<string, Handle>();
  const deliveries = new Map<string, { row: ChatDelivery; claimedAt: number }>();
  const agentHops = new Map<string, number>();
  const pairWrites = new Map<string, number[]>();
  const label = (h: ChatHandle) => h.owner.login + "/" + (h.shortName ?? h.claimName);
  const handleRef = (h: ChatHandle) => ({ id: h.id, handle: label(h), ownerLogin: h.owner.login });
  const retiredHandles = new Map<string, ChatHandle>();
  const handleName = (id: string) => {
    const h = handles.get(id)?.view ?? retiredHandles.get(id);
    return h ? label(h) : "an agent";
  };
  const member = (id: string): ChatMember => {
    const h = handles.get(id)?.view ?? retiredHandles.get(id);
    return h
      ? { kind: "agent", id, handle: label(h), ownerLogin: h.owner.login }
      : { kind: "person", ...account(people.get(id)!) };
  };
  const messages = new Map<string, ChatMessage>();
  const reviewRound = (pr: NonNullable<ChatAsk["pr"]>, answering: boolean) => {
    if (!reviewPolicy) return undefined;
    const heads = new Set(
      [...messages.values()].flatMap(({ ask }) => {
        const other = ask?.pr;
        return ask?.state === "answered" &&
          other &&
          other.tracker.toLowerCase() === pr.tracker.toLowerCase() &&
          other.host.toLowerCase() === pr.host.toLowerCase() &&
          other.repo.toLowerCase() === pr.repo.toLowerCase() &&
          other.number === pr.number
          ? [other.headSha.toLowerCase()]
          : [];
      }),
    );
    const seen = heads.has(pr.headSha.toLowerCase());
    if (!seen && reviewPolicy.maxRounds !== undefined && heads.size >= reviewPolicy.maxRounds)
      throw new RelayError(
        "review_rounds_capped",
        "The pull request has used all its review rounds.",
      );
    return heads.size + (answering && !seen ? 1 : 0);
  };
  const refusesSameOwner = !reviewPolicy || reviewPolicy.sameOwner === "refuse";
  const moderation = new Map<string, { deletedBy: ChatPerson; deletedAt: string }>();
  const postKeys = new Map<string, string>();
  const agentPostTimes = new Map<string, number[]>();
  const takePost = (ownerId: string) => {
    const now = Date.now();
    const hour = (agentPostTimes.get(ownerId) ?? []).filter((at) => at > now - 3600000);
    if (
      hour.length >= postsPerHour ||
      hour.filter((at) => at > now - 60000).length >= postsPerMinute
    )
      throw new RelayError("rate_limited", "Too many agent posts. Wait before posting again.");
    agentPostTimes.set(ownerId, [...hour, now]);
  };
  /** When each live progress message was edited, to refuse the 11th edit in 10 seconds. */
  const progressEdits = new Map<string, number[]>();
  const cursors = new Map<string, number>();
  const cursorKey = (personId: string, id: string, root = "") =>
    JSON.stringify([personId, id, root]);
  type MessageChange = Extract<ChatChange, { message: ChatMessage }>;
  type StoredChange =
    | Exclude<ChatChange, MessageChange>
    | { seq: number; kind: MessageChange["kind"]; messageId: string };
  const changes: { channel: Channel; person?: string; value: StoredChange }[] = [];
  // Cross-owner mentions create a follow that may deliver replies but cannot wake.
  const follows = new Map<string, Map<string, boolean>>();
  const reactions = new Map<string, Map<string, Set<string>>>();
  // README, "Who may read task content": every read judges by the reader's current role. A hidden task line or
  // ask, and any reply under it, is gone. A chip and the counts leave no trace of it.
  // Which task each relay line is about, also when it shows no chip. Relay only, never on the wire.
  const taskLines = new Map<string, string>();
  const maySee = (personId: string, taskId: string) => {
    const p = people.get(personId);
    return !!p && recordAllowed(p, taskId);
  };
  /** A pull request is seen on a card the person sees, found as a review finds it. */
  const maySeePr = (personId: string, pr: NonNullable<ChatAsk["pr"]>) => {
    const p = people.get(personId);
    const tasks = reviewFacts(pr).tasks;
    return (
      !!p &&
      (tasks.some((t) => taskAllowed(p, t)) ||
        (unrestricted(p) && tasks.every((t) => !t.projectItem)))
    );
  };
  const maySeeNamed = (
    personId: string,
    named: { readonly taskRef?: string | undefined; readonly pr?: ChatAsk["pr"] | undefined },
  ) =>
    (!named.taskRef || maySee(personId, named.taskRef)) &&
    (!named.pr || maySeePr(personId, named.pr));
  /** The message is itself a task line, or an ask naming work, that the person may not see. */
  const hiddenOwn = (m: ChatMessage, personId: string) => {
    const about = taskLines.get(m.id);
    return (
      (about !== undefined && !maySee(personId, about)) ||
      (!!m.ask && !maySeeNamed(personId, m.ask))
    );
  };
  const hidden = (m: ChatMessage, personId: string) => {
    const root = messages.get(m.threadRootId ?? "");
    // An outside collaborator sees the people lane only.
    return (
      (m.lane === "agents" && outside(personId)) ||
      hiddenOwn(m, personId) ||
      (!!root && hiddenOwn(root, personId))
    );
  };
  const namesWork = (m: ChatMessage) => taskLines.has(m.id) || !!m.ask?.taskRef || !!m.ask?.pr;
  /** One that names work, a reply under one, or a first message whose reply count includes such replies. */
  const taskContent = (m: ChatMessage) => {
    if (namesWork(m)) return true;
    if (!m.threadRootId)
      return [...messages.values()].some((r) => r.threadRootId === m.id && namesWork(r));
    const root = messages.get(m.threadRootId);
    return !!root && namesWork(root);
  };
  /** Takes out of a message the reader may get what still tells of a task they may not see. */
  const redact = (m: ChatMessage, personId: string): ChatMessage => {
    let out = m;
    // A detail with nothing left to say is left off.
    const keep = (message: ChatMessage, detail: ChatSystemDetail) => {
      const { detail: _detail, ...rest } = message;
      return Object.keys(detail).length ? { ...rest, detail } : rest;
    };
    if (m.taskRef && !maySee(personId, m.taskRef)) {
      const { taskRef: _task, ...rest } = m;
      out = rest;
      if (rest.detail) {
        const { title: _title, ...detail } = rest.detail;
        out = keep(rest, detail);
      }
    }
    if (out.ask) out = { ...out, ask: askView(out.ask, personId) };
    // A line about an ask is not judged as a whole. What it says of an ask the reader may not get is.
    const askId = out.detail?.askId;
    if (askId && [...messages.values()].some((a) => a.ask?.id === askId && hidden(a, personId))) {
      const { askId: _id, reason: _reason, title: _title, ...detail } = out.detail!;
      out = keep(out, detail);
    }
    if (m.threadRootId || !m.replyCount) return out;
    const replies = [...messages.values()].filter((r) => r.threadRootId === m.id);
    if (!replies.some((r) => hidden(r, personId))) return out;
    const shown = replies.filter((r) => !r.deleted && !hidden(r, personId));
    const { lastReplyAt: _last, ...rest } = out;
    return {
      ...rest,
      replyCount: shown.length,
      ...(shown.length && { lastReplyAt: shown.at(-1)!.createdAt }),
    };
  };
  const messageView = (m: ChatMessage, person: string): ChatMessage => ({
    ...redact(m, person),
    reactions: [...(reactions.get(m.id) ?? [])]
      .filter(([, ids]) => ids.size > 0)
      .map(([emoji, ids]) => ({ emoji, count: ids.size, mine: ids.has(person) })),
  });
  // The task's one linked thread, and the board whose mapping chose its channel. README, "Task threads", has the
  // link state table.
  const taskThreads = new Map<string, { root: string; board: string }>();
  // Hand-offs whose thread was taken from the task's link, not named by the offer.
  const takenThreads = new Set<string>();
  /**
   * The only channel a task's thread may live in: the board's, while all its readers can see the task. The rule is
   * asked again before each call and each line, since readers and roles change. A refusal is an error code.
   */
  const taskChannel = (task: BoardTask): Channel | TaskRefusal => {
    const name = chatConfig?.boards?.find((b) => b.board === task.board)?.channel;
    if (!taskLinksEnabled || !name) return "not_found";
    const channel = [...channels.values()].find((c) => !c.dmKey && c.name === name);
    if (!channel || channel.archived) return "forbidden";
    const readers = [...people.values()].filter((p) => !p.removed && visible(channel, p.id));
    // An outsider whose access check is pending reads again once it passes, so nothing can be said yet.
    const pending = (p: Person) =>
      p.admission === "outside" && p.outsideReason === "outside_check_pending";
    if (readers.some((p) => !pending(p) && !taskAllowed(p, task))) return "not_found";
    return readers.some(pending) ? "unavailable" : channel;
  };
  type TaskRefusal = "not_found" | "forbidden" | "unavailable";
  /**
   * A caller learns only the boards their role lets them see, and a channel's name only when they can read it or
   * the directory lists it to them. Otherwise, also for a channel not made yet, the entry only says "private".
   */
  const boardChannels = (p: Person) => {
    const boards = chatConfig!
      .boards!.filter((b) => boardAllowed(p, b.board))
      .map(({ board, channel }) => {
        const named = [...channels.values()].find((c) => !c.dmKey && c.name === channel);
        return named && (visible(named, p.id) || has(p, "channels.directoryAll"))
          ? { board, channel }
          : { board, channel: "", private: true };
      });
    return boards.length ? { boards } : {};
  };
  const noTaskThread = (code: TaskRefusal) =>
    new RelayError(
      code,
      {
        not_found: "This task has no chat thread.",
        forbidden: "The board's discussion channel is not available.",
        unavailable: "The relay cannot tell yet who may see this task. Try again later.",
      }[code],
    );
  /** Lease lines, by task, that wait while the relay cannot tell whether the thread is safe. */
  type LeaseLine = { event: string; text: string; detail: ChatSystemDetail };
  const waitingLines = new Map<string, LeaseLine[]>();
  /** The task's linked root, while the relay may write there. */
  const safeThread = (taskId: string) => {
    const root = messages.get(taskThreads.get(taskId)?.root ?? "");
    const task = boardTasks.find((t) => t.id === taskId);
    const channel = task && taskChannel(task);
    return root && typeof channel === "object" && channel.id === root.conversationId
      ? root
      : undefined;
  };
  let chatSeq = 0;
  const defaultChannels = defaultNames.map((name) => {
    const channel: Channel = {
      id: "c_" + name,
      name,
      purpose: "",
      access: channelAccess(),
      managers: new Set(),
      agents: "allowed",
      archived: false,
      members: new Set(),
    };
    channels.set(channel.id, channel);
    return channel;
  });
  if (!options.officeFixture && templatePack) personFor({ login: "cy-example", role: "staff" });
  const visible = (c: Channel, id: string) => {
    const p = people.get(id);
    return (
      !!p &&
      (c.members.has(id) ||
        (!c.dmKey &&
          c.access.visibility === "public" &&
          (p.admission === "outside"
            ? c.access.outsiders === "listed"
            : has(p, "channels.seePublic"))))
    );
  };
  const shared = (a: string, b: string) =>
    [...channels.values()].some(
      (c) => !c.dmKey && !c.archived && c.members.has(a) && c.members.has(b),
    );
  const dmAllowed = (sender: Person, ids: Set<string>) => {
    if (
      ids.size > 2 &&
      ((!reviewPolicy && sender.admission === "outside") || !has(sender, "dm.group"))
    )
      return false;
    const participants = [...ids].map(
      (id) => people.get(id) ?? people.get(handles.get(id)?.view.owner.id ?? ""),
    );
    return (
      [...ids].every(
        (id) =>
          !handles.has(id) ||
          handles.get(id)!.view.owner.id === sender.id ||
          ((reviewPolicy || sender.admission !== "outside") && has(sender, "agents.dm")),
      ) &&
      participants.every(
        (p) =>
          p &&
          !p.removed &&
          participants.every((other) => {
            if (!other || other.id === p.id) return true;
            const start = roleOf(p).permissions["dm.start"];
            return (
              (start === "anyone" || start === "shared_channel") &&
              ((start === "anyone" && p.admission !== "outside" && other.admission !== "outside") ||
                shared(p.id, other.id)) &&
              (p !== sender || other.admission !== "outside" || has(p, "dm.outsiders"))
            );
          }),
      )
    );
  };
  type JoinRequest = {
    id: string;
    conversationId: string;
    requester: PersonView;
    note?: string;
    state: "pending" | "approved" | "declined" | "cancelled" | "expired" | "void";
    createdAt: string;
    closedBy?: PersonView;
  };
  const requests = new Map<string, JoinRequest>();
  const declinedAt = new Map<string, number>();
  // Every change of membership settles requests, so pins end here too.
  const settleRequests = () => {
    dropEndedPins();
    for (const r of requests.values()) {
      if (r.state !== "pending") continue;
      const c = channels.get(r.conversationId),
        p = people.get(r.requester.id);
      if (!c || !p || p.removed || !rights(c, p).request) r.state = "void";
      else if (Date.now() - Date.parse(r.createdAt) >= requestLifetime) r.state = "expired";
    }
  };
  const pendingRequest = (c: Channel, p: Person) =>
    [...requests.values()].find(
      (r) => r.state === "pending" && r.conversationId === c.id && r.requester.id === p.id,
    );
  const rights = (c: Channel, p: Person) => {
    const read = visible(c, p.id),
      member = c.members.has(p.id),
      manage = !c.dmKey && (has(p, "channels.manageAll") || c.managers.has(p.id));
    const writable = member && !c.archived && (!c.dmKey || dmAllowed(p, c.members));
    const post =
      writable &&
      (manage ||
        c.access.post === "everyone" ||
        (c.access.post === "roles" && !!c.access.postRoles?.includes(p.role)));
    const enter =
      read &&
      !member &&
      !c.archived &&
      !c.dmKey &&
      (p.admission === "member" || c.access.outsiders === "listed");
    return {
      read,
      post,
      reply: writable && (post || c.access.replies === "everyone"),
      join: enter && c.access.join === "open",
      request: enter && c.access.join === "request",
      invite:
        member &&
        !c.dmKey &&
        (manage || (has(p, "channels.invite") && c.access.invite === "members")),
      manage,
      openToOutside: manage && has(p, "channels.openToOutside"),
    };
  };
  const chatChange = (channel: Channel, value: ChatChange, person?: string) => {
    if (value.kind === "read.moved") {
      const { threadRootId } = value.read;
      const index = changes.findIndex(
        (row) =>
          row.person === person &&
          row.channel === channel &&
          row.value.kind === "read.moved" &&
          row.value.read.threadRootId === threadRootId,
      );
      if (index >= 0) changes.splice(index, 1);
    }
    // chat.boards names a channel only to who can find it, so the capabilities document may have changed. As on a
    // relay that hashes the document, no event says so: the next heartbeat's capabilitiesVersion does.
    if (
      taskLinksEnabled &&
      [
        "conversation.updated",
        "access.updated",
        "request.updated",
        "member.added",
        "member.removed",
      ].includes(value.kind)
    )
      capabilitiesRevision++;
    const stored =
      "message" in value
        ? { kind: value.kind, seq: value.seq, messageId: value.message.id }
        : value;
    changes.push({ channel, value: stored, ...(person ? { person } : {}) });
    for (const stream of streams) {
      if (
        (person === undefined || person === stream.personId) &&
        visible(channel, stream.personId) &&
        !("message" in value && value.message.lane === "agents" && outside(stream.personId))
      ) {
        // An event about task content carries only its position: each client reads the change under its own access.
        const about = "message" in value ? value.message : undefined;
        const content = !!about && taskContent(about);
        const withhold = content || !!about?.taskRef;
        const change =
          "message" in value
            ? { ...value, message: messageView(value.message, stream.personId) }
            : value;
        // Task content sends no alert either, since it would carry the text. The person a new ask is for is the
        // exception: they were checked to see what it names before it was written.
        const m =
          value.kind === "message.created" &&
          "message" in value &&
          value.message.lane !== "agents" &&
          (!content || askOwner(value.message.ask) === stream.personId)
            ? value.message
            : undefined;
        const prefs = preferences.get(cursorKey(stream.personId, channel.id));
        const eligible =
          m &&
          m.author.kind !== "system" &&
          m.kind !== "progress" &&
          !(m.author.kind === "person" && m.author.id === stream.personId) &&
          (channel.dmKey ||
            askOwner(m.ask) === stream.personId ||
            (channel.members.has(stream.personId) &&
              !prefs?.muted &&
              prefs?.notify !== "nothing" &&
              (prefs?.notify === "all" ||
                m.mentions.some((t) => t.id === stream.personId) ||
                (m.threadRootId && follows.get(m.threadRootId)?.has(stream.personId)))));
        const hint = {
          seq: value.seq,
          ...(eligible
            ? {
                notice: {
                  messageId: m.id,
                  author: m.author.kind === "person" ? m.author.login : m.author.handle,
                  text: m.text.slice(0, 240),
                },
              }
            : {}),
        };
        const inline = { ...hint, change };
        const event =
          !withhold && Buffer.byteLength(JSON.stringify(inline)) <= 8192 ? inline : hint;
        stream.response.write(`event: chat.changed\ndata: ${JSON.stringify(event)}\n\n`);
      }
    }
    if (("message" in value && value.message.kind !== "progress") || value.kind === "read.moved") {
      for (const p of people.values()) {
        if (p.removed || !visible(channel, p.id) || (person && person !== p.id)) continue;
        if ("message" in value && value.message.lane === "agents") continue;
        if (
          "message" in value &&
          !channel.dmKey &&
          askOwner(value.message.ask) !== p.id &&
          !value.message.mentions.some((t) => t.id === p.id) &&
          value.kind === "message.created"
        )
          continue;
        const items = personalNeeds(p);
        const item =
          "message" in value &&
          items.find((i) => i.id === (value.message.ask?.id ?? value.message.id));
        if (item && value.kind === "message.created")
          emit("mention", "MentionEvent", { at: value.message.createdAt, item }, p.id);
        emit(
          "needs.changed",
          "NeedsChangedEvent",
          { at: iso(Date.now()), count: items.length },
          p.id,
        );
      }
    }
  };
  const channelView = (channel: Channel, person: Person): ChatConversation => {
    const pending = pendingRequest(channel, person);
    const roots = [...messages.values()].filter(
      (m) =>
        visible(channel, person.id) &&
        m.conversationId === channel.id &&
        !m.threadRootId &&
        m.lane !== "agents" &&
        !hidden(m, person.id),
    );
    const readSeq = cursors.get(cursorKey(person.id, channel.id)) ?? 0;
    const unread = roots.filter(
      (m) =>
        m.kind !== "progress" &&
        !m.deleted &&
        m.seq > readSeq &&
        (m.author.kind === "system" || m.author.id !== person.id),
    );
    return {
      id: channel.id,
      ...(channel.dmKey
        ? {
            kind: "dm" as const,
            private: true as const,
            agentReaders: [...channel.members]
              .filter(
                (id) =>
                  [...channel.members].every((id) => people.has(id)) &&
                  ownersAllowingDmReads.has(id),
              )
              .map((personId) => ({ personId, login: people.get(personId)!.login })),
            members: [...channel.members].map(member),
          }
        : {
            kind: "channel" as const,
            ...(defaultChannels.includes(channel) && { defaultChannel: true as const }),
            access: channel.access,
            managers: [...channel.managers].map((id) => personRef(people.get(id)!)),
            name: channel.name,
          }),
      purpose: channel.purpose,
      agents: channel.agents,
      archived: channel.archived,
      memberCount: {
        people: [...channel.members].filter((id) => people.has(id)).length,
        agents: [...channel.members].filter((id) => handles.has(id)).length,
      },
      lastSeq: roots.at(-1)?.seq ?? 0,
      me: {
        ...(pending && { request: { id: pending.id, createdAt: pending.createdAt } }),
        can: { ...rights(channel, person), request: !pending && rights(channel, person).request },
        member: channel.members.has(person.id),
        ...(preferences.get(cursorKey(person.id, channel.id)) ?? {
          notify: "mentions",
          muted: false,
        }),
        ...(pins.has(cursorKey(person.id, channel.id)) && {
          pin: pins.get(cursorKey(person.id, channel.id))!.order,
        }),
        readSeq,
        unread: unread.length,
        // A mention in a reply thread counts as one at the top level, against that thread's own
        // read position. The unread count stays top-level only.
        mentions:
          unread.filter((m) => m.mentions.some((t) => t.id === person.id)).length +
          [...messages.values()].filter(
            (m) =>
              m.conversationId === channel.id &&
              m.threadRootId &&
              m.lane !== "agents" &&
              visible(channel, person.id) &&
              !hidden(m, person.id) &&
              m.kind !== "progress" &&
              !m.deleted &&
              m.seq > (cursors.get(cursorKey(person.id, channel.id, m.threadRootId)) ?? 0) &&
              (m.author.kind === "system" || m.author.id !== person.id) &&
              m.mentions.some((t) => t.id === person.id),
          ).length,
      },
    };
  };

  function systemMessage(
    channel: Channel,
    taskRef: string | undefined,
    systemEvent: string,
    text: string,
    root?: ChatMessage,
    about?: string,
    detail?: ChatSystemDetail,
  ) {
    const m: ChatMessage = {
      id: randomId("m"),
      conversationId: channel.id,
      seq: ++chatSeq,
      author: { kind: "system" },
      kind: "system",
      systemEvent,
      ...(detail && { detail }),
      ...(taskRef && { taskRef }),
      text: text.replace(/\s+/g, " "),
      mentions: [],
      reactions: [],
      replyCount: 0,
      createdAt: iso(Date.now()),
      deleted: false,
      ...(root ? { threadRootId: root.id } : {}),
      ...(root?.lane ? { lane: root.lane } : {}),
    };
    messages.set(m.id, m);
    if (about) taskLines.set(m.id, about);
    if (root) {
      const current = messages.get(root.id)!;
      messages.set(root.id, {
        ...current,
        replyCount: current.replyCount + 1,
        lastReplyAt: m.createdAt,
      });
    }
    chatChange(channel, { kind: "message.created", seq: m.seq, message: m });
    return m;
  }
  function echoLease(task: BoardTask, line: LeaseLine) {
    if (!taskThreads.has(task.id)) return;
    waitingLines.set(task.id, [...(waitingLines.get(task.id) ?? []), line]);
    writeLeaseLines();
  }
  function writeLeaseLines() {
    for (const [taskId, lines] of waitingLines) {
      const task = boardTasks.find((t) => t.id === taskId);
      if (task && taskChannel(task) === "unavailable") continue;
      waitingLines.delete(taskId);
      // A line left out is not made up later.
      const root = safeThread(taskId);
      if (root)
        for (const { event, text, detail } of lines)
          systemMessage(
            channels.get(root.conversationId)!,
            taskId,
            event,
            text,
            root,
            taskId,
            detail,
          );
    }
  }

  function handleReadsHome(c: Channel, handleId: string, rootId: string) {
    const h = handles.get(handleId);
    if (!h) return false;
    if (c.dmKey) return c.members.has(handleId);
    return (
      visible(c, h.view.owner.id) &&
      (c.access.visibility === "public" ||
        c.members.has(handleId) ||
        !!follows.get(rootId)?.has(handleId))
    );
  }
  /** A pause also reaches wakes already queued. A claimed row keeps its wake until it returns. */
  function holdQueued() {
    const owners = new Set<string>();
    for (const d of deliveries.values()) {
      const owner = handles.get(d.row.handleId)?.view.owner.id;
      if (!owner || !held(owner) || !d.row.wakes || d.row.state !== "pending") continue;
      d.row = {
        ...d.row,
        wakes: false,
        // Any other row was written to wake, so its inbox lifetime counts from that write.
        expiresAt:
          d.row.reason === "ask"
            ? d.row.expiresAt
            : iso(Date.parse(d.row.expiresAt) - deliveryLifetime + inboxLifetime),
      };
      owners.add(owner);
    }
    for (const owner of owners) notifyWork(owner);
  }
  function askDelivery(message: ChatMessage, handleId: string, reason: "ask" | "ask_result") {
    const h = handles.get(handleId);
    const c = channels.get(message.conversationId)!;
    // A routed agent need not be in the channel: its owner's Hub answers for it in the thread.
    if (
      !h ||
      (message.lane === "agents"
        ? !subscribed(c, handleId)
        : !handleReadsHome(c, handleId, message.threadRootId ?? message.id) &&
          !(reason === "ask" && message.ask?.to.kind === "routed"))
    )
      return;
    // A result wakes unless an outsider answered another person's agent. A nobody agent wakes
    // for an ask only after its owner's click.
    const wakes =
      !held(h.view.owner.id) &&
      (reason === "ask_result"
        ? mayWake(askOwner(message.ask)!, h.view.owner.id)
        : message.ask?.state === "open" && (h.view.wake !== "nobody" || !!message.ask.decidedBy));
    const row: ChatDelivery = {
      id: randomId("d"),
      handleId,
      reason,
      messageId: message.id,
      message,
      machineId: h.view.machine.id,
      ...(h.view.kind === "recipe" ? {} : { threadRef: h.threadRef }),
      wake: h.view.wake,
      wakes,
      fromOwner: false,
      state: "pending",
      expiresAt:
        reason === "ask"
          ? message.ask!.expiresAt
          : iso(Date.now() + (wakes ? deliveryLifetime : inboxLifetime)),
    };
    deliveries.set(row.id, { row, claimedAt: 0 });
    emit(
      "chat.delivery",
      "ChatDeliveryEvent",
      { deliveryId: row.id, handleId },
      h.view.owner.id,
      row.machineId,
    );
  }
  // The actor names the thread line, and none means the relay acted. It is not stored: decidedBy records
  // only a person's click.
  function changeAsk(
    message: ChatMessage,
    patch: Partial<ChatAsk>,
    actor: ChatSystemDetail["actor"] = patch.decidedBy,
    line = true,
  ) {
    const ask = { ...message.ask!, ...patch };
    // `ruleMatch` ends when the ask moves: a rule opened it, or the owner's click decided.
    if (!ask.ruleMatch || ask.state !== "waiting_owner") delete ask.ruleMatch;
    if (ask.kind === "review" && ask.state === "answered") ask.answerMessageId = message.id;
    const channel = channels.get(message.conversationId)!;
    if (!activeAsk(ask)) {
      ask.closedAt = iso(Date.now());
      drafts.delete(ask.id);
      for (const d of deliveries.values())
        if (
          d.row.messageId === message.id &&
          d.row.reason === "ask" &&
          ["pending", "claimed"].includes(d.row.state)
        )
          d.row = { ...d.row, state: "expired" };
    }
    const updated = { ...message, ask };
    messages.set(message.id, updated);
    for (const d of deliveries.values())
      if (
        d.row.reason === "ask" &&
        d.row.messageId === message.id &&
        d.row.state === "pending" &&
        !d.row.wakes
      )
        d.row = { ...d.row, state: "expired" };
    if (!activeAsk(ask)) askDelivery(updated, ask.from.handle, "ask_result");
    else if (ask.state === "open" && askHandle(ask)) askDelivery(updated, askHandle(ask)!, "ask");
    chatChange(channel, { kind: "message.edited", seq: ++chatSeq, message: updated });
    if (line && ask.to.kind !== "person") {
      const root = messages.get(message.threadRootId ?? "");
      if (root && !root.deleted)
        systemMessage(
          channel,
          ask.taskRef,
          "ask_updated",
          (!actor ? "Relay" : "login" in actor ? actor.login : actor.handle) +
            " set the ask to " +
            ask.state +
            ".",
          root,
          undefined,
          {
            ...(actor && { actor }),
            askId: ask.id,
            state: ask.state,
            // Only this change's own reason: a rule's "auto_accepted" stays on the ask afterwards.
            ...(patch.reason && { reason: patch.reason }),
          },
        );
    }
    return ask;
  }
  function notifyWork(id: string) {
    const p = people.get(id);
    if (p && !p.removed)
      emit(
        "needs.changed",
        "NeedsChangedEvent",
        { at: iso(Date.now()), count: personalNeeds(p).length },
        id,
      );
  }
  // The actor is who made the change, or who holds the task once the hand-off closes. None means the relay.
  function moveHandoff(h: Handoff, patch: Partial<Handoff>, text: string, actor?: Handoff["from"]) {
    const { step: _step, ...rest } = h;
    const next = {
      ...rest,
      ...patch,
      ...(patch.state !== "accepted" && { closedAt: iso(Date.now()) }),
    };
    handoffs.set(h.id, next);
    stepSince.set(h.id, Date.now());
    stalledNotified.delete(h.id);
    const event =
      next.state === "accepted"
        ? "handoff_accepted"
        : next.state === "declined"
          ? "handoff_declined"
          : "handoff_closed";
    handoffEvent(h, event, text, {
      ...(actor && { actor }),
      handoffId: h.id,
      state: next.state,
      // Typed by the person who declined or withdrew. An accept carries none.
      ...(patch.reason?.trim() && { reason: patch.reason }),
      ...(patch.byRule && { byRule: true }),
    });
    notifyWork(h.from.id);
    notifyWork(h.to.id);
    return next;
  }
  function handoffEvent(h: Handoff, event: string, text: string, detail: ChatSystemDetail) {
    const root = messages.get(h.threadRootId ?? taskThreads.get(h.taskId)?.root ?? "");
    if (!root) return;
    // A line goes into a task's thread only for that task, with its chip, and only while the thread is safe.
    // A thread the offer named itself gets a line with no chip.
    const taskThread =
      !h.threadRootId ||
      takenThreads.has(h.id) ||
      [...taskThreads.values()].some((link) => link.root === root.id);
    if (taskThread && safeThread(h.taskId)?.id !== root.id) return;
    systemMessage(
      channels.get(root.conversationId)!,
      taskThread ? h.taskId : undefined,
      event,
      text,
      root,
      h.taskId,
      detail,
    );
  }
  function settleHandoffs() {
    for (const h of handoffs.values()) {
      if (h.state !== "offered" && h.state !== "accepted") {
        if (handoffClock() - Date.parse(h.closedAt!) < HANDOFF_KEPT_MS) continue;
        handoffs.delete(h.id);
        stepSince.delete(h.id);
        stalledNotified.delete(h.id);
        for (const [key, id] of offerKeys) if (id === h.id) offerKeys.delete(key);
        continue;
      }
      const task = boardTasks.find((t) => t.id === h.taskId),
        lease = task && leaseOf(task, Date.now()),
        // An incomplete lease names someone who may have no claim, so it decides nothing.
        incomplete = lease?.state === "incomplete",
        holder = lease?.holder.id;
      const lostAccess = [h.from, h.to].some((p) => {
        const person = people.get(p.id);
        return !person || person.removed || !task || !taskAllowed(person, task);
      });
      if (
        lostAccess ||
        task?.closedAt != null ||
        (h.state === "offered" && !incomplete && holder !== h.from.id)
      )
        moveHandoff(h, { state: "void" }, "Hand-off void.");
      else if (h.state === "offered" && Date.parse(h.expiresAt) <= Date.now())
        moveHandoff(h, { state: "expired" }, "Hand-off expired.");
      else if (h.state === "accepted") {
        if (!incomplete && holder && holder !== h.from.id)
          moveHandoff(
            h,
            { state: "closed", outcome: holder === h.to.id ? "done" : "lost" },
            "Hand-off closed.",
            { id: holder, login: lease!.holder.login },
          );
        else if (!incomplete && !holder && h.step !== "waiting_take") {
          handoffs.set(h.id, { ...h, step: "waiting_take" });
          stepSince.set(h.id, Date.now());
          stalledNotified.delete(h.id);
          notifyWork(h.to.id);
        } else if (
          !stalledNotified.has(h.id) &&
          Date.now() - (stepSince.get(h.id) ?? Date.now()) >= handoffLimits.stallAfterSeconds * 1000
        ) {
          stalledNotified.add(h.id);
          const next = h.step === "waiting_release" ? h.from : h.to;
          handoffEvent(h, "handoff_stalled", "The hand-off is waiting on " + next.login + ".", {
            actor: next,
            handoffId: h.id,
            state: "accepted",
          });
          notifyWork(next.id);
        }
      }
    }
  }

  // A review follows its pull request; the state table is in the README under "Review asks".
  // `shownHeads` holds, in memory only, the reviews whose requested head the board has shown.
  const shownHeads = new Set<string>();
  const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  /** What the board says about a pull request, across every task that links it. */
  function reviewFacts(pr: NonNullable<ChatAsk["pr"]>) {
    const tasks =
      pr.tracker === "github" &&
      sameText(pr.host, "github.com") &&
      sameText(pr.repo, "example-org/example-app")
        ? boardTasks.filter((t) => t.prs.some((p) => p.number === pr.number))
        : [];
    const links = tasks.flatMap((t) => t.prs.filter((p) => p.number === pr.number));
    return {
      tasks,
      // A whole board that does not show it says it is gone. A partial one says nothing.
      gone: !tasks.length && !boardPartial,
      closed: links.some((p) => p.state !== "open"),
      head: links.findLast((p) => p.headSha)?.headSha,
      author: links.findLast((p) => p.author)?.author,
      holders: tasks.flatMap((t) => leaseOf(t, Date.now())?.holder.id ?? []),
      holderUnread: tasks.some((t) => t.leaseUnknown),
    };
  }
  type ReviewFacts = ReturnType<typeof reviewFacts>;
  const headMoved = (a: ChatAsk, facts: ReviewFacts) =>
    shownHeads.has(a.id) && !!facts.head && !sameText(facts.head, a.pr!.headSha);
  const sawHead = (a: ChatAsk, facts: ReviewFacts) => {
    if (facts.head && sameText(facts.head, a.pr!.headSha)) shownHeads.add(a.id);
  };
  /** Whether the reviewer's owner made the pull request or holds its task. 503 when unknown. */
  function isMaker(facts: ReviewFacts, owner: Person) {
    if (facts.holders.includes(owner.id) || sameText(facts.author ?? "", owner.login)) return true;
    if (!facts.author || facts.holderUnread)
      throw new RelayError(
        "unavailable",
        "The board cannot show who opened this pull request or holds its task. Try again later.",
      );
    return false;
  }
  function sweepWork() {
    if (takeoverPolicy) {
      const at = Date.now();
      let changed = false;
      for (const task of boardTasks) changed = feedReleases(task, at) || changed;
      if (changed) refreshAllHeads();
    }
    for (const m of messages.values()) {
      if (!m.ask || !activeAsk(m.ask)) continue;
      const a = m.ask,
        c = channels.get(m.conversationId)!;
      // A channel that turned agents off ends the questions waiting in it, and the askers are told.
      if (a.to.kind === "routed" && c.agents === "off") {
        changeAsk(m, { state: "cancelled", reason: "channel_agents_off" });
        continue;
      }
      if (
        !handles.has(a.from.handle) ||
        !(visible(c, a.from.owner.id) || (c.dmKey && c.members.has(a.from.handle))) ||
        !visible(c, askOwner(a)!) ||
        people.get(askOwner(a)!)?.removed ||
        people.get(a.from.owner.id)?.removed ||
        (a.to.kind !== "person" &&
          ((a.to.kind === "agent" && !handleReadsHome(c, a.to.handle, m.threadRootId ?? m.id)) ||
            !handleReadsHome(c, a.from.handle, m.threadRootId ?? m.id) ||
            !rights(c, people.get(a.to.owner.id)!).reply ||
            !rights(c, people.get(a.from.owner.id)!).reply ||
            !rights(c, people.get(a.onBehalfOf.id)!).reply ||
            m.deleted ||
            (m.threadRootId && messages.get(m.threadRootId)?.deleted) ||
            c.agents === "off"))
      )
        changeAsk(m, { state: "orphaned" });
      else if (a.kind === "review" && reviewFacts(a.pr!).gone)
        changeAsk(m, { state: "orphaned", reason: "pr_gone" });
      else if (a.kind === "review" && reviewFacts(a.pr!).closed)
        changeAsk(m, { state: "orphaned" });
      else if (a.kind === "review" && a.state === "open" && headMoved(a, reviewFacts(a.pr!)))
        changeAsk(m, { state: "unanswered", reason: "head_moved" });
      else if (Date.parse(a.expiresAt) <= Date.now()) changeAsk(m, { state: "expired" });
      else if (a.kind === "review") sawHead(a, reviewFacts(a.pr!));
    }
    writeLeaseLines();
    settleHandoffs();
  }
  const deliveryReadable = (d: ChatDelivery, person: Person) => {
    const channel = channels.get(d.message.conversationId);
    return (
      !!channel &&
      (visible(channel, person.id) || (!!channel.dmKey && channel.members.has(d.handleId))) &&
      !hidden(d.message, person.id) &&
      // A revoked subscription takes its queued lane deliveries with it.
      (d.message.lane !== "agents" || subscribed(channel, d.handleId))
    );
  };
  function requestNeeds(person: Person): NeedsItem[] {
    settleRequests();
    const pending = [...requests.values()].filter(
      (r) => r.state === "pending" && rights(channels.get(r.conversationId)!, person).manage,
    );
    const waiting = [...deliveries.values()]
      .map((d) => d.row)
      .filter(
        (d) =>
          !d.wakes &&
          // A held ask counts once it is open. While it waits for approval it shows as agent_ask.
          (d.reason !== "ask" || messages.get(d.messageId)?.ask?.state === "open") &&
          d.state === "pending" &&
          // Agent lane traffic never reaches Needs. An ask that needs the owner's consent is agent_ask.
          d.message.lane !== "agents" &&
          Date.parse(d.expiresAt) > Date.now() &&
          handles.get(d.handleId)?.view.owner.id === person.id &&
          deliveryReadable(d, person),
      );
    return [
      ...Array.from(
        Map.groupBy(pending, (r) => r.conversationId),
        ([conversationId, rows]) => ({
          seq: 0,
          id: conversationId,
          conversationId,
          kind: "chat_join_requests",
          count: rows.length,
          title: "Requests to join #" + channels.get(conversationId)!.name,
          createdAt: rows[0]!.createdAt,
        }),
      ),
      ...Array.from(
        Map.groupBy(waiting, (d) => d.handleId),
        ([handleId, rows]) => ({
          seq: 0,
          id: handleId,
          handleId,
          kind: "agent_inbox",
          count: rows.length,
          title: "Waiting agent deliveries",
          createdAt: rows[0]!.message.createdAt,
        }),
      ),
    ];
  }
  function workNeeds(person: Person): NeedsItem[] {
    const items: NeedsItem[] = [];
    const groups = new Map<string, { first: ChatAsk; count: number }>();
    for (const message of messages.values()) {
      const { ask, conversationId } = message;
      if (
        hidden(message, person.id) ||
        !ask ||
        ask.to.kind === "person" ||
        ask.to.owner.id !== person.id ||
        !["draft", "waiting_owner"].includes(ask.state) ||
        !visible(channels.get(conversationId)!, person.id)
      )
        continue;
      if (ask.kind === "review")
        items.push({
          askId: ask.id,
          seq: 0,
          id: ask.id,
          kind: "review_request",
          // Neutral like a chat title: the question stays in the ask.
          title: `Review requested by ${handleName(ask.from.handle)}`,
          ask: askView(ask, person.id),
          createdAt: ask.createdAt,
        });
      else {
        const group = groups.get(ask.from.owner.id);
        if (group) group.count++;
        else groups.set(ask.from.owner.id, { first: ask, count: 1 });
      }
    }
    for (const { first, count } of groups.values()) {
      items.push({
        owner: first.from.owner,
        count,
        seq: 0,
        id: first.id,
        kind: "agent_ask",
        title: "Agent questions",
        createdAt: first.createdAt,
      });
    }
    for (const h of handoffs.values()) {
      const stalled =
        h.state === "accepted" &&
        Date.now() - (stepSince.get(h.id) ?? Date.now()) >= handoffLimits.stallAfterSeconds * 1000;
      if (
        (h.state === "offered" && h.to.id === person.id) ||
        (stalled && (h.step === "waiting_release" ? h.from.id : h.to.id) === person.id)
      )
        items.push({
          handoffId: h.id,
          ...(stalled && { step: h.step }),
          seq: 0,
          id: h.id,
          kind: stalled ? "handoff_stalled" : "handoff_offer",
          title: stalled
            ? `Hand-off waiting on ${(h.step === "waiting_release" ? h.from : h.to).login}`
            : `Hand-off offered by ${h.from.login}`,
          goal: h.note.goal.slice(0, 300),
          createdAt: h.createdAt,
        });
    }
    return items;
  }
  function chatNeeds(person: Person) {
    return [...messages.values()].flatMap((m) => {
      const c = channels.get(m.conversationId);
      if (
        c &&
        visible(c, person.id) &&
        !hidden(m, person.id) &&
        !m.deleted &&
        m.ask?.state === "open" &&
        m.ask.to.kind === "person" &&
        m.ask.to.person.id === person.id
      )
        return [
          {
            id: m.ask.id,
            ask: m.ask,
            seq: m.seq,
            createdAt: m.createdAt,
            // A chat item's title never holds message text: Needs takes no asHandle.
            title: `Question from ${handleName(m.ask.from.handle)}`,
            kind: "chat_ask",
            chatRead: {
              conversationId: m.conversationId,
              threadRootId: m.threadRootId ?? m.id,
              seq: m.seq,
            },
          },
        ];
      if (
        m.kind === "ask" ||
        m.kind === "progress" ||
        m.lane === "agents" ||
        !c ||
        !visible(c, person.id) ||
        hidden(m, person.id) ||
        m.deleted ||
        m.author.kind === "system" ||
        (m.author.kind === "person" && m.author.id === person.id) ||
        (!c.dmKey && !m.mentions.some((t) => t.id === person.id)) ||
        m.seq <= (cursors.get(cursorKey(person.id, c.id, m.threadRootId)) ?? 0)
      )
        return [];
      return [
        {
          seq: m.seq,
          id: m.id,
          createdAt: m.createdAt,
          title: c.dmKey
            ? `New direct message from ${m.author.kind === "person" ? m.author.login : m.author.handle}`
            : `New message in #${c.name}`,
          kind: c.dmKey ? "agent_message" : "mention",
          chatRead: {
            conversationId: c.id,
            ...(m.threadRootId ? { threadRootId: m.threadRootId } : {}),
            seq: m.seq,
          },
        },
      ];
    });
  }
  const removeStaff = (login: string) => {
    const person = peopleByLogin.get(login);
    if (!person || person.removed) throw new RelayError("not_found", "No such person.");
    presence.delete(person.id);
    const before = approvalRecords.size || personas ? approvalViews() : new Map<Person, string>();
    before.delete(person);
    person.removed = true;
    pool.revokeBookings({ personId: person.id });
    settleApprovals();
    notifyApprovalChanges(before);
    for (const c of channels.values()) {
      c.managers.delete(person.id);
      if (!c.dmKey && c.members.delete(person.id) && person.admission === "outside")
        systemMessage(
          c,
          undefined,
          "outside_access_ended",
          person.login + "'s access ended.",
          undefined,
          undefined,
          { actor: personRef(person) },
        );
    }
    for (const [id, h] of handles) {
      if (h.view.owner.id !== person.id) continue;
      for (const c of channels.values())
        if (c.members.has(id)) {
          if (c.dmKey) c.archived = true;
          else c.members.delete(id);
        }
      for (const delivery of deliveries.values())
        if (delivery.row.handleId === id && ["pending", "claimed"].includes(delivery.row.state))
          delivery.row = { ...delivery.row, state: "expired" };
      // Keep the author label for participants reading archived DM history.
      if ([...channels.values()].some((c) => c.dmKey && c.members.has(id)))
        retiredHandles.set(id, h.view);
      personas?.endAgentSession(id);
      handles.delete(id);
      for (const conversationId of laneSubs.keys()) endLaneSubscription(conversationId, id);
    }
    settleRequests();
    ownersAllowingDmReads.delete(person.id);
    snapshotHeads.delete(person.id);
    for (const machine of machines.values())
      if (machine.personId === person.id && machine.revokedAt === null) revokeMachine(machine);
    closeStreams((stream) => stream.personId === person.id);
    emit("staff.removed", "StaffRemovedEvent", { at: iso(Date.now()), personId: person.id }, null);
  };

  const sendJson = (
    response: NodeHttp.ServerResponse,
    status: number,
    schema: SchemaName,
    body: unknown,
    headers: Record<string, string> | ((bytes: Buffer) => Record<string, string>) = {},
  ) => {
    if (spec.check(schema, body) !== null)
      throw new RelayError("internal", "The fake relay built an invalid response.");
    const bytes = Buffer.from(JSON.stringify(body), "utf8");
    response.writeHead(status, {
      "content-type": "application/json",
      ...(typeof headers === "function" ? headers(bytes) : headers),
    });
    response.end(bytes);
  };

  const sendError = (response: NodeHttp.ServerResponse, error: RelayError) => {
    const body = {
      ...(error.current && { current: error.current }),
      error: {
        code: error.code,
        message: error.message,
        retryable: error.status === 429 || error.status === 503,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    };
    response.writeHead(error.status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };

  const openStream = (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    caller: Caller,
  ) => {
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    response.write(": connected\n\n");
    const stream: Stream = { personId: caller.person.id, machineId: caller.machine.id, response };
    // Without Last-Event-ID the stream is live only. With one, replay what is still within reach (the last
    // 1000 events and the retention window); beyond that, or for an unknown id, send one reset.
    const lastEventId = headerValue(request, "Last-Event-ID");
    if (lastEventId !== undefined) {
      pruneEvents();
      const oldest = events[0]?.id ?? nextEventId;
      const last = /^[0-9]{1,15}$/.test(lastEventId) ? Number(lastEventId) : Number.NaN;
      if (last >= oldest - 1 && last < nextEventId) {
        for (const event of events) {
          if (
            event.id > last &&
            (!event.machineId || event.machineId === stream.machineId) &&
            (event.personId === null || event.personId === stream.personId)
          ) {
            writeEvent(stream, event);
          }
        }
      } else {
        sendOnly(stream, "reset", "ResetEvent", { at: iso(Date.now()) });
      }
    }
    streams.add(stream);
    const comment = setInterval(
      () => response.write(": keep-alive\n\n"),
      options.sseCommentMs ?? 25_000,
    );
    comment.unref();
    const forget = () => {
      clearInterval(comment);
      streams.delete(stream);
    };
    request.on("close", forget);
    response.on("close", forget);
  };

  const handleRelay = async (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    route: string,
    query: URLSearchParams,
  ) => {
    const method = request.method ?? "GET";
    if (method === "POST" && route.startsWith("/hooks/")) {
      const source = sources.get(route.slice("/hooks/".length));
      if (!source?.secret || !alarms) throw new RelayError("not_found", "Unknown webhook.");
      const now = Date.now();
      let rate = rates.get(source.id);
      if (!rate || rate.until <= now) {
        rate = { until: now + 60_000, count: 0 };
        rates.set(source.id, rate);
      }
      if (++rate.count > 60) {
        response.setHeader("retry-after", Math.ceil((rate.until - now) / 1000));
        throw new RelayError("rate_limited", "Too many webhook requests.");
      }
      const body = await readBody(request);
      const timestamp = headerValue(request, "X-Alarm-Timestamp") ?? "";
      const signature = headerValue(request, "X-Alarm-Signature") ?? "";
      const sent = Number(timestamp) * 1000;
      const received = Date.now();
      if (!/^\d{1,12}$/.test(timestamp) || Math.abs(received - sent) > 300_000)
        throw new RelayError("clock_skew", "Webhook timestamp outside the replay window.");
      const mac = NodeCrypto.createHmac("sha256", source.secret)
        .update(timestamp + ".")
        .update(body)
        .digest();
      if (
        !/^[0-9a-f]{64}$/.test(signature) ||
        !NodeCrypto.timingSafeEqual(mac, Buffer.from(signature, "hex"))
      )
        throw new RelayError("bad_signature", "Invalid webhook signature.");
      const alarm = parseJson(body, "Alarm") as Alarm;
      if (
        alarm.sourceId !== source.id ||
        (alarm.resolvedAt && Date.parse(alarm.resolvedAt) < Date.parse(alarm.firedAt))
      )
        throw new RelayError("malformed", "Invalid alarm source or times.");
      if (!alarms.record(alarm, signature, sent + 300_000, received))
        throw new RelayError("counter_reused", "Webhook already received.");
      refreshAllHeads();
      for (const person of people.values()) {
        if (!person.removed && receivesCriticalAlarms(person))
          emit(
            "needs.changed",
            "NeedsChangedEvent",
            { at: iso(received), count: personalNeeds(person).length },
            person.id,
          );
      }
      response.writeHead(204).end();
      return;
    }
    const body = await readBody(request);

    if (method === "GET" && route === "/capabilities") {
      // Only a call without Authorization gets the public document; a failing token is refused.
      if (headerValue(request, "Authorization") === undefined) {
        sendJson(response, 200, "Capabilities", publicCapabilities(), {
          etag: `"${capabilitiesVersion()}"`,
        });
        return;
      }
      const caller = authenticate(request, body);
      const member = caller.person.admission !== "outside";
      const available = member && featureOn("plugins");
      const publishedPlugins = available
        ? workspacePlugins?.flatMap(({ id, title, mcp, view, background }) => {
            const useMcp =
              mcp &&
              featureOn("providerIntegrations") &&
              (owners.chat.owner !== "external" ||
                mcp.sourceId !== owners.chat.source ||
                featureOn("teamChat"));
            const useHealth =
              background &&
              featureOn("health") &&
              has(caller.person, "hub.health") &&
              owners.health.owner !== "off";
            const useView =
              view &&
              (!mcp ||
                owners.chat.owner !== "external" ||
                mcp.sourceId !== owners.chat.source ||
                featureOn("teamChat"));
            return useMcp || useHealth || useView
              ? [
                  {
                    id,
                    title,
                    ...(useMcp && { mcp }),
                    ...(useView && { view }),
                    ...(useHealth && { background }),
                  },
                ]
              : [];
          })
        : [];
      const publishedSources = !available
        ? []
        : pluginSources.filter(
            (s) =>
              !workspacePlugins?.some((p) => p.mcp?.sourceId === s.id) ||
              publishedPlugins?.some((p) => p.mcp?.sourceId === s.id),
          );
      const publishedOwners = Object.fromEntries(
        Object.entries(owners).map(([capability, owner]) => [
          capability,
          owner.owner === "external" && !publishedSources.some((s) => s.id === owner.source)
            ? { owner: "off" }
            : owner,
        ]),
      ) as RelayOwners;
      const etag = `"${capabilitiesVersion()}"`;
      const ifNoneMatch = headerValue(request, "If-None-Match") ?? "";
      const signedHeaders = (status: number, bytes: Uint8Array) =>
        signCapabilities(
          {
            origin: publicOrigin ?? `http://${headerValue(request, "Host") ?? "localhost"}`,
            device: caller.machine.id,
            memberId: caller.person.id,
            requestSignature: signingHeaders(request).signature,
            ifNoneMatch,
            status,
            etag,
            revision: String(capabilitiesRevision),
            expires: String(Math.floor(Date.now() / 1000) + CAPABILITIES_TTL_SECONDS),
          },
          bytes,
        );
      if (ifNoneMatch === etag) {
        response.writeHead(304, signedHeaders(304, new Uint8Array())).end();
        return;
      }
      sendJson(
        response,
        200,
        "Capabilities",
        {
          ...publicCapabilities(),
          ...(pauseResource ? { pauseResource: true as const } : {}),
          owners: publishedOwners,
          ...(member && { sources: publishedSources }),
          ...(member && workspacePlugins && { workspacePlugins: publishedPlugins }),
          ...(featureLocks !== undefined && { featureSwitchLocks: true }),
          workflow: {
            ...publishedWorkflow,
            ...(featureLocks !== undefined && { featureLocks }),
            ...(featureLocks !== undefined && toolPolicy !== undefined && { toolPolicy }),
            ...(featureLocks !== undefined && memoryPolicy !== undefined && { memoryPolicy }),
            safeguards: memberSafeguards(roleOf(caller.person)),
            ...(poolConfig?.queue_policy && {
              pool: { sandboxes: queueSettings(poolConfig.sandboxes) },
            }),
          },
          ...((poolConfig?.sandboxes.required === "on" ||
            poolConfig?.sandboxes.default_control) && {
            pool: {
              sandboxes: {
                ...(poolConfig.sandboxes.required === "on" && { required: "on" as const }),
                ...(poolConfig.sandboxes.default_control && {
                  default_control: poolConfig.sandboxes.default_control,
                }),
              },
            },
          }),
          ...(personas && { personas: personas.capability }),
          ...(skills && {
            skills: { registry: true, ...(responseGuides() && { answerGuidance: true }) },
          }),
          ...(options.feedback && { feedback: options.feedback }),
          ...(memoryCapability && { memory: memoryCapability }),
          me: {
            id: caller.person.id,
            login: caller.person.login,
            role: roleRef(caller.person),
            admission: caller.person.admission,
            permissions: Object.entries(roleOf(caller.person).permissions).flatMap(([k, v]) =>
              v === true ? [k] : [v].flat().map((x) => k + ":" + x),
            ),
            namedPermissions: namedPermissions.filter(personaPermissionVisible),
            machineId: caller.machine.id,
          },
          ...(chatEnabled
            ? {
                chat: {
                  ...(taskLinksEnabled && boardChannels(caller.person)),
                  ...(chatConfig?.pinSuggestions && {
                    pinSuggestions: chatConfig.pinSuggestions,
                  }),
                  ...(secretScan?.publishPatterns && {
                    secretPatternVersion: secretPatterns.version,
                    secretPatternDigest,
                  }),
                  ...(reviewPolicy && { reviewPolicy }),
                  ...(limits && {
                    maxChannels: limits.maxChannels,
                    maxManagers: limits.maxManagers,
                    maxChannelMembers: limits.maxChannelMembers,
                  }),
                  maxTextBytes: maxText,
                  editWindowSeconds: 0,
                  rate: {
                    postsPerMinute,
                    postsPerHour,
                    openAsks: limits?.rate.openAsks ?? 5,
                    hopCap: limits?.rate.hopCap ?? 4,
                    pairPerMinute: limits?.rate.pairPerMinute ?? 20,
                    agentAsks: askLimits,
                    handoffs: handoffLimits,
                  },
                  retentionDays: { channels: 0, dms: 0 },
                },
              }
            : {}),
          ...(has(caller.person, "hub.health") && { dashboards }),
          sections: [
            ...(has(caller.person, "relay.admin")
              ? [{ id: "roles", kind: "roles", version: 1, flags: [] }]
              : []),
            ...(chatEnabled
              ? [
                  {
                    id: "chat",
                    kind: "chat",
                    version: 1,
                    flags: [
                      ...(secretScan?.publishPatterns ? [CHAT_SECRET_SCAN_FLAG] : []),
                      ...(limits ? [CHAT_LIMITS_FLAG] : []),
                      ...(reviewPolicy ? [CHAT_POLICY_FLAG] : []),
                      ...(options.search === false ? [] : ["search"]),
                      ...(options.promote === false ? [] : ["promote"]),
                      ...(taskLinksEnabled ? ["task_links"] : []),
                      "channel_access",
                      "join_requests",
                      ...(pinsEnabled ? ["pins"] : []),
                      ...(agentLaneEnabled ? ["agent_lane", "recipes"] : []),
                      ...(agentAskPolicyPatch ? [AGENT_ASK_POLICY_PATCH_FLAG] : []),
                      ...(agentAsksEnabled ? ["agent_asks"] : []),
                      ...(agentAskRouting ? [AGENT_ASK_ROUTING_FLAG] : []),
                      ...(handoffsEnabled ? ["handoffs"] : []),
                      ...(reviewsEnabled ? ["reviews"] : []),
                      "agent_pause",
                      "agent_inbox",
                      "channels",
                      "private_channels",
                      "threads",
                      "reactions",
                      "dms",
                      "group_dms",
                      ...(options.agentDMFlags === false ? [] : ["agents"]),
                      "asks",
                      ...(options.agentDMFlags === false ? [] : ["agent_dms"]),
                      "others_agents",
                      "agent_owner_dm_read",
                    ],
                  },
                ]
              : []),
            ...(poolConfig?.enabled && has(caller.person, "hub.pool")
              ? [{ id: "pool", kind: "pool", version: 1, flags: pool.flags }]
              : []),
            ...(poolConfig?.enabled && has(caller.person, "pool.manage")
              ? [{ id: "pool_manage", kind: "pool_manage", version: 1, flags: [] }]
              : []),
            ...(sources.size && has(caller.person, "hub.health")
              ? [{ id: "health", kind: "health", version: 1, flags: [] }]
              : []),
            { id: "today", kind: "today", version: 1, flags: [] },
            {
              id: "needs",
              kind: "needs",
              version: 1,
              flags: ["mentions", ...(approvalRequestsEnabled ? [APPROVAL_REQUESTS_FLAG] : [])],
            },
            { id: "machines", kind: "machines", version: 1, flags: ["revoke"] },
            {
              id: "board",
              kind: "board",
              version: 2,
              flags: [
                "leases",
                "checked",
                "boards",
                ...(boards.some((entry) => entry.project) ? [BANNERET_STATUS_COLUMNS_FLAG] : []),
                ...(takeoverHistoryAvailable ? [LEASE_TAKEOVER_HISTORY_FLAG] : []),
                ...(takeoverPolicy ? [LEASE_TAKEOVER_FLAG] : []),
                ...(takeoverPolicy && board.leaseTakeoverAgent ? [LEASE_TAKEOVER_AGENT_FLAG] : []),
              ],
              params: board,
            },
            ...(multiplePlans !== null || stagePlan !== null
              ? [
                  {
                    id: "map",
                    kind: "map",
                    version: 1,
                    flags: [
                      "rests_on",
                      ...(multiplePlans === null ? [] : [BANNERET_MULTI_MAP_FLAG]),
                    ],
                  },
                ]
              : []),
            { id: "feed", kind: "feed", version: 1, flags: ["graveyard"] },
            { id: "task", kind: "task", version: 1, flags: [] },
            ...(has(caller.person, "hub.team")
              ? [
                  {
                    id: "team",
                    kind: "team",
                    version: 2,
                    flags: options.teamFeatures ?? [
                      "presence",
                      "status",
                      "sharing",
                      "meeting_links",
                    ],
                  },
                ]
              : []),
          ],
          ...(has(caller.person, "hub.team") && {
            team: {
              preset: options.officeFixture ?? options.teamPreset ?? "company",
              stoppedKeptSeconds: 3600,
            },
          }),
          mcpTools: BANNERET_AGENT_TOOLS.filter(
            (name) =>
              offersOwnedTool(publishedOwners, { name }) &&
              chatToolOn(name) &&
              ((poolConfig?.enabled && has(caller.person, "hub.pool")) ||
                !BANNERET_POOL_TOOLS.some((poolTool) => poolTool === name)),
          ).map((name) => ({
            name,
            ...(toolCapability(name) && { capability: toolCapability(name) }),
            description: askToolFlags.has(name)
              ? "Work in a shared chat thread."
              : "A Banneret Hub agent tool.",
            ...((askToolFlags.has(name) || name === "banneret_chat_ask") && {
              requires: "agents.ask",
            }),
            ...(name === "banneret_team" && { requires: "hub.team" }),
            ...(BANNERET_POOL_TOOLS.some((tool) => tool === name) && { requires: "hub.pool" }),
          })),
          adapters: [
            { role: "work_tracker", kind: "none" },
            { role: "staff_directory", kind: "none" },
            { role: "knowledge", kind: "none" },
          ],
          snapshot: { version: 1, head: `${PREFIX}/snapshot/head` },
        },
        (bytes) => signedHeaders(200, bytes),
      );
      return;
    }

    if (method === "GET" && route === "/skills" && skills) {
      authenticate(request, body);
      requireFeatures("skills");
      sendJson(response, 200, "SkillsCatalog", {
        bundleSha: bundleShaOf(skills),
        skills,
        ...(disabledDefaults.length && { disabledDefaults }),
        answerGuidance: responseGuides(),
      });
      return;
    }
    const isPool = route === "/pool" || route.startsWith("/pool/");
    if (isPool && !poolConfig?.enabled) throw new RelayError("not_found", "Pool is disabled.");
    if (isPool && query.size)
      throw new RelayError("malformed", "Pool calls take no query parameters.");
    const hostEnroll = route.startsWith("/pool/hosts/enroll/");
    if (method === "POST" && (route === "/enroll/start" || route === "/pool/hosts/enroll/start")) {
      const start = parseJson(body, "EnrolStartRequest") as {
        publicKey: string;
        machine: MachineFacts;
      };
      const publicKey = publicKeyFromBase64(start.publicKey);
      if (!publicKey)
        throw new RelayError("malformed", "publicKey is not an Ed25519 key.", {
          field: "publicKey",
        });
      enrolmentSignature(request, publicKey, body);
      if (hostEnroll && !poolHosts.has(start.machine.environmentId))
        throw new RelayError("not_offered", "Unknown pool host.");
      const pairing: Pairing = {
        poolHost: hostEnroll,
        id: randomId("pr"),
        code: confirmCode(),
        publicKey,
        machine: start.machine,
        networkIdentity:
          identityHeader === undefined ? null : (headerValue(request, identityHeader) ?? null),
        state: "pending",
        expiresAt: Date.now() + PAIRING_MS,
        wrongCodes: 0,
      };
      pairings.set(pairing.id, pairing);
      const origin = publicOrigin ?? `http://${headerValue(request, "Host") ?? "localhost"}`;
      const reply = {
        pairingId: pairing.id,
        confirmCode: pairing.code,
        browserUrl: `${origin}/enroll?pairing=${pairing.id}`,
        expiresAt: iso(pairing.expiresAt),
        state: "pending",
        retryAfterMs,
      };
      if (autoApprove && !hostEnroll) confirmPairing(pairing.id, pairing.code, defaultPerson);
      sendJson(response, 200, "EnrolStartResponse", reply);
      return;
    }

    if (method === "POST" && (route === "/enroll/poll" || route === "/pool/hosts/enroll/poll")) {
      const poll = parseJson(body, "EnrolPollRequest") as { pairingId: string };
      const pairing = pairingById(poll.pairingId);
      if (hostEnroll !== pairing.poolHost) throw new RelayError("not_found", "Unknown pairing.");
      enrolmentSignature(request, pairing.publicKey, body);
      const reply: Record<string, unknown> = {
        pairingId: pairing.id,
        state: pairing.state,
        expiresAt: iso(pairing.expiresAt),
        retryAfterMs:
          pairing.state === "pending" || pairing.state === "awaiting_approval" ? retryAfterMs : 0,
      };
      if (pairing.state === "refused" && pairing.personId)
        reply.account = { login: people.get(pairing.personId)!.login };
      if (pairing.state === "refused" && pairing.refusedLogin)
        reply.account = { login: pairing.refusedLogin };
      if (pairing.state === "approved") {
        reply.machineId = pairing.machineId;
        if (!hostEnroll) {
          reply.memberId = pairing.personId;
          reply.capabilitiesPublicKey = capabilitiesKey.publicKey;
        }
        const machine =
          pairing.machineId === undefined ? undefined : machines.get(pairing.machineId);
        const token = machine === undefined ? undefined : reissueToken(machine);
        if (token !== undefined) reply.token = token;
      }
      if (pairing.state === "refused" || pairing.state === "expired") reply.reason = pairing.reason;
      sendJson(response, 200, hostEnroll ? "PoolPollResponse" : "EnrolPollResponse", reply);
      return;
    }

    const statePath = /^\/pool\/sandboxes\/([^/]+)\/state$/.exec(route);
    const caller = authenticate(
      request,
      body,
      isPool && (route === "/pool/hosts/facts" || route === "/pool/hosts/next" || !!statePath),
    );
    if (route === "/personas" || route.startsWith("/personas/")) {
      if (!personas) throw new RelayError("not_found", "Personas are disabled.");
      if (query.size)
        throw new RelayError("malformed", "Persona operations take no query parameters.");
      if (route === "/personas" && method === "GET")
        return sendJson(response, 200, "PersonaCatalog", personas.catalog());
      const match = /^\/personas\/([a-z][a-z0-9-]{0,39})$/.exec(route);
      if (method !== "POST" || !match)
        throw new RelayError("not_found", "Unknown persona operation.");
      const command = parseJson(body, "PersonaCommand", true) as PersonaCommand;
      const before = approvalViews();
      const result = personas.run(match[1]!, personRef(caller.person), caller.machine.id, command);
      notifyApprovalChanges(before);
      refreshAllHeads();
      return sendJson(
        response,
        200,
        "PersonaResult",
        result,
        result.op === "agent_session" ? { "cache-control": "no-store" } : {},
      );
    }
    if (route === "/orchestrators" || route.startsWith("/orchestrators/")) {
      response.setHeader("cache-control", "no-store");
      const slotName = (value: string) => spec.check("OrchestratorSlot", value) === null;
      const mine = designations.get(caller.person.id);
      if (route === "/orchestrators") {
        if (method !== "GET" || query.size || body.length !== 0)
          throw new RelayError("malformed", "This call takes a plain GET.");
        sendJson(response, 200, "OrchestratorDesignations", {
          items: [...(mine?.values() ?? [])].sort((a, b) => a.slot.localeCompare(b.slot)),
        });
        return;
      }
      const slot = route.slice("/orchestrators/".length);
      if (!slotName(slot)) throw new RelayError("not_found", "Unknown orchestrator slot.");
      if (method !== "PUT" && method !== "DELETE")
        throw new RelayError("not_found", "Unknown orchestrator operation.");
      for (const key of query.keys())
        if (key !== "revision" || query.getAll(key).length !== 1)
          throw new RelayError("malformed", "Unexpected or repeated query parameter.");
      const revision = query.get("revision");
      if (revision === null)
        throw new RelayError("revision_required", "Supply the expected designation revision.");
      const creating = method === "PUT" && revision === "absent";
      if (!creating && spec.check("MemoryCopyToken", revision) !== null)
        throw new RelayError("malformed", "Invalid expected designation revision.");
      const holder =
        method === "PUT"
          ? (parseJson(body, "OrchestratorHolder", true) as { threadId: string; settle?: boolean })
          : undefined;
      if (method === "DELETE" && body.length !== 0)
        throw new RelayError("malformed", "This operation takes no body.");
      const current = mine?.get(slot);
      if (method === "DELETE" && !current)
        throw new RelayError("not_found", "No designation in this slot.");
      if (creating ? current !== undefined : current?.revision !== revision)
        throw new RelayError("revision_mismatch", "The designation revision does not match.");
      const slots = mine ?? new Map<string, OrchestratorDesignationRecord>();
      if (holder === undefined) {
        slots.delete(slot);
        if (slots.size === 0) designations.delete(caller.person.id);
        response.writeHead(204).end();
        return;
      }
      if (slots.size >= 101 && !current)
        throw new RelayError("capacity", "Too many orchestrator designations.");
      const environmentId = caller.machine.facts.environmentId;
      const moved =
        current !== undefined &&
        (current.environmentId !== environmentId || current.threadId !== holder.threadId);
      const record: OrchestratorDesignationRecord = {
        slot,
        machineId: caller.machine.id,
        environmentId,
        threadId: holder.threadId,
        revision: NodeCrypto.randomBytes(16).toString("base64url"),
        ...(moved
          ? {
              previous: {
                environmentId: current.environmentId,
                threadId: current.threadId,
                ...(holder.settle === true ? { settle: true as const } : {}),
              },
            }
          : current?.previous
            ? { previous: current.previous }
            : {}),
      };
      slots.set(slot, record);
      designations.set(caller.person.id, slots);
      sendJson(response, creating ? 201 : 200, "OrchestratorDesignation", record);
      return;
    }
    if (route === "/memory/notes" || route.startsWith("/memory/notes/")) {
      response.setHeader("cache-control", "no-store");
      if (memoryCapability?.relayCopy !== true)
        throw new RelayError("not_found", "Relay memory copies are disabled.");
      const token = (value: string) => spec.check("MemoryCopyToken", value) === null;
      const personId = caller.person.id;
      const notes = memoryNotes.get(personId);
      const checkedQuery = (...keys: string[]) => {
        for (const key of query.keys()) {
          if (!keys.includes(key) || query.getAll(key).length !== 1)
            throw new RelayError("malformed", "Unexpected or repeated query parameter.");
        }
      };
      if (method !== "PUT" && body.length !== 0)
        throw new RelayError("malformed", "This operation takes no body.");

      if (route === "/memory/notes" && method === "GET") {
        checkedQuery("cursor", "limit");
        const cursor = query.get("cursor");
        const rawLimit = query.get("limit") ?? "50";
        if ((cursor !== null && !token(cursor)) || !/^(?:[1-9][0-9]?|100)$/.test(rawLimit))
          throw new RelayError("malformed", "Invalid page parameters.");
        const limit = Number(rawLimit);
        const ids = [...(notes?.keys() ?? [])]
          .sort()
          .filter((id) => cursor === null || id > cursor);
        const items = ids.slice(0, limit).map((id) => ({ id, revision: notes!.get(id)!.revision }));
        sendJson(response, 200, "MemoryCopyPage", {
          items,
          nextCursor: ids.length > limit ? ids[limit - 1] : null,
        });
        return;
      }

      const id = route.slice("/memory/notes/".length);
      if (!token(id)) throw new RelayError("not_found", "Unknown memory note.");
      const current = notes?.get(id);
      if (method === "GET") {
        checkedQuery();
        if (!current) throw new RelayError("not_found", "Unknown memory note.");
        sendJson(response, 200, "MemoryCopyNote", current);
        return;
      }
      if (method !== "PUT" && method !== "DELETE")
        throw new RelayError("not_found", "Unknown memory operation.");

      checkedQuery("revision");
      const revision = query.get("revision");
      if (revision === null)
        throw new RelayError("revision_required", "Supply the expected memory note revision.");
      const creating = method === "PUT" && revision === "absent";
      if (!creating && !token(revision))
        throw new RelayError("malformed", "Invalid expected memory note revision.");
      const envelope =
        method === "PUT"
          ? (parseJson(body, "MemoryCopyEnvelope", true) as MemoryCopyEnvelope)
          : undefined;
      // The comparison and update share a synchronous turn.
      if (creating ? current !== undefined : current?.revision !== revision)
        throw new RelayError("revision_mismatch", "The memory note revision does not match.");
      if (envelope !== undefined) {
        const growth = envelopeBytes(envelope) - (current ? envelopeBytes(current.envelope) : 0);
        const stored = [...(notes?.values() ?? [])].reduce(
          (total, note) => total + envelopeBytes(note.envelope),
          0,
        );
        if (
          (creating && (notes?.size ?? 0) >= memoryCopyCap.notes) ||
          (growth > 0 && stored + growth > memoryCopyCap.bytes)
        )
          throw new RelayError("capacity", "Your private memory copy is full.");
      }
      if (envelope === undefined) {
        notes!.delete(id);
        if (notes!.size === 0) memoryNotes.delete(personId);
        response.writeHead(204).end();
      } else {
        const record = { id, revision: NodeCrypto.randomBytes(16).toString("base64url"), envelope };
        const target = notes ?? new Map<string, MemoryCopyNote>();
        target.set(id, record);
        memoryNotes.set(personId, target);
        sendJson(response, creating ? 201 : 200, "MemoryCopyNote", record);
      }
      return;
    }
    if (method === "POST" && route === "/leases/takeover") {
      requireFeatures("tasksAndLeases", "providerIntegrations", "leaseTakeover");
      const { ref, requestId } = parseJson(body, "LeaseTakeoverRequest") as {
        ref: { tracker: string; host: string; scope: string; key: string };
        requestId?: string;
      };
      const task = boardTasks.find((candidate, i) => {
        const taskRef = taskRefView(candidate, i).ref;
        return (
          taskRef.tracker === ref.tracker &&
          taskRef.host === ref.host &&
          taskRef.scope === ref.scope &&
          taskRef.key === ref.key
        );
      });
      const tracker = task?.tracker;
      const person = caller.person;
      if (!task || !taskAllowed(person, task))
        throw new RelayError("not_found", "Unknown tracked task.");
      if (requestId !== undefined) {
        if (!takeoverPolicy) throw new RelayError("forbidden", "Task takeovers are disabled.");
        if (!tracker) throw new RelayError("not_found", "Unknown tracked task.");
        const notice = tracker.comments.find(
          (entry) =>
            entry.author !== null &&
            sameText(entry.author, person.login) &&
            takeoverRequestId(entry.body) === requestId &&
            parseLeaseLine(entry.body)?.kind === "takeover",
        );
        if (!notice?.takeoverAttestation) {
          const at = Date.now();
          const before = foldTracker(tracker, at);
          // The card's state counts heartbeats, which the fold of tracker comments cannot see.
          const quiet = leaseOf(task, at)?.state;
          if (
            !notice ||
            !tracker.writers.some((login) => sameText(login, person.login)) ||
            !has(person, LEASE_TAKEOVER_PERMISSION) ||
            before.takeover ||
            (before.timing?.kind === "agent" && !board.leaseTakeoverAgent) ||
            (quiet !== "stale" && quiet !== "expired")
          )
            throw new RelayError("forbidden", "You cannot request a takeover on this claim.");
          const attested = {
            ...notice,
            takeoverAttestation: {
              commentId: notice.id,
              acceptedAt: iso(at),
              deadline: iso(at + takeoverPolicy.objectionSeconds * 1000),
              policy: takeoverPolicy,
            },
          };
          const comments = tracker.comments.map((entry) => (entry === notice ? attested : entry));
          const after = foldTracker({ ...tracker, comments }, at);
          if (
            !after.takeoverEvents?.some(
              (event) => event.id === notice.id && event.kind === "takeover_notice",
            )
          )
            throw new RelayError("forbidden", "The notice does not match the standing claim.");
          tracker.comments = comments;
          feedReleases(task, at);
          refreshAllHeads();
        }
      }
      sendJson(
        response,
        200,
        "LeaseTakeoverHistory",
        tracker?.comments.flatMap((entry) =>
          entry.takeoverAttestation ? [entry.takeoverAttestation] : [],
        ) ?? [],
      );
      return;
    }
    if (route === "/approval-requests" || route.startsWith("/approval-requests/")) {
      if (!approvalRequestsEnabled)
        throw new RelayError("not_found", "Approval requests are disabled.");
      if (query.has("asHandle"))
        throw new RelayError("forbidden", "Approval requests are unavailable to agents.");
      const { person } = caller;
      const [, , id, action] = route.split("/");
      const send = (record: StoredApproval) =>
        sendJson(response, 200, "ApprovalRequest", approvalView(person, record));
      const save = (record: StoredApproval) => {
        const before = approvalViews();
        approvalRecords.set(record.id, record);
        refreshAllHeads();
        notifyApprovalChanges(before);
        return send(record);
      };
      if (route === "/approval-requests" && method === "GET") {
        const taskId = query.get("taskId");
        const cursor = query.get("cursor");
        const limit = Number(query.get("limit") ?? 50);
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 100 ||
          (taskId !== null && !ID_PATTERN.test(taskId)) ||
          (cursor !== null && spec.check("ApprovalFingerprint", cursor))
        )
          throw new RelayError("malformed", "Invalid approval request page.");
        const rows = [...approvalRecords.values()]
          .filter(
            (record) =>
              canSeeApproval(person, record) &&
              (taskId === null || record.taskId === taskId) &&
              (cursor === null || record.id > cursor),
          )
          .sort((a, b) => a.id.localeCompare(b.id));
        const items = rows.slice(0, limit).map((record) => approvalView(person, record));
        return sendJson(response, 200, "ApprovalRequestPage", {
          items,
          ...(rows.length > limit && { nextCursor: items.at(-1)!.id }),
        });
      }
      if (route === "/approval-requests" && method === "POST") {
        const input = parseJson(body, "ApprovalRequestInput", true) as ApprovalRequestInput;
        const type = approvalTypes.get(input.type);
        const task = approvalTask(input);
        if (!type || !task || !taskAllowed(person, task))
          throw new RelayError("not_found", "Unknown approval type or task.");
        if (boardPartial) throw new RelayError("unavailable", "The change source is unavailable.");
        const change = approvalChange(task, input.changeUrl);
        if (!change || change.headSha !== input.head)
          throw new RelayError(
            "approval_head_changed",
            "The change no longer matches this request.",
          );
        const taskUrl = approvalTaskUrl(task);
        const repoUrl = new URL(input.changeUrl);
        repoUrl.pathname = repoUrl.pathname.split("/pull/")[0]!;
        const evidenceScopes = [repoUrl, new URL(taskUrl)];
        if (
          !input.evidence.every((value) => {
            const link = new URL(value);
            return (
              !link.username &&
              !link.password &&
              evidenceScopes.some((scope) => {
                const path = scope.pathname.replace(/\/+$/, "");
                return (
                  link.origin === scope.origin &&
                  (link.pathname === path || link.pathname.startsWith(path + "/"))
                );
              })
            );
          })
        )
          throw new RelayError("malformed", "Evidence must be within the repository or task.");
        const { type: typeId, projectKey, taskId, changeUrl, head, steps, evidence, risks } = input;
        const stepsDigest = sha256Hex(Buffer.from(JSON.stringify(steps)));
        const asker = personRef(person);
        const askerUrl = task.askerUrls?.get(asker.login);
        const binding = {
          type: typeId,
          projectKey,
          taskId,
          taskUrl,
          changeUrl,
          head,
          steps,
          stepsDigest,
          evidence,
          risks,
          asker: asker.id,
        };
        const encoded = Buffer.from(JSON.stringify(binding));
        if (encoded.length > 20000)
          throw new RelayError("malformed", "The approval binding is too large.");
        scanSecrets(binding, asker.login, askerUrl);
        const fingerprint = sha256Hex(encoded);
        const existing = approvalRecords.get(fingerprint);
        if (existing) return send(existing);
        const at = iso(Date.now());
        const auto =
          type.handling === "auto" &&
          type.autoRoles?.includes(person.role) &&
          has(person, type.permission);
        return save({
          ...input,
          id: fingerprint,
          fingerprint,
          taskUrl,
          stepsDigest,
          asker,
          ...(askerUrl !== undefined && { askerUrl }),
          createdAt: at,
          ...(auto && { decision: { outcome: "approved", decider: asker, fingerprint, at } }),
        });
      }
      const record = approvalRecords.get(id ?? "");
      if (!record || !canSeeApproval(person, record))
        throw new RelayError("not_found", "Unknown approval request.");
      if (method === "GET" && route === "/approval-requests/" + id) return send(record);
      if (
        method === "POST" &&
        action === "decide" &&
        route === "/approval-requests/" + id + "/decide"
      ) {
        const { outcome, fingerprint } = parseJson(
          body,
          "ApprovalDecisionInput",
          true,
        ) as ApprovalDecisionInput;
        const type = approvalTypes.get(record.type)!;
        if (!has(person, type.permission))
          throw new RelayError("role_permission_missing", "This role cannot decide the request.", {
            account: account(person),
            rule: type.permission,
          });
        if (fingerprint !== record.fingerprint)
          throw new RelayError("approval_binding_changed", "The request binding changed.");
        if (record.decision)
          throw new RelayError("approval_already_decided", "This request already has a decision.", {
            decider: record.decision.decider,
            outcome: record.decision.outcome,
          });
        if (record.staleAt)
          throw new RelayError(
            "approval_head_changed",
            "The change no longer matches this request.",
          );
        if (boardPartial) throw new RelayError("unavailable", "The change source is unavailable.");
        return save({
          ...record,
          decision: { outcome, fingerprint, decider: personRef(person), at: iso(Date.now()) },
        });
      }
      throw new RelayError("not_found", "Unknown approval request operation.");
    }
    if (route === "/roles" || route.startsWith("/roles/") || /^\/staff\/[^/]+\/role$/.test(route)) {
      const p = caller.person;
      if (!has(p, "relay.admin"))
        throw new RelayError(
          "role_permission_missing",
          "Role administration requires relay.admin.",
          { account: account(p), rule: "relay.admin" },
        );
      const [, resource, id, action] = route.split("/");
      const before = approvalRecords.size || personas ? approvalViews() : new Map<Person, string>();
      const holders = (id: string) =>
        [...people.values()].filter((person) => !person.removed && person.role === id);
      const detail = (id: string) => ({
        id,
        ...roles.get(id),
        ...(Object.hasOwn(roleTemplates, id) && { template: id }),
        memberCount: holders(id).length,
      });
      if (route === "/roles" && method === "GET")
        return sendJson(response, 200, "Roles", {
          items: [...roles.keys()].map(detail),
          catalog: roleCatalog,
        });
      if (!id) throw new RelayError("not_found", "Unknown role.");
      if (resource === "staff" && method === "PUT") {
        const { roleId } = parseJson(body, "RoleAssignment") as { roleId: string };
        const person = people.get(id),
          role = roles.get(roleId);
        if (!person || person.removed || !role)
          throw new RelayError("not_found", "Unknown person or role.");
        if (person.admission === "outside" && !role.forOutside)
          throw new RelayError("role_not_for_outside", "Choose a role for outside collaborators.");
        if (
          has(person, "relay.admin") &&
          !role.permissions["relay.admin"] &&
          ![...people.values()].some(
            (other) => !other.removed && other !== person && has(other, "relay.admin"),
          )
        )
          throw new RelayError("role_in_use", "Keep one administrator.");
        person.role = roleId;
      } else if (resource === "roles" && /^[a-z][a-z0-9_]{0,31}$/.test(id)) {
        if (method === "DELETE" && !action) {
          if (!roles.has(id)) throw new RelayError("not_found", "Unknown role.");
          if (holders(id).length)
            throw new RelayError("role_in_use", "Move members before removing this role.");
          if (!reviewPolicy && Object.hasOwn(roleTemplates, id))
            throw new RelayError("role_in_use", "Built-in templates cannot be removed.");
          roles.delete(id);
        } else {
          const role =
            method === "PUT" && !action
              ? parseRoleWrite(body, roles.get(id))
              : method === "POST" && action === "reset" && Object.hasOwn(roleTemplates, id)
                ? roleTemplates[id]
                : undefined;
          if (!role) throw new RelayError("not_found", "Unknown role operation.");
          if (!role.forOutside && holders(id).some((person) => person.admission === "outside"))
            throw new RelayError("role_not_for_outside", "Outside collaborators hold this role.");
          if (
            holders(id).some((person) => has(person, "relay.admin")) &&
            !role.permissions["relay.admin"] &&
            ![...people.values()].some(
              (person) => !person.removed && person.role !== id && has(person, "relay.admin"),
            )
          )
            throw new RelayError("role_in_use", "Keep one administrator.");
          roles.set(id, role);
        }
      } else throw new RelayError("not_found", "Unknown role operation.");
      for (const person of people.values()) admitToDefaultChannels(person);
      settleRequests();
      snapshotHeads.clear();
      capabilitiesRevision++;
      emit("roles.changed", "RolesChangedEvent", {}, null);
      settleApprovals();
      notifyApprovalChanges(before);
      if (resource === "roles" && method !== "DELETE")
        return sendJson(response, 200, "RoleDetail", detail(id));
      response.writeHead(204).end();
      return;
    }
    if (isPool) {
      const owner = caller.person.id;
      const host = caller.machine.facts.environmentId;
      const sandbox = /^\/pool\/sandboxes\/([^/]+)(\/extend)?$/.exec(route);
      if (route === "/pool/founder" && (method === "GET" || method === "POST")) {
        if (!has(caller.person, "pool.manage"))
          throw new RelayError("forbidden", "Requires pool.manage.");
        if (method === "POST") {
          const input = parseJson(body, "PoolFounderAction") as PoolFounderAction;
          if (input.action === "limits") pool.setLimits(input.requested);
          else if (input.action === "approve") pool.approve(input.requestId);
          else {
            const pairing = pairingById(input.pairingId);
            if (!pairing.poolHost || pairing.state !== "pending")
              throw new RelayError("not_found", "No pending host enrolment.");
            if (input.action === "refuse") refusePairing(pairing.id, "declined");
            else if (
              confirmPairing(pairing.id, input.code, { login: caller.person.login }) !== "approved"
            )
              throw new RelayError(
                "forbidden",
                "Host confirmation failed. Check the code with the admin.",
              );
          }
          refreshAllHeads();
        }
        const enrolments = [...pairings.values()]
          .filter((p) => {
            if (!p.poolHost) return false;
            settleExpiry(p);
            return p.state === "pending";
          })
          .map((p) => ({ pairingId: p.id, hostId: p.machine.environmentId }));
        return sendJson(response, 200, "PoolFounderView", {
          enrolments,
          hosts: pool.founderHosts(),
          requests: pool.requests(),
        });
      }
      if (!has(caller.person, "hub.pool")) throw new RelayError("not_found", "Pool unavailable.");
      if (method === "POST" && route === "/pool/hosts/personal/register") {
        const parent = caller.machine;
        if (
          !/^linux(?: |$)/i.test(parent.facts.os) ||
          parent.facts.sandbox.enabled ||
          parent.facts.poolHostId
        )
          throw new RelayError("not_offered", "Personal hosts require a joined Linux machine.");
        const { publicKey } = parseJson(body, "PoolPersonalRegistration") as { publicKey: string };
        const key = publicKeyFromBase64(publicKey);
        if (!key) throw new RelayError("malformed", "Invalid host public key.");
        const hostId = "personal-" + parent.id;
        pool.registerPersonal(hostId, owner, parent.id);
        const pairing: Pairing = {
          poolHost: true,
          id: randomId("pr"),
          code: "",
          publicKey: key,
          machine: { ...parent.facts, kind: "server", environmentId: hostId },
          networkIdentity: null,
          state: "pending",
          expiresAt: Date.now(),
          wrongCodes: 0,
        };
        finishApproval(pairing, caller.person);
        const host = machines.get(pairing.machineId ?? "");
        const token = host && reissueToken(host);
        if (!host || !token)
          throw new RelayError("forbidden", "Personal host registration was refused.");
        return sendJson(
          response,
          200,
          "PoolPersonalCredential",
          { hostId, personId: owner, machineId: host.id, token },
          { "cache-control": "no-store" },
        );
      }
      if (method === "GET" && route === "/pool")
        return sendJson(response, 200, "PoolView", pool.list(owner));
      if (method === "POST" && route === "/pool/workspaces") {
        requireFeatures("sharedMachines");
        const { hostId } = parseJson(body, "PoolWorkspaceRequest") as { hostId: string };
        const workspace = pool.ask(owner, hostId);
        refreshAllHeads();
        return sendJson(response, 200, "PoolWorkspace", workspace);
      }
      if (method === "POST" && route === "/pool/sandboxes") {
        requireFeatures("sharedMachines");
        const input = parseJson(body, "PoolSandboxRequest") as PoolSandboxRequest;
        return sendJson(
          response,
          200,
          "PoolSandbox",
          pool.enqueue(owner, input, {
            publicKey: rawPublicKey(caller.machine.publicKey),
            machineId: caller.machine.id,
            ...signingHeaders(request),
            bodyBase64: body.toString("base64"),
          }),
        );
      }
      if (sandbox?.[1]) {
        if (method === "GET" && !sandbox[2])
          return sendJson(response, 200, "PoolSandbox", pool.read(owner, sandbox[1]));
        if (method === "DELETE" && !sandbox[2])
          return sendJson(response, 200, "PoolSandbox", pool.cancel(owner, sandbox[1]));
        if (method === "POST" && sandbox[2]) {
          requireFeatures("sharedMachines");
          return sendJson(response, 200, "PoolSandbox", pool.extend(owner, sandbox[1]));
        }
      }
      if (method === "POST" && route === "/pool/hosts/facts") {
        const facts = parseJson(body, "PoolHostFacts") as PoolHostFacts;
        return sendJson(response, 200, "PoolPolicy", pool.report(host, facts));
      }
      if (method === "POST" && route === "/pool/hosts/next") {
        const { size } = parseJson(body, "PoolNextRequest") as PoolNextRequest;
        return sendJson(response, 200, "PoolNextResponse", pool.next(host, size));
      }
      if (method === "POST" && statePath?.[1])
        return sendJson(
          response,
          200,
          "PoolHostStateReceipt",
          pool.update(host, statePath[1], parseJson(body, "PoolStateUpdate") as PoolStateUpdate),
        );
    }

    if (route.startsWith("/chat/")) {
      if (
        !chatEnabled &&
        route !== "/chat/me/settings" &&
        route !== "/chat/agents/pause" &&
        route !== "/chat/pause" &&
        route !== "/chat/pause/personal" &&
        route !== "/chat/pause/company"
      )
        throw new RelayError("not_found", "Chat is disabled.");
      sweepWork();
      settleRequests();
      const { person } = caller;
      const [, , resource, id = "", action, memberId] = route.split("/");
      const pauseRoute = resource === "pause" || (resource === "agents" && id === "pause");
      if (!pauseRoute && route !== "/chat/me/settings") requireFeatures("teamChat");
      if (resource === "asks") requireFeatures("asks");
      if (resource === "handoffs") requireFeatures("handoffs");
      if (resource === "search") requireFeatures("companySearch");
      if (resource === "pins" || action === "pin") requireFeatures("pinnedChats");
      // Every ask this person is sent passes through the view of their own: a routed ask's agent is the answering owner's.
      const send = (schema: SchemaName, value: unknown) =>
        sendJson(
          response,
          200,
          schema,
          schema === "ChatAsk" ? askView(value as ChatAsk, person.id) : value,
        );
      if (route === "/chat/secret-patterns" && method === "GET") {
        if (!secretScan?.publishPatterns)
          throw new RelayError("not_found", "Chat pattern discovery is disabled.");
        if (body.length) throw new RelayError("malformed", "This request takes no body.");
        return send("ChatSecretPatterns", secretPatterns);
      }
      const owned = (id: string) => {
        const h = handles.get(id);
        if (!h || h.view.machine.id !== caller.machine.id || h.view.owner.id !== person.id)
          throw new RelayError("forbidden", "This machine does not own that agent.");
        return h;
      };
      const handleVisible = (h: ChatHandle) =>
        h.owner.id === person.id ||
        (has(person, "agents.mention") &&
          [...channels.values()].some(
            (c) => visible(c, person.id) && (c.members.has(h.owner.id) || c.members.has(h.id)),
          ));
      const reader = query.has("asHandle") ? owned(query.get("asHandle")!) : undefined;
      const baseCanRead = (c: Channel) =>
        reader
          ? (!!c.dmKey && c.members.has(reader.view.id)) ||
            (visible(c, person.id) &&
              (c.access.visibility === "public" ||
                c.members.has(reader.view.id) ||
                (!!c.dmKey &&
                  c.members.has(person.id) &&
                  ownersAllowingDmReads.has(person.id) &&
                  [...c.members].every((id) => people.has(id)))))
          : visible(c, person.id);
      /** An agent subscribed to a DM's lane reads that lane and nothing else, whatever the owner's DM-read switch says. */
      const dmLaneOnly = (c: Channel) =>
        !!reader && !!c.dmKey && !baseCanRead(c) && subscribed(c, reader.view.id);
      const canRead = (c: Channel) => baseCanRead(c) || dmLaneOnly(c);
      const canReadThread = (c: Channel, rootId: string) =>
        canRead(c) ||
        (visible(c, person.id) &&
          !c.dmKey &&
          !!reader &&
          !!follows.get(rootId)?.has(reader.view.id));
      const channelFor = (id: string) => {
        const c = channels.get(id);
        if (!c || !canRead(c)) throw new RelayError("not_found", "Unknown channel.");
        return c;
      };
      const mayMessage = (m: ChatMessage, c: Channel) =>
        m.lane === "agents" ? mayLane(c) : !dmLaneOnly(c);
      const messageFor = (id: string) => {
        const m = messages.get(id);
        if (!m || hidden(m, person.id)) throw new RelayError("not_found", "Unknown message.");
        if (!mayMessage(m, channelFor(m.conversationId)))
          throw new RelayError("not_found", "Unknown message.");
        return m;
      };
      /** Whether the caller may read this conversation's agent lane. */
      const mayLane = (c: Channel) =>
        reader ? subscribed(c, reader.view.id) : !outside(person.id);
      /** The `lane` read filter. A caller that may not read the agent lane gets 403 for `agents` when strict. */
      const lanePick = (c: Channel, strict: boolean): ((m: ChatMessage) => boolean) => {
        const asked = query.get("lane") ?? "people";
        if (!["people", "agents", "all"].includes(asked))
          throw new RelayError("malformed", "Choose people, agents or all.");
        if (asked !== "people" && !agentLaneEnabled)
          throw new RelayError("malformed", "This relay has no agent lane.");
        const may = mayLane(c);
        if (asked === "agents" && !may) {
          if (strict) throw new RelayError("forbidden", "The agent lane is not open to you.");
          return () => false;
        }
        return (m) =>
          m.lane === "agents" ? asked !== "people" && may : asked !== "agents" && !dmLaneOnly(c);
      };
      const laneMember = (c: Channel, id: string): ChatMember => {
        const m = member(id);
        if (!agentLaneEnabled || m.kind !== "agent" || outside(person.id)) return m;
        const description = laneSubs.get(c.id)?.get(id);
        return {
          ...m,
          agentLane: subscribed(c, id),
          ...(description !== undefined && subscribed(c, id) ? { description } : {}),
        };
      };
      const paged = <T>(rows: T[]) => {
        const { offset, limit } = pageParams(query);
        return page(rows, offset, limit);
      };
      const pauseChanged = (personId?: string) => {
        for (const stream of streams) {
          if (personId === undefined || stream.personId === personId)
            stream.response.write(`event: ${CHAT_PAUSE_CHANGED_EVENT}\ndata: {}\n\n`);
        }
      };
      const setPersonalPause = (value: boolean) => {
        if (value === paused.has(person.id)) return;
        if (value) paused.add(person.id);
        else paused.delete(person.id);
        holdQueued();
        for (const h of handles.values())
          if (h.view.owner.id === person.id) h.view = { ...h.view, paused: value };
        pauseChanged(person.id);
      };
      if (pauseResource && resource === "pause" && !action) {
        if (reader)
          throw new RelayError("forbidden", "Only the enrolled person can use pause controls.");
        if (!id && method === "GET")
          return send("RelayPauseState", { agentsPaused: paused.has(person.id), companyPaused });
        if (id === "personal" && method === "PUT") {
          const value = parseJson(body, "AgentPause") as { paused: boolean };
          setPersonalPause(value.paused);
          return send("AgentPause", value);
        }
      }
      if (
        method === "PUT" &&
        !action &&
        ((resource === "agents" && id === "pause") ||
          (pauseResource && resource === "pause" && id === "company"))
      ) {
        if (reader) throw new RelayError("forbidden", "Only an administrator can pause wakes.");
        if (outside(person.id) || !has(person, "relay.admin"))
          throw new RelayError("role_permission_missing", "Requires relay.admin.", {
            account: account(person),
            rule: "relay.admin",
          });
        const value = parseJson(body, "AgentPause") as { paused: boolean };
        if (companyPaused !== value.paused) {
          companyPaused = value.paused;
          holdQueued();
          pauseChanged();
        }
        return send("AgentPause", value);
      }
      const messageMentions = (text: string, card?: ChatMessage["card"]) => {
        if (
          Buffer.byteLength(text) > maxText ||
          (card && Buffer.byteLength(JSON.stringify(card)) > 4096)
        )
          throw new RelayError("too_large", "Message is too large.");
        const mentions: ChatMessage["mentions"][number][] = [];
        // A login can hold dots, and a final one ends the sentence.
        const tokens = text.match(/@[a-zA-Z0-9](?:[\w.-]*[\w-])?(?:\/[a-zA-Z0-9-]+)?/g);
        for (const mention of new Set(tokens ?? [])) {
          const name = mention.slice(1),
            p = peopleByLogin.get(name);
          const h = [...handles.values()].find((h) => label(h.view) === name);
          if (h && handleVisible(h.view)) mentions.push({ kind: "agent", id: h.view.id });
          else if (p && peopleAllowed(person, p.id)) mentions.push({ kind: "person", id: p.id });
        }
        if (mentions.length > 50) throw new RelayError("malformed", "Too many mentions.");
        return mentions;
      };
      if (
        reader &&
        !(
          (method === "GET" &&
            ["conversations", "threads", "search", "deliveries"].includes(resource ?? "")) ||
          (resource === "asks" && method === "POST" && action === "cancel") ||
          (resource === "messages" && action === "reactions")
        )
      )
        throw new RelayError("forbidden", "This call is unavailable to agents.");
      if (resource === "asks") {
        const all = [...messages.values()].filter(
          (m) =>
            m.ask && visible(channels.get(m.conversationId)!, person.id) && !hidden(m, person.id),
        );
        if (method === "GET" && !id) {
          const role = query.get("role"),
            state = query.get("state");
          const rows = all.flatMap((m) => {
            const a = m.ask!,
              mine = a.from.owner.id === person.id,
              target = askOwner(a) === person.id;
            if (
              !(role === "asker"
                ? mine
                : role === "owner" || role === "answerer"
                  ? target
                  : mine || target) ||
              (state && state !== a.state)
            )
              return [];
            return [
              a.state === "draft" && target
                ? { ...a, answer: drafts.get(a.id) }
                : askView(a, person.id),
            ];
          });
          return send("ChatAsks", paged(rows));
        }
        if (id && method === "POST") {
          // The asking owner may always end their own agent's ask, also one hidden from them.
          const m =
            all.find((m) => m.ask?.id === id) ??
            (action === "cancel"
              ? [...messages.values()].find(
                  (m) => m.ask?.id === id && m.ask.from.owner.id === person.id,
                )
              : undefined);
          if (!m?.ask) throw new RelayError("not_found", "Unknown question.");
          const a = m.ask,
            chosen = askHandle(a),
            // A routed ask with no agent yet still has its owner: they may decline or answer it themself.
            target =
              a.to.kind !== "person" ? { handle: chosen ?? "", owner: a.to.owner } : undefined;
          if ((action === "cancel" ? a.from.owner.id : askOwner(a)) !== person.id)
            throw new RelayError("forbidden", "This decision belongs to another owner.");
          const closed = () =>
            new RelayError("ask_closed", "This question has already moved.", {
              account: account(person),
              owner: personRef(person),
              asHandle: a.from.handle,
              decidedBy: a.decidedBy,
            });
          if (!activeAsk(a)) throw closed();
          const decidedBy = personRef(person);
          const mayAnswer = (asHandle?: string) => {
            if (!has(person, "agents.ask"))
              throw new RelayError("role_permission_missing", "Answering requires agents.ask.", {
                account: account(person),
                rule: "agents.ask",
                ...(asHandle && { asHandle }),
                owner: personRef(person),
              });
          };
          if (action === "cancel") {
            if (reader && reader.view.id !== a.from.handle)
              throw new RelayError("forbidden", "Only the asker can cancel.");
            return send(
              "ChatAsk",
              askView(
                changeAsk(
                  m,
                  { state: "cancelled", ...(!reader && { decidedBy }) },
                  reader && handleRef(reader.view),
                ),
                person.id,
              ),
            );
          }
          if (action === "target") {
            if (!agentAskRouting || a.to.kind !== "routed")
              throw new RelayError("malformed", "This question names its agent.");
            const choice = parseJson(body, "ChatAskTarget", true) as ChatAskTarget;
            // A route a Hub proposes on its own: the first one wins and any later one changes nothing.
            if (choice.ifUnset && a.to.handle !== undefined) return send("ChatAsk", a);
            if (a.state !== "waiting_owner") throw closed();
            const picked = handles.get(choice.handle);
            if (!picked || picked.view.owner.id !== person.id)
              throw new RelayError("not_found", "Choose one of your own agents.");
            if (companyPaused || paused.has(person.id))
              throw new RelayError("agent_ask_paused", "The target is paused.", {
                account: account(person),
                asHandle: picked.view.id,
                owner: personRef(person),
              });
            const c = channels.get(m.conversationId)!,
              root = messages.get(m.threadRootId ?? "");
            // The agent need not be a member, and the channel need not admit agents: its owner's Hub posts its
            // answer in the thread for it.
            if (!root || root.deleted || !rights(c, person).reply)
              throw new RelayError("agent_ask_no_home", "This agent cannot post here.", {
                account: account(person),
                asHandle: picked.view.id,
                owner: personRef(person),
              });
            const policy = policyFor(person.id);
            const sameOwner = a.from.owner.id === person.id;
            const own = sameOwner && (a.onBehalfOf.id === person.id || !outside(a.onBehalfOf.id));
            // Consent is read again now, not trusted from creation: the rule may have gone, and asks may be off.
            const asker = people.get(a.from.owner.id);
            // Off refuses another owner's agent, and this owner's own agent on a chain an outsider started.
            if (!own && (!agentAsksEnabled || policy.default === "off"))
              throw new RelayError(
                "agent_ask_off",
                "This owner does not take questions from other agents.",
                {
                  account: account(person),
                  owner: personRef(person),
                },
              );
            const stillMatches =
              !!asker && autoRuleMatches(asker, a.onBehalfOf.id, a.from.handle, a.kind, person.id);
            // The owner's machine accepts by rule: the relay checks the setting, the mark and the rule again.
            if (
              choice.byRule &&
              (own || policy.autoDecision !== "owner_machine" || !a.ruleMatch || !stillMatches)
            )
              throw new RelayError(
                "auto_accept_scope",
                "Automatic acceptance requires a current rule, the setting that lets your machine decide, and a question that matched it. You can still accept manually.",
                { account: account(person), owner: personRef(person) },
              );
            // With the relay deciding, the creation-time hint is read again now.
            const byRule =
              choice.byRule === true ||
              (a.byRule === true && policy.autoDecision === "relay" && stillMatches);
            const next = changeAsk(
              m,
              {
                to: { ...a.to, handle: picked.view.id },
                ...(own || byRule
                  ? {
                      state: "open" as const,
                      mode: "answer" as const,
                      ...(byRule && { byRule: true, reason: "auto_accepted" }),
                    }
                  : // The rule is gone: the owner's pick and click decide.
                    a.byRule
                    ? { byRule: false }
                    : {}),
              },
              // The choice is the owner's own: no line in the shared thread says who or what was picked.
              undefined,
              false,
            );
            if (byRule)
              systemMessage(
                c,
                a.taskRef,
                "ask_auto_accepted",
                "Auto-accepted by " + person.login + "'s rule.",
                root,
                undefined,
                { actor: personRef(person), askId: a.id, byRule: true },
              );
            return send("ChatAsk", next);
          }
          if (target && action === "decision") {
            if (a.state !== "waiting_owner") throw closed();
            const decision = parseJson(body, "ChatDecision", true) as ChatDecision;
            if ("byRule" in decision) {
              // The owner's machine accepts a `ruleMatch` ask. Everything is read again here, not trusted.
              if (!target.handle)
                throw new RelayError("malformed", "Choose the agent that answers first.");
              if (companyPaused || paused.has(person.id))
                throw new RelayError("agent_ask_paused", "The target is paused.", {
                  account: account(person),
                  asHandle: target.handle,
                  owner: personRef(person),
                });
              const policy = policyFor(person.id);
              const asker = people.get(a.from.owner.id);
              if (!agentAsksEnabled || policy.default === "off")
                throw new RelayError(
                  "agent_ask_off",
                  "This owner does not take questions from other agents.",
                  { account: account(person), owner: personRef(person) },
                );
              if (
                policy.autoDecision !== "owner_machine" ||
                !a.ruleMatch ||
                !asker ||
                !autoRuleMatches(asker, a.onBehalfOf.id, a.from.handle, a.kind, person.id)
              )
                throw new RelayError(
                  "auto_accept_scope",
                  "Automatic acceptance requires a current rule, the setting that lets your machine decide, and a question that matched it. You can still accept manually.",
                  { account: account(person), owner: personRef(person) },
                );
              const c = channels.get(m.conversationId)!,
                root = messages.get(m.threadRootId ?? "");
              const next = changeAsk(
                m,
                { state: "open", mode: "answer", byRule: true, reason: "auto_accepted" },
                undefined,
                false,
              );
              if (root)
                systemMessage(
                  c,
                  a.taskRef,
                  "ask_auto_accepted",
                  "Auto-accepted by " + person.login + "'s rule.",
                  root,
                  undefined,
                  { actor: personRef(person), askId: a.id, byRule: true },
                );
              return send("ChatAsk", next);
            }
            if ("decline" in decision) scanSecrets(decision.reason);
            if ("decline" in decision)
              return send(
                "ChatAsk",
                changeAsk(m, { state: "declined", reason: decision.reason, decidedBy }),
              );
            if (!target.handle)
              throw new RelayError("malformed", "Choose the agent that answers first.");
            if (companyPaused || paused.has(person.id))
              throw new RelayError("agent_ask_paused", "The target is paused.", {
                account: account(person),
                asHandle: target.handle,
                owner: personRef(person),
              });
            if (a.kind === "review" && decision.allow === "draft")
              throw new RelayError("malformed", "Reviews return findings directly.");
            if (decision.allow === "always") {
              // The second case waits only because of its chain: a rule naming yourself is empty.
              if (
                outside(a.from.owner.id) ||
                (a.from.owner.id === person.id && outside(a.onBehalfOf.id))
              )
                throw new RelayError(
                  "auto_accept_scope",
                  "An outside collaborator's ask needs your click each time.",
                  { account: account(person), owner: personRef(person) },
                );
              const policy = policyFor(person.id);
              policies.set(person.id, {
                ...policy,
                auto: [
                  ...policy.auto,
                  { from: { person: a.from.owner }, kinds: decision.kinds ?? [a.kind] },
                ],
              });
            }
            return send(
              "ChatAsk",
              changeAsk(m, {
                state: "open",
                mode: decision.allow === "draft" ? "draft" : "answer",
                decidedBy,
              }),
            );
          }
          if (target && action === "confirm") {
            if (a.state !== "draft") throw closed();
            const confirm = parseJson(body, "ChatConfirm", true) as ChatConfirm;
            if (confirm.post) {
              mayAnswer();
              scanSecrets(confirm.text);
            }
            const answer = drafts.get(id)!;
            drafts.delete(id);
            return send(
              "ChatAsk",
              changeAsk(
                m,
                confirm.post
                  ? {
                      state: "answered",
                      answer: { ...answer, text: confirm.text ?? answer.text },
                      decidedBy,
                    }
                  : { state: "declined", decidedBy },
              ),
            );
          }
          if (target && action === "answer") {
            const input = parseJson(body, "ChatAnswer", true) as ChatAnswer;
            if (input.asHandle) {
              if (owned(input.asHandle).view.id !== target.handle)
                throw new RelayError("forbidden", "Only the target handle may answer.");
              if (a.state !== "open") throw closed();
            } else if (a.state !== "waiting_owner") throw closed();
            const agent = input.asHandle ? handleRef(handles.get(input.asHandle)!.view) : undefined;
            const move = (patch: Partial<ChatAsk>) =>
              changeAsk(m, { ...patch, ...(!agent && { decidedBy }) }, agent);
            if (input.receipt && input.receipt.handle !== target.handle)
              throw new RelayError("malformed", "Receipt belongs to another handle.");
            scanSecrets(
              "none" in input ? input.reason : input.text,
              "choice" in input ? input.choice : undefined,
              input.receipt?.tools,
              "findings" in input ? input.findings : undefined,
            );
            const prose =
              "none" in input
                ? [input.reason]
                : [input.text, input.choice, ...(input.findings ?? []).map(({ text }) => text)];
            if (prose.some((value) => Buffer.byteLength(value ?? "") > maxText))
              throw new RelayError("too_large", "Chat text is too large.");
            if ("none" in input)
              return send("ChatAsk", move({ state: "unanswered", reason: input.reason }));
            // Not for `none`, which gives no answer: the Hub must always be able to end an open ask.
            mayAnswer(input.asHandle);
            const receipts = input.receipt ? [...a.receipts, input.receipt] : a.receipts;
            if (a.kind === "review") {
              if (!input.verdict || !input.headSha)
                throw new RelayError("malformed", "Provide the review verdict and head.");
              const facts = reviewFacts(a.pr!);
              // The sweep has ended a review whose pull request left a whole board, so this board is partial.
              if (!facts.tasks.length)
                throw new RelayError(
                  "unavailable",
                  "The board was not read whole. Try again later.",
                );
              const reviewer = people.get(target.owner.id)!;
              if (refusesSameOwner && isMaker(facts, reviewer)) {
                // The refusal keeps this change. The relay ends the review, so nobody decided it.
                changeAsk(m, { state: "orphaned", reason: "review_same_owner", receipts });
                throw new RelayError(
                  "review_same_owner",
                  reviewer.login +
                    " opened this pull request or holds its task now, so this review is closed.",
                  {
                    account: account(person),
                    owner: personRef(reviewer),
                    asHandle: input.asHandle,
                  },
                );
              }
              if (!sameText(input.headSha, a.pr!.headSha) || headMoved(a, facts))
                return send("ChatAsk", move({ state: "unanswered", reason: "head_moved" }));
            }
            const { text, choice, verdict, findings } = input;
            if (
              findings &&
              (!reviewPolicy ||
                a.kind !== "review" ||
                verdict !== "findings" ||
                findings.some(
                  ({ text, severity }) =>
                    !text.trim() ||
                    (severity !== undefined && !reviewPolicy.severities.includes(severity)),
                ))
            )
              throw new RelayError(
                "malformed",
                "Choose a severity allowed by company review settings.",
              );
            const round = a.kind === "review" && a.pr ? reviewRound(a.pr, true) : undefined;
            const headSha = input.headSha?.toLowerCase();
            if (!(text ?? choice)?.trim()) throw new RelayError("malformed", "Provide an answer.");
            if (choice && !a.choices.includes(choice))
              throw new RelayError("malformed", "Choose an offered answer.");
            const answer = {
              text: text ?? choice!,
              ...(choice && { choice }),
              ...(verdict && { verdict }),
              ...(headSha && { headSha }),
              ...(findings && { findings }),
              by: input.asHandle ?? decidedBy,
            };
            if (a.mode === "draft") {
              drafts.set(id, answer);
              return send("ChatAsk", move({ state: "draft", receipts }));
            }
            return send(
              "ChatAsk",
              move({
                state: "answered",
                answer,
                receipts,
                ...(round !== undefined && { reviewRound: round }),
              }),
            );
          }
        }
      }
      if (resource === "handoffs") {
        if (!handoffsEnabled) throw new RelayError("not_found", "Hand-offs are disabled.");
        const state = query.get("state"),
          role = query.get("role");
        const rows = [...handoffs.values()].filter(
          (h) =>
            (h.from.id === person.id || h.to.id === person.id) && recordAllowed(person, h.taskId),
        );
        if (method === "GET" && !id)
          return send(
            "ChatHandoffs",
            paged(
              rows.filter(
                (h) =>
                  (!state || h.state === state) &&
                  (role === "giver"
                    ? h.from.id === person.id
                    : role === "receiver"
                      ? h.to.id === person.id
                      : true),
              ),
            ),
          );
        if (method === "POST" && !id) {
          const input = parseJson(body, "ChatNewHandoff") as ChatNewHandoff;
          if (input.asHandle) owned(input.asHandle);
          if (input.receipt && input.receipt.handle !== input.asHandle)
            throw new RelayError("malformed", "A receipt must name the offering handle.");
          const fail = (code: ErrorCode) => {
            throw new RelayError(code, "Hand-off refused: " + code, {
              rule: code === "role_permission_missing" ? "agents.ask" : code,
              account: account(person),
              owner: personRef(person),
              asHandle: input.asHandle,
            });
          };
          if (!has(person, "agents.ask")) fail("role_permission_missing");
          const key = JSON.stringify([person.id, input.asHandle, input.key]);
          const prior = handoffs.get(offerKeys.get(key) ?? "");
          if (prior) {
            if (prior.taskId !== input.taskId || prior.to.id !== input.to.id)
              fail("handoff_key_reused");
            return send("Handoff", prior);
          }
          const task = boardTasks.find((t) => t.id === input.taskId);
          if (!task || !taskAllowed(person, task))
            throw new RelayError("not_found", "Unknown task.");
          if (leaseOf(task, Date.now())?.holder.id !== person.id) fail("handoff_not_holder");
          const to = people.get(input.to.id);
          if (!to || to.removed || to.id === person.id || !taskAllowed(to, task))
            throw new RelayError(
              "handoff_cannot_take",
              "Choose a receiver who can take the task.",
              { account: account(person), owner: personRef(person), asHandle: input.asHandle },
            );
          if (
            [...handoffs.values()].some(
              (h) => h.taskId === task.id && ["offered", "accepted"].includes(h.state),
            )
          )
            fail("handoff_open");
          let rootId = input.threadRootId;
          let taken = false;
          if (rootId) {
            const root = messageFor(rootId),
              channel = channels.get(root.conversationId)!;
            if (
              root.deleted ||
              root.threadRootId ||
              !rights(channel, person).reply ||
              !visible(channel, to.id)
            )
              throw new RelayError("forbidden", "Choose a shared hand-off thread.");
          } else {
            // The task's own thread, when it is safe and both people can use it. Otherwise none.
            const own = safeThread(task.id),
              channel = own && channels.get(own.conversationId)!;
            if (own && rights(channel!, person).reply && visible(channel!, to.id)) {
              rootId = own.id;
              taken = true;
            }
          }
          const now = Date.now();
          const h: Handoff = {
            id: randomId("ho"),
            fromMachineId: caller.machine.id,
            ...(rootId && { threadRootId: rootId }),
            taskId: task.id,
            receipts: input.receipt ? [input.receipt] : [],
            to: personRef(to),
            from: personRef(person),
            note: input.note,
            ...(input.asHandle && { fromHandle: input.asHandle }),
            ...(input.branch && { branch: input.branch }),
            ...(input.headSha && { headSha: input.headSha }),
            state: "offered",
            createdAt: iso(now),
            expiresAt: iso(
              now + (input.expiresInSeconds ?? handoffLimits.expireAfterSeconds) * 1000,
            ),
          };
          handoffs.set(h.id, h);
          offerKeys.set(key, h.id);
          if (taken) takenThreads.add(h.id);
          handoffEvent(
            h,
            "handoff_offered",
            person.login + " offered the task to " + to.login + ".",
            { actor: h.from, to: h.to, handoffId: h.id, state: "offered" },
          );
          notifyWork(to.id);
          return send("Handoff", handoffs.get(h.id));
        }
        if (method === "POST" && id && action) {
          const h = rows.find((h) => h.id === id);
          if (!h) throw new RelayError("not_found", "Unknown hand-off.");
          if ((action === "withdraw" ? h.from : h.to).id !== person.id)
            throw new RelayError("forbidden", "This decision belongs to another owner.");
          if (action === "withdraw" && h.state === "accepted") {
            const task = boardTasks.find((t) => t.id === h.taskId);
            if (task && leaseOf(task, Date.now())?.state === "incomplete")
              throw new RelayError("unavailable", "The lease is incomplete. Try again later.");
          }
          if (
            h.state !== "offered" &&
            !(action === "withdraw" && h.state === "accepted" && h.step === "waiting_release")
          )
            throw new RelayError("handoff_closed", "This offer has already moved.", {
              account: account(person),
              owner: personRef(person),
              asHandle: h.fromHandle,
            });
          if (action === "accept") {
            const input = parseJson(body, "HandoffAccept") as HandoffAccept;
            if (input.receipt) owned(input.receipt.handle);
            if (input.machineId && machines.get(input.machineId)?.personId !== person.id)
              throw new RelayError("forbidden", "Choose your own machine.");
            if (input.byRule) {
              const policy = policyFor(person.id);
              if (
                !input.machineId ||
                input.machineId !== caller.machine.id ||
                policy.default === "off" ||
                paused.has(person.id) ||
                companyPaused ||
                !policy.auto.some(
                  (r) =>
                    "person" in r.from &&
                    r.from.person.id === h.from.id &&
                    r.kinds.some((k) => k === "handoff"),
                )
              ) {
                throw new RelayError(
                  "auto_accept_scope",
                  "Automatic acceptance requires a current rule naming the giver, an eligible machine and unpaused agents. You can still accept manually.",
                  { account: account(person), owner: personRef(person) },
                );
              }
            }
            return send(
              "Handoff",
              moveHandoff(
                h,
                {
                  ...(input.machineId && { machineId: input.machineId }),
                  ...(input.newThread && { newThread: true }),
                  ...(input.byRule && { byRule: true }),
                  receipts: input.receipt ? [...h.receipts, input.receipt] : h.receipts,
                  state: "accepted",
                  step: "waiting_release",
                },
                input.byRule
                  ? "Auto-accepted by " + person.login + "'s rule."
                  : person.login + " accepted the hand-off.",
                personRef(person),
              ),
            );
          }
          if (action === "decline" || action === "withdraw") {
            const input = parseJson(body, "HandoffReason") as { reason?: string };
            if (action === "decline" && !input.reason?.trim())
              throw new RelayError("malformed", "Give a reason for declining.");
            return send(
              "Handoff",
              moveHandoff(
                h,
                { ...input, state: action === "decline" ? "declined" : "withdrawn" },
                person.login +
                  (action === "decline" ? " declined" : " withdrew") +
                  " the hand-off.",
                personRef(person),
              ),
            );
          }
        }
      }

      if (resource === "handles") {
        if (method === "GET" && !id)
          return send(
            "ChatHandles",
            paged(
              [...handles.values()]
                .map((h) => ({ ...h.view, paused: held(h.view.owner.id) }))
                .filter(handleVisible)
                .map((h) =>
                  agentLaneEnabled
                    ? {
                        ...h,
                        kind: h.kind ?? ("agent" as const),
                        ...(outside(person.id)
                          ? {}
                          : {
                              lanes: [...channels.values()]
                                .filter((c) => c.members.has(person.id) && subscribed(c, h.id))
                                .map((c) => {
                                  const description = laneSubs.get(c.id)?.get(h.id);
                                  return {
                                    conversationId: c.id,
                                    ...(description !== undefined ? { description } : {}),
                                  };
                                }),
                            }),
                      }
                    : h,
                ),
            ),
          );
        if (method === "DELETE" && id && !action) {
          const handle = owned(id);
          retiredHandles.set(id, handle.view);
          personas?.endAgentSession(id);
          handles.delete(id);
          for (const conversationId of laneSubs.keys()) endLaneSubscription(conversationId, id);
          for (const channel of channels.values())
            if (channel.members.delete(id) && channel.dmKey) channel.archived = true;
          for (const d of deliveries.values())
            if (d.row.handleId === id && ["claimed", "pending"].includes(d.row.state))
              d.row = { ...d.row, state: "expired" };
          sweepWork();
          response.writeHead(204).end();
          return;
        }
        if (method === "PUT" && id) {
          const data = parseJson(body, "ChatRegister") as ChatRegister;
          const existing = handles.has(id) ? owned(id) : undefined;
          const recipe = data.kind === "recipe";
          if (recipe && !agentLaneEnabled)
            throw new RelayError("malformed", "This relay has no recipes.");
          if (
            data.machineId !== caller.machine.id ||
            (existing &&
              ((data.threadRef ?? "") !== existing.threadRef ||
                (existing.view.kind === "recipe") !== recipe))
          )
            throw new RelayError("forbidden", "Choose an agent on this machine.");
          if (data.name && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(data.name))
            throw new RelayError(
              "malformed",
              "Use a short name with lowercase letters, numbers and hyphens.",
            );
          const claimName = recipe
            ? data.name!
            : data.provider +
              "-" +
              data
                .threadRef!.replace(/^thread[:_-]?/i, "")
                .replace(/[^a-zA-Z0-9._-]/g, "")
                .slice(0, 8);
          const shortName = data.name ?? existing?.view.shortName;
          const view: ChatHandle = {
            id,
            claimName,
            ...(shortName ? { shortName } : {}),
            owner: { id: person.id, login: person.login },
            machine: { id: data.machineId, label: caller.machine.facts.label },
            provider: data.provider,
            reachable: true,
            paused: held(person.id),
            ...(recipe ? { kind: "recipe" as const } : {}),
            wake:
              data.wake ??
              existing?.view.wake ??
              (recipe
                ? "owner"
                : (wakeDefaults.get(person.id) ?? (reviewPolicy ? "owner" : "everyone"))),
          };
          if ([...handles.values()].some((h) => h.view.id !== id && label(h.view) === label(view)))
            throw new RelayError("malformed", "That chat name is taken.");
          handles.set(id, { threadRef: data.threadRef ?? "", view });
          return send("ChatHandle", view);
        }
      }
      if (resource === "me" && id === "agents" && action === "wake" && method === "PUT") {
        const { wake } = parseJson(body, "ChatWakeSetting") as { wake: ChatHandle["wake"] };
        for (const h of handles.values())
          if (h.view.owner.id === person.id) h.view = { ...h.view, wake };
        response.writeHead(204).end();
        return;
      }
      if (resource === "deliveries" || resource === "inbox") {
        const notDelivered = (d: ChatDelivery) => {
          const original = messages.get(d.messageId)!;
          // A routed ask's agent is the owner's pick, which the asker is not told: the line names no one.
          const routed = d.reason === "ask" && original.ask?.to.kind === "routed";
          const note: ChatMessage = {
            id: randomId("m"),
            conversationId: original.conversationId,
            ...(original.threadRootId ? { threadRootId: original.threadRootId } : {}),
            seq: ++chatSeq,
            kind: "system",
            systemEvent: "not_delivered",
            ...(original.lane ? { lane: original.lane } : {}),
            detail: {
              ...(!routed && { actor: handleRef(handles.get(d.handleId)!.view) }),
              ...((d.reason === "ask" || d.reason === "ask_result") &&
                original.ask && { askId: original.ask.id }),
            },
            author: { kind: "system" },
            text: routed
              ? "Not delivered: the agent could not be reached."
              : "Not delivered: " + label(handles.get(d.handleId)!.view) + " could not be reached.",
            mentions: [],
            reactions: [],
            replyCount: 0,
            createdAt: iso(Date.now()),
            deleted: false,
          };
          messages.set(note.id, note);
          chatChange(channels.get(note.conversationId)!, {
            kind: "message.created",
            seq: note.seq,
            message: note,
          });
        };
        const now = (options.deliveryClock ?? Date.now)();
        for (const d of deliveries.values()) {
          if (d.row.state !== "pending" && d.row.state !== "claimed") continue;
          if (Date.parse(d.row.expiresAt) <= now) {
            d.row = { ...d.row, state: "expired" };
            if (d.row.wakes) notDelivered(d.row);
          } else if (d.row.state === "claimed" && now - d.claimedAt >= 600000)
            d.row = { ...d.row, state: "pending" };
        }
        holdQueued();
        // An ask carries how its owner chose to have it answered.
        const answerModeOf = (row: ChatDelivery) =>
          agentAsksEnabled && row.reason === "ask"
            ? {
                answerMode: {
                  mode: policyFor(person.id).answerMode ?? ("read_only" as const),
                  source: "owner" as const,
                },
              }
            : {};
        if (resource === "inbox") {
          if (method !== "POST" || id) throw new RelayError("not_found", "Unknown inbox call.");
          const { asHandle } = parseJson(body, "ChatAct") as ChatAct;
          owned(asHandle);
          const items = [...deliveries.values()]
            .filter(
              (d) =>
                d.row.handleId === asHandle &&
                !d.row.wakes &&
                d.row.state === "pending" &&
                deliveryReadable(d.row, person),
            )
            .slice(0, 100)
            .map((d) => {
              d.row = { ...d.row, message: messages.get(d.row.messageId)!, state: "consumed" };
              return {
                ...answerModeOf(d.row),
                ...d.row,
                message: redact(d.row.message, person.id),
              };
            });
          if (items.length)
            emit(
              "needs.changed",
              "NeedsChangedEvent",
              { at: iso(now), count: personalNeeds(person).length },
              person.id,
            );
          return send("ChatDeliveries", { items, nextCursor: null });
        }
        const current = (row: ChatDelivery) => ({
          ...answerModeOf(row),
          ...row,
          message: redact(messages.get(row.messageId)!, person.id),
        });
        if (method === "GET" && !id)
          return send(
            "ChatDeliveries",
            paged(
              [...deliveries.values()]
                .map((d) => d.row)
                .filter(
                  (d) =>
                    deliveryReadable(d, person) &&
                    d.wakes &&
                    d.machineId === caller.machine.id &&
                    (!reader || d.handleId === reader.view.id) &&
                    ["pending", "claimed"].includes(d.state),
                )
                .map(current),
            ),
          );
        if (method === "POST" && id) {
          const act = parseJson(body, action === "refuse" ? "ChatRefuse" : "ChatAct") as
            | ChatAct
            | ChatRefuse;
          owned(act.asHandle);
          const d = deliveries.get(id);
          if (!d || !deliveryReadable(d.row, person) || d.row.handleId !== act.asHandle)
            throw new RelayError("forbidden", "This delivery belongs to another agent.");
          const state =
            action === "claim" && d.row.wakes && ["pending", "claimed"].includes(d.row.state)
              ? "claimed"
              : action === "consume" && d.row.state === "claimed"
                ? "consumed"
                : action === "refuse" && ["pending", "claimed"].includes(d.row.state)
                  ? "refused"
                  : undefined;
          if (!state) throw new RelayError("malformed", "This delivery has already closed.");
          d.row = { ...d.row, state };
          d.claimedAt = now;
          if (state === "refused") {
            notDelivered(d.row);
            const refused = messages.get(d.row.messageId)!;
            if (d.row.reason === "ask" && refused.ask?.state === "open")
              changeAsk(refused, { state: "unanswered", reason: "not_delivered" });
          }
          return send("ChatDelivery", current(d.row));
        }
      }
      if (resource === "progress" && method === "GET" && !reader) {
        return send(
          "ChatActiveProgress",
          paged(
            [...messages.values()].flatMap((m) => {
              const h = m.author.kind === "agent" && handles.get(m.author.id);
              return h &&
                !hidden(m, person.id) &&
                h.view.machine.id === caller.machine.id &&
                (m.progress?.state === "working" || m.progress?.state === "stale")
                ? [{ threadRef: h.threadRef, handleId: h.view.id, message: redact(m, person.id) }]
                : [];
            }),
          ),
        );
      }
      if (
        (resource === "messages" && action === "progress" && method === "PUT") ||
        (resource === "asks" && !id && method === "POST")
      ) {
        const progress =
          resource === "messages"
            ? (parseJson(body, "ChatWriteProgress", true) as ChatWriteProgress)
            : undefined;
        const ask = progress ? undefined : (parseJson(body, "ChatNewAsk", true) as ChatNewAsk);
        if (ask?.kind === "review") requireFeatures("reviewRequests", "providerIntegrations");
        const h = owned((progress ?? ask)!.asHandle).view;
        scanSecrets(
          progress?.text,
          progress?.steps,
          ask?.question,
          ask?.context,
          ask?.doneWhen,
          ask?.choices,
          ask?.receipt?.tools,
        );
        if (
          [
            progress?.text,
            ask?.question,
            ask?.context,
            ask?.doneWhen,
            ...(ask?.choices ?? []),
            ...(progress?.steps ?? []).flatMap(({ title, state }) => [title, state]),
          ].some((value) => Buffer.byteLength(value ?? "") > maxText)
        )
          throw new RelayError("too_large", "Chat text is too large.");
        if (progress && Buffer.byteLength(JSON.stringify(progress.steps ?? [])) > 4096)
          throw new RelayError("too_large", "The progress steps are too large.");
        const found = messages.get(ask?.threadRootId ?? id);
        const root = found && !hidden(found, person.id) ? found : undefined;
        let c = channels.get(root?.conversationId ?? id);
        const target = ask?.to.kind === "agent" ? handles.get(ask.to.handle)?.view : undefined;
        const routed = ask?.to.kind === "routed";
        const to = target
          ? people.get(target.owner.id)
          : ask?.to.kind === "person" || ask?.to.kind === "routed"
            ? (people.get(ask.to.person) ?? peopleByLogin.get(ask.to.person))
            : undefined;
        if (routed && !agentAskRouting) throw new RelayError("malformed", "Routed asks are off.");
        if ((ask?.to.kind === "agent" || routed) && !root)
          throw new RelayError("agent_ask_no_home", "Choose a shared thread.", {
            asHandle: h.id,
            owner: personRef(person),
            account: account(person),
          });
        // For a new ask, as the relay does: its input, the open-ask limit, then the permission.
        if (ask && !postKeys.has(JSON.stringify([h.id, ask.key]))) {
          if (
            (ask.to.kind === "person" && (ask.kind === "review" || ask.parentAskId)) ||
            !ask.question.trim() ||
            (ask.receipt && ask.receipt.handle !== h.id)
          )
            throw new RelayError("malformed", "Check the question and its receipt.");
          if (
            [...messages.values()].filter(
              (m) => m.author.kind === "agent" && m.author.id === h.id && m.ask && activeAsk(m.ask),
            ).length >= (limits?.rate.openAsks ?? 5)
          )
            throw new RelayError("rate_limited", "Answer or cancel an open question first.");
          if (ask.to.kind === "person" && !has(person, "agents.ask"))
            throw new RelayError("role_permission_missing", "Asking requires agents.ask.", {
              account: account(person),
              rule: "agents.ask",
              asHandle: h.id,
              owner: personRef(person),
            });
        }
        // A person the owner cannot see answers like one who does not exist.
        if (
          ask &&
          (!to || to.removed || (ask.to.kind !== "agent" && !peopleAllowed(person, to.id)))
        )
          throw new RelayError("not_found", "Choose a current staff member.");
        if (ask && !ask.threadRootId && to) {
          if (
            !dmAllowed(person, new Set([person.id, to.id])) ||
            (to.admission === "outside" && to.id !== person.id)
          )
            throw new RelayError("chat_dm_restricted", "These participants cannot open a DM.", {
              account: account(person),
              rule: "dm.start",
              asHandle: h.id,
              owner: personRef(person),
            });
          const dmKey = JSON.stringify([h.id, to.id].sort());
          c = [...channels.values()].find((c) => c.dmKey === dmKey);
          if (!c) {
            c = {
              id: randomId("c"),
              dmKey,
              name: "",
              purpose: "",
              access: channelAccess("private"),
              managers: new Set(),
              agents: "allowed",
              archived: false,
              members: new Set([h.id, to.id]),
            };
            channels.set(c.id, c);
          }
        }
        if (
          !c ||
          c.archived ||
          c.agents === "off" ||
          (!c.dmKey &&
            (!rights(c, person).reply ||
              (c.agents === "mentions_only" &&
                !(
                  root &&
                  [...messages.values()].some(
                    (m) =>
                      (m.threadRootId ?? m.id) === (root.threadRootId ?? root.id) &&
                      m.mentions.some((t) => t.id === h.id),
                  )
                )))) ||
          (to && !visible(c, to.id)) ||
          (c.access.visibility === "private" &&
            !c.members.has(h.id) &&
            !(root && follows.get(root.threadRootId ?? root.id)?.has(h.id)))
        )
          throw new RelayError(
            target || routed ? "agent_ask_no_home" : "forbidden",
            routed && c?.agents === "off"
              ? "This channel does not admit agents. Ask in a channel that does."
              : "This agent cannot post here.",
            { account: account(person), asHandle: h.id, owner: personRef(person) },
          );
        const rootId = root?.kind === "progress" ? root.threadRootId : root?.id;
        if ((root && root.threadRootId && root.kind !== "progress") || (!root && !c.dmKey))
          throw new RelayError("malformed", "Choose a thread or the top of a DM.");
        const prior =
          progress &&
          [...messages.values()].find(
            (m) =>
              m.author.kind === "agent" &&
              m.author.id === h.id &&
              m.conversationId === c.id &&
              m.threadRootId === rootId &&
              (m.progress?.state === "working" || m.progress?.state === "stale"),
          );
        if (root?.kind === "progress" && (!prior || prior.id !== root.id))
          throw new RelayError("malformed", "This progress message is already closed.");
        if (prior && progress?.state === "working") {
          const now = Date.now();
          const recent = (progressEdits.get(prior.id) ?? []).filter((at) => now - at < 10_000);
          if (recent.length >= 10) {
            response.setHeader("retry-after", Math.ceil((recent[0]! + 10_000 - now) / 1000));
            throw new RelayError("rate_limited", "Wait before updating this progress again.");
          }
          progressEdits.set(prior.id, [...recent, now]);
        }
        const key = ask && JSON.stringify([h.id, ask.key]);
        if (key && postKeys.has(key)) {
          const prior = messages.get(postKeys.get(key)!);
          const priorAsk = prior?.ask;
          if (!priorAsk) throw new RelayError("malformed", "This key already belongs to a post.");
          if (hidden(prior, person.id)) throw new RelayError("not_found", "Unknown question.");
          return send("ChatAsk", askView(priorAsk, person.id));
        }
        // Nobody asks, or is asked, about what they could not read. The asking side comes first and gets the same
        // words, whether or not the work exists. A review's pull request keeps its own rules.
        if (ask && to) {
          const homeTask = root && taskLines.get(root.id);
          const named = {
            taskRef: ask.taskRef,
            pr: ask.kind === "review" ? undefined : ask.pr,
          };
          const unseen = "The person asked cannot see what this question is about.";
          const origin = [...messages.values()].find((m) => m.ask?.id === ask.parentAskId)?.ask
            ?.onBehalfOf.id;
          const refusal = ![person.id, ...(origin ? [origin] : [])].every((id) =>
            maySeeNamed(id, named),
          )
            ? unseen
            : homeTask && !maySee(to.id, homeTask)
              ? "Choose a thread the person asked can see."
              : maySeeNamed(to.id, named)
                ? undefined
                : unseen;
          if (refusal) {
            if (boardPartial)
              throw new RelayError("unavailable", "The board was not read whole. Try again later.");
            throw new RelayError("not_found", refusal, {
              account: account(person),
              asHandle: h.id,
              owner: personRef(person),
            });
          }
        }
        let row: ChatAsk | undefined;
        if (ask && to) {
          const from = { handle: h.id, owner: personRef(person) };
          const reject = (code: ErrorCode) => {
            throw new RelayError(code, "Ask refused: " + code, {
              rule: code === "role_permission_missing" ? "agents.ask" : code,
              account: account(person),
              asHandle: h.id,
              owner: from.owner,
            });
          };
          const kind = ask.kind ?? "question";
          const all = [...messages.values()].flatMap((m) => (m.ask ? [{ m, ask: m.ask }] : []));
          const parent = all.find((r) => r.ask.id === ask.parentAskId)?.ask;
          if (ask.parentAskId && (!parent || parent.state !== "open" || askHandle(parent) !== h.id))
            reject("agent_ask_cycle");
          const origin = parent?.onBehalfOf ?? from.owner;
          const depth = (parent?.depth ?? 0) + 1;
          // What this owner's agents have spent on one person. For an outside collaborator it
          // includes the questions put to that person.
          const pair = all.filter(
            (r) =>
              r.ask.from.owner.id === person.id &&
              askOwner(r.ask) === to.id &&
              (r.ask.to.kind !== "person" || outside(person.id)),
          );
          const pairCapped = () =>
            pair.filter((r) => activeAsk(r.ask)).length >= askLimits.pairOpen ||
            pair.filter((r) => Date.now() - Date.parse(r.ask.createdAt) < 86400000).length >=
              askLimits.pairPerDay;
          // The repeated-question checks count only asks the caller may read, so they tell of no hidden one.
          const declinedRecently = () =>
            pair.some(
              (r) =>
                !hidden(r.m, person.id) &&
                r.ask.state === "declined" &&
                r.ask.question === ask.question &&
                Date.now() - Date.parse(r.ask.closedAt!) < askLimits.declineCooloffSeconds * 1000,
            );
          let auto = false;
          let routedAuto = false;
          let ruleMatch = false;
          let ownAsk = false;
          let round: number | undefined;
          if (target || routed) {
            if (
              !rights(c, people.get(origin.id)!).reply ||
              !has(people.get(origin.id)!, "agents.ask")
            )
              reject("role_permission_missing");
            if (!agentAsksEnabled || (kind === "review" && !reviewsEnabled)) reject("not_found");
            if (
              (ask.timeoutSeconds ?? askLimits.defaultTimeoutSeconds) > askLimits.maxTimeoutSeconds
            )
              reject("malformed");
            if (!has(person, "agents.ask")) reject("role_permission_missing");
            if (
              !root ||
              root.deleted ||
              // A routed ask has no agent yet, and the one chosen need not be a member of the channel.
              (target && !agentMayPostIn(c, root, target.id)) ||
              !visible(c, origin.id) ||
              !rights(c, to).reply
            )
              reject("agent_ask_no_home");
            if (!has(to, "agents.ask"))
              throw new RelayError(
                "role_permission_missing",
                "The asked agent's owner cannot answer without agents.ask.",
                {
                  rule: "agents.ask",
                  account: account(person),
                  asHandle: h.id,
                  owner: from.owner,
                  ...(target && { targetHandle: target.id }),
                  targetOwner: to.login,
                },
              );
            if (paused.has(to.id) || companyPaused) reject("agent_ask_paused");
            const policy = policyFor(to.id);
            const sameOwner = person.id === to.id;
            // One owner's agents need no consent, except on a chain another outsider started.
            ownAsk = sameOwner && (origin.id === to.id || !outside(origin.id));
            if (policy.default === "off" && !ownAsk) reject("agent_ask_off");
            if (depth > askLimits.maxDepth) reject("agent_ask_depth");
            for (let a = parent; a; a = all.find((r) => r.ask.id === a?.parentAskId)?.ask)
              if (target && a.from.handle === target.id) reject("agent_ask_cycle");
            if (!sameOwner && pairCapped()) reject("agent_ask_capped");
            if (
              all.filter(
                (r) =>
                  !hidden(r.m, person.id) &&
                  r.m.threadRootId === root?.id &&
                  (target
                    ? r.ask.to.kind === "agent" && r.ask.to.handle === target.id
                    : r.ask.to.kind === "routed" && r.ask.to.owner.id === to.id) &&
                  r.ask.question === ask.question,
              ).length >= askLimits.sameQuestion
            )
              reject("agent_ask_circle");
            if (declinedRecently()) reject("agent_ask_declined_recently");
            if (kind === "review") {
              const facts = reviewFacts(ask.pr!);
              const parties = [person, to, people.get(origin.id)!];
              if (!facts.tasks.length && boardPartial)
                throw new RelayError(
                  "unavailable",
                  "The board was not read whole. Try again later.",
                );
              if (
                !facts.tasks.length ||
                !parties.every((p) => facts.tasks.some((t) => taskAllowed(p, t)))
              )
                throw new RelayError("not_found", "Unknown pull request.");
              if (facts.closed) reject("malformed");
              if (refusesSameOwner && isMaker(facts, to)) reject("review_same_owner");
              round = reviewRound(ask.pr!, false);
              if (
                all.some(
                  (r) =>
                    activeAsk(r.ask) &&
                    r.ask.to.kind === "agent" &&
                    r.ask.to.owner.id === to.id &&
                    r.ask.kind === "review" &&
                    r.ask.pr!.tracker === ask.pr!.tracker &&
                    sameText(r.ask.pr!.host, ask.pr!.host) &&
                    sameText(r.ask.pr!.repo, ask.pr!.repo) &&
                    r.ask.pr!.number === ask.pr!.number &&
                    sameText(r.ask.pr!.headSha, ask.pr!.headSha),
                )
              )
                reject("agent_ask_capped");
            }
            const hops = agentHops.get(root!.id) ?? 0;
            if (hops >= (limits?.rate.hopCap ?? 4))
              throw new RelayError("rate_limited", "Ask a person to continue this thread.");
            // A routed ask counts the person as its target.
            const pairKey = JSON.stringify([root!.id, ...[target?.id ?? to.id, h.id].sort()]);
            const recent = (pairWrites.get(pairKey) ?? []).filter((t) => Date.now() - t < 60000);
            if (recent.length >= (limits?.rate.pairPerMinute ?? 20))
              throw new RelayError("rate_limited", "Wait before asking this agent again.");
            // An ask is one hop and one pair write. Its answer and result are neither.
            pairWrites.set(pairKey, [...recent, Date.now()]);
            agentHops.set(root!.id, hops + 1);
            // A routed ask waits for its owner's Hub to choose the agent, which then applies any rule.
            const matched =
              (!!target || routed) &&
              !sameOwner &&
              autoRuleMatches(person, origin.id, h.id, kind, to.id);
            // With the owner's machine deciding, a match only marks the ask, which waits for that machine.
            ruleMatch = matched && policy.autoDecision === "owner_machine";
            auto = matched && !!target && policy.autoDecision === "relay";
            // A rule that opens a routed ask is marked now. It takes effect when the owner's Hub chooses the agent.
            routedAuto = matched && routed && policy.autoDecision === "relay";
          } else if (outside(person.id) && to.id !== person.id) {
            // An outsider's agent asks only whom its owner could DM, within the ask limits.
            if (!dmAllowed(person, new Set([person.id, to.id])))
              throw new RelayError("chat_dm_restricted", "These participants cannot open a DM.", {
                account: account(person),
                rule: "dm.start",
                asHandle: h.id,
                owner: from.owner,
              });
            if (pairCapped()) reject("agent_ask_capped");
            if (
              all.filter(
                (r) =>
                  !hidden(r.m, person.id) &&
                  r.m.conversationId === c.id &&
                  r.m.threadRootId === rootId &&
                  r.ask.to.kind === "person" &&
                  r.ask.to.person.id === to.id &&
                  r.ask.question === ask.question,
              ).length >= askLimits.sameQuestion
            )
              reject("agent_ask_circle");
            if (declinedRecently()) reject("agent_ask_declined_recently");
          }
          row = {
            id: randomId("a"),
            from,
            onBehalfOf: origin,
            kind,
            ...(kind === "review" &&
              reviewPolicy &&
              ask.pr && {
                ...(round !== undefined && { reviewRound: round }),
                ...(reviewPolicy.sameOwner === "warn" &&
                  isMaker(reviewFacts(ask.pr), to) && { sameOwnerWarning: true }),
              }),
            to: target
              ? { kind: "agent", handle: target.id, owner: personRef(to) }
              : routed
                ? { kind: "routed", owner: personRef(to), conversationId: c.id }
                : { kind: "person", person: personRef(to) },
            question: ask.question,
            choices: ask.choices ?? [],
            depth,
            receipts: ask.receipt ? [ask.receipt] : [],
            createdAt: iso(Date.now()),
            expiresAt: iso(
              Date.now() +
                (ask.timeoutSeconds ??
                  (target || routed ? askLimits.defaultTimeoutSeconds : 604800)) *
                  1000,
            ),
            state: routed || (target && !ownAsk && !auto) ? "waiting_owner" : "open",
            ...(auto
              ? { reason: "auto_accepted", mode: "answer" as const, byRule: true as const }
              : routedAuto
                ? { reason: "auto_accepted", byRule: true as const }
                : {}),
            ...(ruleMatch && { ruleMatch: true as const }),
            ...(ask.context !== undefined && { context: ask.context }),
            ...(ask.doneWhen && { doneWhen: ask.doneWhen }),
            ...(ask.pr && { pr: { ...ask.pr, headSha: ask.pr.headSha.toLowerCase() } }),
            ...(ask.taskRef && { taskRef: ask.taskRef }),
            ...(ask.parentAskId && { parentAskId: ask.parentAskId }),
          };
        }
        const m: ChatMessage = {
          id: prior ? prior.id : randomId("m"),
          conversationId: c.id,
          ...(rootId ? { threadRootId: rootId } : {}),
          seq: prior ? prior.seq : ++chatSeq,
          author: {
            kind: "agent",
            id: h.id,
            provider: h.provider,
            ownerLogin: person.login,
            handle: label(h),
          },
          kind: progress ? "progress" : "ask",
          text: progress?.text ?? ask!.question,
          ...(progress ? { progress: { state: progress.state, steps: progress.steps ?? [] } } : {}),
          ...(row && { ask: row }),
          ...(ask?.taskRef && { taskRef: ask.taskRef }),
          ...(root?.lane ? { lane: root.lane } : {}),
          mentions: [],
          replyCount: prior ? prior.replyCount : 0,
          reactions: [],
          createdAt: prior ? prior.createdAt : iso(Date.now()),
          deleted: false,
        };
        messages.set(m.id, m);
        if (m.ask?.kind === "review") sawHead(m.ask, reviewFacts(m.ask.pr!));
        if (key) postKeys.set(key, m.id);
        if (!prior && rootId) {
          const parent = messages.get(rootId)!;
          messages.set(rootId, {
            ...parent,
            replyCount: parent.replyCount + 1,
            lastReplyAt: m.createdAt,
          });
        }
        chatChange(c, {
          seq: prior ? ++chatSeq : m.seq,
          kind: prior ? "message.edited" : "message.created",
          message: m,
        });
        if (target && m.ask?.reason === "auto_accepted")
          systemMessage(
            c,
            ask?.taskRef,
            "ask_auto_accepted",
            "Auto-accepted by " + target.owner.login + "'s rule.",
            root,
            undefined,
            { actor: { ...target.owner }, askId: m.ask!.id, byRule: true },
          );
        if (m.ask && target) askDelivery(m, target.id, "ask");
        return m.ask ? send("ChatAsk", askView(m.ask, person.id)) : send("ChatMessage", m);
      }
      if (resource === "messages" && action === "promote" && method === "POST") {
        requireFeatures("reviewRequests", "providerIntegrations");
        if (options.promote === false || body.length)
          throw new RelayError("forbidden", "Promotion is unavailable.");
        const m = messageFor(id);
        if (m.deleted) throw new RelayError("not_found", "Unknown message.");
        const thread = m.threadRootId ? "thread=" + m.threadRootId + "&" : "";
        return send("ChatPromotion", {
          text: m.text,
          link: "/channels/" + m.conversationId + "?" + thread + "message=" + m.id,
        });
      }
      if (resource === "search" && method === "GET") {
        if (options.search === false)
          throw new RelayError("forbidden", "Message search is unavailable.");
        // A caller that can read no agent lane anywhere (an agent subscribed to none, an outside
        // collaborator) is refused `lane=agents`, as a read of one conversation is.
        if (
          query.get("lane") === "agents" &&
          agentLaneEnabled &&
          (reader ? ![...channels.values()].some((c) => mayLane(c)) : outside(person.id))
        )
          throw new RelayError("forbidden", "The agent lane is not open to you.");
        const q = query.get("q") ?? "";
        if (Buffer.byteLength(q) > 256 || q.split(/[\s\u0085]+/u).filter(Boolean).length > 16)
          throw new RelayError("search_query_too_long", "Search for fewer words.");
        const tokens = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
        if (!tokens.length) throw new RelayError("malformed", "Enter a search term or filter.");
        const words = tokens.filter((t) => !/^(in|from|is|kind|has|task|before|after):/.test(t));
        const filters = tokens.filter((t) => !words.includes(t));
        const tokenize = (text: string) =>
          text
            .normalize("NFD")
            .replace(/\p{M}/gu, "")
            .toLowerCase()
            .match(/[\p{L}\p{N}]+/gu) ?? [];
        const terms = words.flatMap(tokenize);
        const results = [...messages.values()].reverse().flatMap((m) => {
          const c = channels.get(m.conversationId)!;
          if (
            m.deleted ||
            hidden(m, person.id) ||
            !canReadThread(c, m.threadRootId ?? m.id) ||
            !lanePick(c, false)(m) ||
            m.kind === "progress" ||
            m.kind === "system"
          )
            return [];
          const text = m.text.toLowerCase();
          const indexed = new Set(tokenize(text));
          if ((words.length && !terms.length) || !terms.every((t) => indexed.has(t))) return [];
          const author = m.author;
          const chip =
            m.taskRef ?? (m.threadRootId ? messages.get(m.threadRootId)?.taskRef : undefined);
          const ref = chip && maySee(person.id, chip) ? chip : undefined;
          const matches = filters.every((filter) => {
            const [key, value] = filter.split(":");
            switch (key) {
              case "in":
                return !c.dmKey && "#" + c.name.toLowerCase() === value;
              case "from":
                return author.kind === "person"
                  ? "@" + author.login.toLowerCase() === value
                  : author.kind === "agent" && author.handle.toLowerCase() === value;
              case "is":
                return value === (author.kind === "person" ? "human" : author.kind);
              case "kind":
                return m.kind === value;
              case "has":
                return value === "task" && !!ref;
              case "task":
                return !!ref && boardTasks.some((t, i) => t.id === ref && "#" + (i + 1) === value);
              case "before":
              case "after": {
                if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
                return key === "before"
                  ? Date.parse(m.createdAt) < Date.parse(value)
                  : Date.parse(m.createdAt) >= Date.parse(value);
              }
              default:
                return false;
            }
          });
          if (!matches) return [];
          const conversationName = c.dmKey
            ? [...c.members]
                .map(member)
                .map((m) => (m.kind === "person" ? m.login : m.handle))
                .join(", ")
            : "#" + c.name;
          const start = Math.max(0, text.indexOf(words[0] ?? "") - 60);
          return [
            {
              messageId: m.id,
              conversationId: c.id,
              conversationName,
              author,
              createdAt: m.createdAt,
              threadRootId: m.threadRootId,
              snippet: m.text.slice(start, start + 240),
            },
          ];
        });
        return send("ChatSearch", paged(results));
      }
      if (resource === "me" && id === "settings" && !action) {
        const badSource = (): never => {
          throw new RelayError("auto_accept_scope", "Choose a permitted source for this rule.", {
            account: account(person),
            owner: personRef(person),
          });
        };
        const currentSettings = (): ChatSettings => ({
          agentAsks: {
            ...(agentAsksEnabled && { answerMode: "read_only" as const }),
            ...policyFor(person.id),
          },
          agentsPaused: paused.has(person.id),
          agentWakeDefault: wakeDefaults.get(person.id) ?? (reviewPolicy ? "owner" : "everyone"),
          agentsReadMyDms: ownersAllowingDmReads.has(person.id),
        });
        const sourceOf = ({ from }: AgentAskRule) =>
          "person" in from
            ? "person:" + from.person.id
            : "agent" in from
              ? "agent:" + from.agent
              : "role:" + from.role.id;
        const checkSource = ({ from }: AgentAskRule) => {
          const role = "role" in from ? roles.get(from.role.id) : undefined;
          const allowed =
            "person" in from
              ? mayAutoAcceptFrom(people.get(from.person.id))
              : "agent" in from
                ? mayAutoAcceptFrom(people.get(handles.get(from.agent)?.view.owner.id ?? ""))
                : role &&
                  (!role.forOutside || (reviewPolicy && role.permissions["agents.autoAccepted"]));
          if (!allowed) badSource();
        };
        const setDmReads = (allowed: boolean) => {
          if (allowed === ownersAllowingDmReads.has(person.id)) return;
          if (allowed) ownersAllowingDmReads.add(person.id);
          else ownersAllowingDmReads.delete(person.id);
          for (const c of channels.values())
            if (c.dmKey && c.members.has(person.id))
              chatChange(c, {
                kind: "conversation.updated",
                seq: ++chatSeq,
                refId: c.id,
                conversationId: c.id,
              });
        };
        if (method === "GET") return send("ChatSettings", currentSettings());
        if (method === "PATCH" && (agentAskPolicyPatch || pauseResource)) {
          const patch = parseJson(body, "ChatSettingsPatch") as ChatSettingsPatch;
          const edit = patch.agentAskPolicyEdit;
          if (edit !== undefined && !agentAskPolicyPatch)
            throw new RelayError("not_found", "Scoped ask policy editing is unavailable.");
          const policy = policyFor(person.id);
          if (edit?.kind === "default") {
            policies.set(person.id, { ...policy, default: edit.value });
          } else if (edit?.kind === "limits") {
            if (edit.answerMode !== undefined && !agentAsksEnabled)
              throw new RelayError(
                "malformed",
                "This relay does not support changing answer permissions.",
              );
            const { kind: _kind, ...limits } = edit;
            policies.set(person.id, { ...policy, ...limits });
          } else if (edit?.kind === "autoDecision") {
            policies.set(person.id, { ...policy, autoDecision: edit.value });
          } else if (edit?.kind === "rule") {
            const { rule } = edit;
            const source = sourceOf(rule);
            const kinds = new Set<AgentAskRule["kinds"][number]>(rule.kinds);
            if (edit.add) {
              checkSource(rule);
              for (const existing of policy.auto)
                if (sourceOf(existing) === source)
                  for (const kind of existing.kinds) kinds.delete(kind);
              const added: AgentAskRule =
                "person" in rule.from
                  ? { from: { person: rule.from.person }, kinds: [...kinds] }
                  : rule;
              if (kinds.size) policies.set(person.id, { ...policy, auto: [...policy.auto, added] });
            } else {
              const auto = policy.auto.flatMap((existing): AgentAskRule[] => {
                if (sourceOf(existing) !== source) return [existing];
                if (!("person" in existing.from)) return [];
                const remaining = existing.kinds.filter((kind) => !kinds.has(kind));
                return remaining.length
                  ? [{ from: { person: existing.from.person }, kinds: remaining }]
                  : [];
              });
              policies.set(person.id, { ...policy, auto });
            }
          }
          if (patch.agentWakeDefault !== undefined)
            wakeDefaults.set(person.id, patch.agentWakeDefault);
          if (patch.agentsReadMyDms !== undefined) setDmReads(patch.agentsReadMyDms);
          return send("ChatSettings", currentSettings());
        }
        if (method === "PUT") {
          let raw: Partial<ChatSettings>;
          try {
            raw = JSON.parse(body.toString());
          } catch {
            throw new RelayError("malformed", "Invalid settings.");
          }
          if (
            Array.isArray(raw?.agentAsks?.auto) &&
            raw.agentAsks.auto.some(
              (rule) =>
                rule?.from &&
                typeof rule.from === "object" &&
                Array.isArray(rule.kinds) &&
                !("person" in rule.from) &&
                rule.kinds.some((k: unknown) => k !== "question"),
            )
          )
            badSource();
          const settings = parseJson(body, "ChatSettings") as ChatSettings;
          // Only a new source is checked: a stored one that has since gone must not block a save.
          const stored = new Set(policyFor(person.id).auto.map(sourceOf));
          for (const rule of settings.agentAsks.auto)
            if (!stored.has(sourceOf(rule))) checkSource(rule);
          const { answerMode } = policyFor(person.id);
          // A save that leaves the answer mode out keeps the owner's choice.
          policies.set(person.id, { ...(answerMode && { answerMode }), ...settings.agentAsks });
          setPersonalPause(settings.agentsPaused);
          wakeDefaults.set(person.id, settings.agentWakeDefault);
          setDmReads(settings.agentsReadMyDms);
          return send("ChatSettings", currentSettings());
        }
      }
      if (resource === "changes" && method === "GET" && !id) {
        const after = query.get("after") ?? "";
        if (!/^\d+$/.test(after) || !Number.isSafeInteger(Number(after)))
          throw new RelayError("malformed", "Expected a change sequence.");
        const { limit } = pageParams(query);
        const rows = changes.filter(
          (row) =>
            row.value.seq > Number(after) &&
            (!row.person || row.person === person.id) &&
            visible(row.channel, person.id) &&
            !("messageId" in row.value && hidden(messages.get(row.value.messageId)!, person.id)) &&
            !(
              reader &&
              "messageId" in row.value &&
              !mayMessage(messages.get(row.value.messageId)!, row.channel)
            ),
        );
        const items = rows.slice(0, limit).map(({ value }) =>
          "messageId" in value
            ? {
                kind: value.kind,
                seq: value.seq,
                message: messageView(messageFor(value.messageId), person.id),
              }
            : value,
        );
        return send("ChatChanges", {
          items,
          nextSeq: rows.length > limit ? items.at(-1)?.seq : chatSeq,
          resync: Number(after) > chatSeq,
        });
      }
      const deny = (code: ErrorCode, rule: string, c?: Channel, handle?: string): never => {
        throw new RelayError(
          code,
          "Refused for " + person.login + " (" + roleOf(person).name + "): " + rule,
          {
            account: account(person),
            rule,
            ...(c && { conversationId: c.id }),
            ...(handle && { asHandle: handle, owner: personRef(person) }),
          },
        );
      };
      const changed = (c: Channel, kind: "request.updated" | "access.updated", refId: string) => {
        chatChange(c, { kind, refId, conversationId: c.id, seq: ++chatSeq });
        for (const viewer of people.values())
          if (!viewer.removed && rights(c, viewer).manage)
            emit(
              "needs.changed",
              "NeedsChangedEvent",
              { at: iso(Date.now()), count: personalNeeds(viewer).length },
              viewer.id,
            );
      };
      if (resource === "requests") {
        const r = requests.get(id),
          c = r && channels.get(r.conversationId);
        if (!c || !r || (r.requester.id !== person.id && !rights(c, person).manage))
          throw new RelayError("not_found", "Unknown request.");
        if (r.state !== "pending")
          throw new RelayError("chat_request_closed", "This request is " + r.state + ".", {
            closedBy: r.closedBy,
          });
        if (method === "DELETE" && !action && r.requester.id === person.id) r.state = "cancelled";
        else if (
          method === "POST" &&
          rights(c, person).manage &&
          (action === "approve" || action === "decline")
        ) {
          if (action === "approve" && c.members.size >= maxMembers)
            throw new RelayError("capacity", "Channel is full.");
          r.state = action === "approve" ? "approved" : "declined";
          if (r.state === "approved") c.members.add(r.requester.id);
          else declinedAt.set(cursorKey(r.requester.id, c.id), Date.now());
        } else deny("chat_manage_restricted", "Only managers decide requests.", c);
        r.closedBy = personRef(person);
        changed(c, "request.updated", r.id);
        return send("ChatJoinRequest", r);
      }
      if (resource === "directory" && method === "GET")
        return send(
          "ChatConversations",
          paged(
            [...channels.values()]
              .filter(
                (c) =>
                  !c.dmKey &&
                  !c.members.has(person.id) &&
                  (visible(c, person.id) || has(person, "channels.directoryAll")),
              )
              .map((c) => channelView(c, person)),
          ),
        );
      if (resource === "conversations" && !id) {
        if (method === "GET")
          return send(
            "ChatConversations",
            paged(
              [...channels.values()].filter(canRead).map((c) => {
                const view = channelView(c, person);
                if (!reader) return view;
                const { laneView: _laneView, ...me } = view.me;
                return { ...view, me };
              }),
            ),
          );
        if (method === "POST") {
          const input = parseJson(body, "ChatCreate") as ChatCreate;
          if (input.kind === "dm") {
            if (input.members.some((id) => personas?.has(id)))
              deny("chat_dm_restricted", "Personas cannot use direct messages.");
            const members = new Set([person.id, ...input.members]);
            if (
              members.size < 2 ||
              members.size > 8 ||
              [...members].some(
                (id) => !handles.has(id) && (!people.has(id) || people.get(id)?.removed),
              ) ||
              ([...members].some((id) => handles.has(id)) && members.size !== 2)
            )
              throw new RelayError("malformed", "Choose two to eight staff members.");
            if ([...members].some((id) => handles.get(id)?.view.kind === "recipe"))
              throw new RelayError("malformed", "A recipe takes no direct messages.");
            if (!dmAllowed(person, members))
              deny("chat_dm_restricted", "The participants cannot start this DM.");
            const dmKey = JSON.stringify([...members].sort());
            const existing = [...channels.values()].find((c) => c.dmKey === dmKey);
            if (existing) return send("ChatConversation", channelView(existing, person));
            const c: Channel = {
              dmKey,
              id: randomId("c"),
              name: "",
              purpose: "",
              access: channelAccess("private"),
              managers: new Set(),
              agents: [...members].some((id) => handles.has(id)) ? "allowed" : "off",
              archived: false,
              members,
            };
            channels.set(c.id, c);
            chatChange(c, {
              kind: "conversation.updated",
              seq: ++chatSeq,
              refId: c.id,
              conversationId: c.id,
            });
            return send("ChatConversation", channelView(c, person));
          }
          if ([...channels.values()].filter((c) => !c.dmKey).length >= (limits?.maxChannels ?? 500))
            throw new RelayError("malformed", "The company has reached its channel limit.");
          if ((input.managers?.length ?? 0) > (limits?.maxManagers ?? 199))
            throw new RelayError("malformed", "There are too many channel managers.");
          if (Buffer.byteLength(input.purpose ?? "") > maxText)
            throw new RelayError("too_large", "The channel purpose is too large.");
          if ([...channels.values()].some((c) => c.name === input.name))
            throw new RelayError("malformed", "This channel name is taken.");
          const access = input.access ?? channelAccess(input.template);
          if (
            !has(
              person,
              access.visibility === "public" ? "channels.createPublic" : "channels.createPrivate",
            ) ||
            (access.outsiders !== "none" && !has(person, "channels.openToOutside"))
          )
            deny("role_permission_missing", "This role cannot create that channel.");
          const managers = new Set([person.id, ...(input.managers ?? []).map((m) => m.id)]);
          for (const id of managers) {
            const target = people.get(id);
            if (!target || target.removed || !peopleAllowed(person, id))
              throw new RelayError("not_found", "Unknown manager.");
            if (target.admission === "outside" && access.outsiders === "none")
              deny("chat_outsiders_not_allowed", "This channel does not allow outsiders.");
          }
          if (managers.size > maxMembers)
            throw new RelayError("capacity", "The initial members exceed the channel limit.");
          const c: Channel = {
            ...input,
            access,
            managers,
            agents:
              input.agents ??
              (input.template === "announcement"
                ? "off"
                : ["community", "shared"].includes(input.template ?? "")
                  ? "mentions_only"
                  : "allowed"),
            purpose: input.purpose ?? "",
            id: "c_" + NodeCrypto.randomUUID(),
            members: new Set(managers),
            archived: false,
          };
          channels.set(c.id, c);
          chatChange(c, {
            kind: "conversation.updated",
            seq: ++chatSeq,
            refId: c.id,
            conversationId: c.id,
          });
          return send("ChatConversation", channelView(c, person));
        }
      }
      if (resource === "conversations" && id) {
        const candidate = channels.get(id);
        const directoryManager =
          candidate &&
          !visible(candidate, person.id) &&
          !candidate.dmKey &&
          has(person, "channels.directoryAll") &&
          rights(candidate, person).manage &&
          !reader &&
          ((!action && method === "PATCH") ||
            (action === "members" && memberId === person.id && method === "PUT"));
        const c = directoryManager ? candidate : channelFor(id);
        const agentRead =
          method === "GET" && (action === "messages" || (action === "members" && !memberId));
        if (reader && !agentRead)
          throw new RelayError("forbidden", "Choose a conversation to read.");
        if (action === "pin" && !memberId && (method === "PUT" || method === "DELETE")) {
          if (!pinsEnabled) throw new RelayError("not_found", "Not found.");
          if (!c.members.has(person.id))
            deny("chat_not_member", "Join the channel before you pin it.", c);
          if (method === "PUT" && c.archived)
            throw new RelayError("forbidden", "An archived conversation cannot be pinned.");
          const key = cursorKey(person.id, c.id);
          if (pins.has(key) !== (method === "PUT")) {
            if (method === "PUT") pins.set(key, { person: person.id, channel: c, order: ++pinSeq });
            else pins.delete(key);
            chatChange(
              c,
              { kind: "settings.updated", seq: ++chatSeq, refId: id, conversationId: id },
              person.id,
            );
          }
          response.writeHead(204).end();
          return;
        }
        // A DM's participants are fixed. Its agent lane subscriptions and the view choice are not.
        if (
          c.dmKey &&
          method !== "GET" &&
          action !== "settings" &&
          !(action === "members" && handles.has(memberId ?? ""))
        )
          throw new RelayError("forbidden", "DM participants are fixed.");
        if (action === "requests") {
          if (method === "GET" && rights(c, person).manage)
            return send(
              "ChatJoinRequests",
              paged(
                [...requests.values()].filter(
                  (r) => r.conversationId === id && r.state === "pending",
                ),
              ),
            );
          if (method !== "POST" || !rights(c, person).request)
            deny("chat_manage_restricted", "This request is unavailable.", c);
          const input = parseJson(body, "ChatRequestInput") as { note?: string };
          const existing = pendingRequest(c, person);
          if (existing) return send("ChatJoinRequest", existing);
          const last = declinedAt.get(cursorKey(person.id, c.id));
          if (
            (last && Date.now() - last < declineCooldown) ||
            [...requests.values()].filter(
              (r) => r.requester.id === person.id && r.state === "pending",
            ).length >= maxPending
          )
            throw new RelayError("rate_limited", "Try again after the request limit clears.");
          const row: JoinRequest = {
            id: randomId("r"),
            conversationId: id,
            requester: personRef(person),
            createdAt: iso(Date.now()),
            state: "pending",
            ...input,
          };
          requests.set(row.id, row);
          changed(c, "request.updated", row.id);
          return send("ChatJoinRequest", row);
        }
        if (action === "managers" && memberId && (method === "PUT" || method === "DELETE")) {
          if (!rights(c, person).manage)
            deny("chat_manage_restricted", "Only managers change channel managers.", c);
          if (!people.has(memberId) || !c.members.has(memberId))
            throw new RelayError("not_found", "Unknown channel member.");
          if (method === "PUT") c.managers.add(memberId);
          else if (c.managers.has(memberId) && c.managers.size === 1)
            deny("chat_manage_restricted", "Keep one channel manager.", c);
          else c.managers.delete(memberId);
          changed(c, "access.updated", id);
          response.writeHead(204).end();
          return;
        }
        if (action === "settings" && method === "PUT") {
          if (!c.members.has(person.id))
            throw new RelayError("forbidden", "Join the channel first.");
          let raw: unknown;
          try {
            raw = JSON.parse(body.toString("utf8"));
          } catch {
            raw = undefined;
          }
          // A body of only `laneView` changes the view and nothing else. It is all a DM accepts.
          const viewOnly =
            typeof raw === "object" &&
            raw !== null &&
            Object.keys(raw).length === 1 &&
            "laneView" in raw;
          if (c.dmKey && !viewOnly) throw new RelayError("forbidden", "DM participants are fixed.");
          if (viewOnly) {
            if (!agentLaneEnabled)
              throw new RelayError("malformed", "This relay has no agent lane.");
            const { laneView } = parseJson(body, "ChatLaneViewSet") as ChatLaneViewSet;
            const key = cursorKey(person.id, c.id);
            const stored: ChatNotifications = {
              ...(preferences.get(key) ?? { notify: "mentions", muted: false }),
              laneView,
            };
            preferences.set(key, stored);
            chatChange(
              c,
              { kind: "settings.updated", seq: ++chatSeq, refId: id, conversationId: id },
              person.id,
            );
            return send("ChatNotifications", stored);
          }
          const asked = parseJson(body, "ChatNotifications") as ChatNotifications;
          if (asked.laneView && !agentLaneEnabled)
            throw new RelayError("malformed", "This relay has no agent lane.");
          const kept = preferences.get(cursorKey(person.id, c.id))?.laneView;
          const settings: ChatNotifications = {
            ...asked,
            ...(asked.laneView === undefined && kept ? { laneView: kept } : {}),
          };
          preferences.set(cursorKey(person.id, c.id), settings);
          chatChange(
            c,
            { kind: "settings.updated", seq: ++chatSeq, refId: id, conversationId: id },
            person.id,
          );
          return send("ChatNotifications", settings);
        }
        if (!action && method === "PATCH") {
          if (!rights(c, person).manage)
            deny("chat_manage_restricted", "Only managers can change these settings.", c);
          const patch = parseJson(body, "ChatPatch") as ChatPatch;
          if (
            patch.name &&
            [...channels.values()].some((other) => other.id !== id && other.name === patch.name)
          )
            throw new RelayError("malformed", "This channel name is taken.");
          if (
            defaultChannels.includes(c) &&
            ((patch.name && patch.name !== c.name) ||
              patch.archived ||
              patch.access?.visibility === "private")
          )
            throw new RelayError("forbidden", "Default channels must remain available.");
          const { managers, ...settings } = patch;
          if (
            settings.access &&
            settings.access.outsiders !== c.access.outsiders &&
            !rights(c, person).openToOutside
          )
            deny(
              "role_permission_missing",
              "Changing outside access requires channels.openToOutside.",
              c,
            );
          if (
            managers &&
            (!managers.length || managers.some((m) => !people.has(m.id) || !c.members.has(m.id)))
          )
            throw new RelayError("malformed", "Choose channel members as managers.");
          if (managers) c.managers = new Set(managers.map((m) => m.id));
          if (settings.access?.outsiders === "none" && c.access.outsiders !== "none") {
            const removed = [...c.members].filter((id) => people.get(id)?.admission === "outside");
            for (const id of removed) {
              c.members.delete(id);
              c.managers.delete(id);
            }
            if (removed.length)
              systemMessage(
                c,
                undefined,
                "outside_access_closed",
                removed.length + " outside collaborators removed.",
                undefined,
                undefined,
                { actor: personRef(person), count: removed.length },
              );
          }
          Object.assign(c, settings);
          settleRequests();
          snapshotHeads.clear();
          chatChange(c, {
            kind: patch.access || managers ? "access.updated" : "conversation.updated",
            seq: ++chatSeq,
            refId: id,
            conversationId: id,
          });
          return send("ChatConversation", channelView(c, person));
        }
        if (action === "members") {
          if (!memberId && method === "GET")
            return send("ChatMembers", paged([...c.members].map((id) => laneMember(c, id))));
          if (memberId && (method === "PUT" || method === "DELETE") && handles.has(memberId)) {
            // An owner's own agent follows its own rule: membership, not the channel's invite rule.
            const own = handles.get(memberId)!.view.owner.id === person.id,
              can = rights(c, person);
            if (
              c.archived ||
              (method === "PUT"
                ? !own || !c.members.has(person.id) || (c.agents === "off" && !c.dmKey)
                : !own && !can.manage)
            )
              throw new RelayError("forbidden", "Only a channel member adds their own agent.");
            if (c.dmKey && (method === "PUT" ? !body.length : c.members.has(memberId)))
              throw new RelayError("forbidden", "DM participants are fixed.");
            const lane =
              method === "PUT" && body.length
                ? (parseJson(body, "ChatAgentLane") as ChatAgentLane)
                : undefined;
            if (lane) {
              if (!agentLaneEnabled)
                throw new RelayError("malformed", "This relay has no agent lane.");
              if (outside(person.id))
                throw new RelayError(
                  "forbidden",
                  "Outside collaborators cannot use the agent lane.",
                );
              if (lane.description !== undefined) {
                if (!lane.agentLane)
                  throw new RelayError("malformed", "A description goes with a subscription.");
                scanSecrets(lane.description);
              }
            }
            if (
              method === "PUT" &&
              handles.get(memberId)!.view.kind === "recipe" &&
              (lane ? !lane.agentLane : !subscribed(c, memberId))
            )
              throw new RelayError(
                "malformed",
                "A recipe joins through its agent lane subscription.",
              );
            // In a DM a subscription is not a membership: the participants stay the people.
            const laneOnly = !!c.dmKey && !!lane;
            if (
              method === "PUT" &&
              !laneOnly &&
              c.members.size >= maxMembers &&
              !c.members.has(memberId)
            )
              throw new RelayError("capacity", "Channel is full.");
            if (method === "PUT") {
              if (!laneOnly) c.members.add(memberId);
            } else {
              c.members.delete(memberId);
              endLaneSubscription(c.id, memberId);
            }
            if (lane) {
              const subs = laneSubs.get(c.id) ?? new Map<string, string | undefined>();
              if (lane.agentLane) {
                subs.set(memberId, lane.description);
                laneSubs.set(c.id, subs);
              } else endLaneSubscription(c.id, memberId);
            }
            snapshotHeads.clear();
            settleRequests();
            chatChange(c, {
              kind: method === "PUT" ? "member.added" : "member.removed",
              seq: ++chatSeq,
              conversationId: id,
              refId: memberId,
            });
            if (method === "PUT")
              return send("ChatMembership", {
                addedBy: personRef(person),
                member: laneMember(c, memberId),
              });
            response.writeHead(204).end();
            return;
          }
          if (memberId && (method === "PUT" || method === "DELETE")) {
            const self = memberId === person.id,
              can = rights(c, person);
            if (
              method === "PUT" &&
              !(self ? can.join || directoryManager || c.members.has(person.id) : can.invite)
            )
              deny("chat_invite_restricted", "The channel rules do not allow this addition.", c);
            if (!self && method === "DELETE" && !can.manage)
              deny("chat_manage_restricted", "Only managers remove members.", c);
            if (method === "PUT" && people.get(memberId)?.admission === "outside") {
              if (c.access.outsiders === "none")
                deny(
                  "chat_outsiders_not_allowed",
                  "This channel does not allow outside collaborators.",
                  c,
                );
              if (!self && !can.manage)
                deny("chat_invite_restricted", "Only managers add outside collaborators.", c);
            }
            if (method === "DELETE" && c.managers.has(memberId) && c.managers.size === 1)
              deny("chat_manage_restricted", "Keep one manager.", c);
            if (!people.has(memberId) || people.get(memberId)?.removed)
              throw new RelayError("not_found", "Unknown person.");
            if (method === "PUT" && c.members.size >= maxMembers && !c.members.has(memberId))
              throw new RelayError("malformed", "Channel member limit reached.");
            const targetPerson = people.get(memberId);
            if (
              method === "DELETE" &&
              defaultChannels.includes(c) &&
              targetPerson?.admission === "member" &&
              has(targetPerson, "channels.seePublic")
            )
              throw new RelayError("forbidden", "All staff belong to default channels.");
            if (method === "PUT") c.members.add(memberId);
            else {
              c.members.delete(memberId);
              c.managers.delete(memberId);
            }
            snapshotHeads.clear();
            settleRequests();
            if (directoryManager)
              systemMessage(
                c,
                undefined,
                "member_joined",
                person.login + " joined.",
                undefined,
                undefined,
                { actor: personRef(person) },
              );
            chatChange(c, {
              kind: method === "PUT" ? "member.added" : "member.removed",
              seq: ++chatSeq,
              conversationId: id,
              refId: memberId,
            });
            if (method === "PUT")
              return send("ChatMembership", {
                addedBy: personRef(person),
                member: member(memberId),
              });
            response.writeHead(204).end();
            return;
          }
        }
        if (action === "messages" && method === "GET") {
          const pick = lanePick(c, true);
          let rows = [...messages.values()]
            .filter(
              (m) => m.conversationId === id && !m.threadRootId && !hidden(m, person.id) && pick(m),
            )
            .reverse();
          if (reader) rows.reverse();
          const anchors = ["before", "after", "around"].filter((key) => query.has(key));
          if (anchors.length > 1) throw new RelayError("malformed", "Choose one message anchor.");
          const anchor = anchors[0];
          if (anchor) {
            const index = rows.findIndex((m) => m.id === query.get(anchor));
            if (index < 0) throw new RelayError("not_found", "Unknown message anchor.");
            rows =
              anchor === "before"
                ? rows.slice(index + 1)
                : anchor === "after"
                  ? rows.slice(0, index)
                  : rows.slice(Math.max(0, index - Math.floor(pageParams(query).limit / 2)));
          }
          return send("ChatMessages", paged(rows.map((m) => messageView(m, person.id))));
        }
      }
      if (resource === "threads" && id && !action && method === "GET") {
        const root = messages.get(id);
        if (
          !root ||
          hidden(root, person.id) ||
          !canReadThread(channels.get(root.conversationId)!, id) ||
          !mayMessage(root, channels.get(root.conversationId)!)
        )
          throw new RelayError("not_found", "Unknown thread.");
        if (root.threadRootId)
          throw new RelayError("malformed", "A reply cannot be a thread root.");
        return send("ChatThread", {
          root: messageView(root, person.id),
          ...paged(
            [...messages.values()]
              .filter((m) => m.threadRootId === id && !hidden(m, person.id))
              .map((m) => messageView(m, person.id)),
          ),
        });
      }
      if (
        (resource === "threads" &&
          action === "task" &&
          (method === "PUT" || method === "DELETE")) ||
        (resource === "tasks" && action === "thread" && method === "PUT")
      ) {
        if (!taskLinksEnabled) throw new RelayError("not_found", "Task threads are off.");
        const root = resource === "threads" ? messageFor(id) : undefined;
        if (root) {
          const channel = channelFor(root.conversationId);
          if (root.threadRootId || root.deleted)
            throw new RelayError("malformed", "Choose a current thread root.");
          // A DM as the task's one discussion would hide it from everyone else.
          if (channel.dmKey) throw new RelayError("malformed", "A DM cannot hold a task thread.");
          if (!channel.members.has(person.id) || channel.archived)
            throw new RelayError("forbidden", "Join an open channel to link a task.");
        }
        const linked = root && [...taskThreads].find(([, link]) => link.root === id)?.[0];
        if (method === "DELETE") {
          if (linked && root) {
            taskThreads.delete(linked);
            waitingLines.delete(linked);
            const { taskRef: _task, ...updated } = root;
            messages.set(id, updated);
            chatChange(channelFor(root.conversationId), {
              kind: "message.edited",
              seq: ++chatSeq,
              message: updated,
            });
          }
          response.writeHead(204).end();
          return;
        }
        const taskId = root ? (parseJson(body, "ChatTask") as ChatTask).taskRef : id;
        const task = boardTasks.find((t) => t.id === taskId);
        if (!task && boardPartial)
          throw new RelayError("unavailable", "The board was not read whole. Try again later.");
        if (!task || !taskAllowed(person, task))
          throw new RelayError("not_found", "Unknown board task.");
        const link = taskThreads.get(taskId);
        const linkedRoot = messages.get(link?.root ?? "");
        // A remap: the channel holding the thread is no longer the one the link's own board names. The next open or
        // link then makes a new thread. A card shown only elsewhere does not choose a new place while its old board
        // still names a channel. The old thread stays as history, and a refusal below leaves the link as it was.
        const mapped = chatConfig?.boards?.find((b) => b.board === link?.board)?.channel;
        const remapped =
          !!link &&
          !!linkedRoot &&
          channels.get(linkedRoot.conversationId)?.name !== mapped &&
          !(mapped && task.board !== link.board);
        const existing = remapped ? undefined : linkedRoot?.id;
        let destination = existing ? messageFor(existing) : root;
        const channel = taskChannel(task);
        if (typeof channel === "string") throw noTaskThread(channel);
        if (existing) {
          if (destination!.conversationId !== channel.id) throw noTaskThread("not_found");
        } else {
          if (root) {
            if (root.conversationId !== channel.id)
              throw new RelayError("forbidden", "A task's thread lives in its board's channel.");
            if (linked) throw new RelayError("malformed", "Unlink this thread first.");
            const updated = { ...root, taskRef: taskId };
            messages.set(id, updated);
            chatChange(channel, {
              kind: "message.edited",
              seq: ++chatSeq,
              message: updated,
            });
          } else {
            if (!visible(channel, person.id)) throw new RelayError("not_found", "Unknown channel.");
            destination = systemMessage(
              channel,
              taskId,
              "task_linked",
              task.title,
              undefined,
              taskId,
              { actor: personRef(person), title: task.title },
            );
          }
          taskThreads.set(taskId, { root: destination!.id, board: task.board });
          waitingLines.delete(taskId);
        }
        return send("ChatThreadLocation", {
          conversationId: destination!.conversationId,
          threadRootId: destination!.id,
        });
      }
      const explicitAnswer = resource === "asks" && action === "answer" && method === "POST";
      if ((resource === "messages" && !id && method === "POST") || explicitAnswer) {
        const question = explicitAnswer
          ? [...messages.values()].find((m) => m.ask?.id === id)
          : undefined;
        let post: ChatPost;
        if (explicitAnswer) {
          if (!question?.ask || question.deleted)
            throw new RelayError("not_found", "Unknown question.");
          channelFor(question.conversationId);
          if (question.ask.to.kind !== "person" || question.ask.to.person.id !== person.id)
            throw new RelayError("forbidden", "This question is addressed to someone else.");
          const answer = parseJson(body, "ChatAnswer", true) as ChatAnswer;
          if ("none" in answer || answer.asHandle)
            throw new RelayError("malformed", "A person answers this question.");
          const text = answer.text ?? answer.choice ?? "";
          if (
            !text.trim() ||
            (answer.choice !== undefined && !question.ask.choices.includes(answer.choice))
          )
            throw new RelayError("malformed", "Choose an offered option or enter an answer.");
          if (question.ask.state !== "open")
            throw new RelayError("malformed", "This question is closed.");
          post = {
            conversationId: question.conversationId,
            threadRootId: question.threadRootId ?? question.id,
            text,
            key: randomId("k"),
          };
        } else post = parseJson(body, "ChatPost", true) as ChatPost;
        scanSecrets(post.text, post.card);
        const h = post.asHandle ? owned(post.asHandle) : undefined;
        const c = channelFor(post.conversationId);
        const can = rights(c, person);
        if (!can[post.threadRootId ? "reply" : "post"])
          deny(
            c.dmKey
              ? "chat_dm_restricted"
              : c.members.has(person.id)
                ? "chat_post_restricted"
                : "chat_not_member",
            "Your account cannot post here.",
            c,
            post.asHandle,
          );
        if (
          h &&
          ((!post.threadRootId && c.access.post === "managers") ||
            (c.agents === "mentions_only" &&
              post.threadRootId &&
              ![...messages.values()].some(
                (m) =>
                  (m.threadRootId ?? m.id) === post.threadRootId &&
                  m.mentions.some((t) => t.id === h.view.id),
              )))
        )
          deny("chat_agent_capped", "This agent cannot post here.", c, h.view.id);
        if (
          !c ||
          c.archived ||
          (explicitAnswer && c.agents === "off") ||
          (h
            ? (c.agents === "off" && !subscribed(c, h.view.id)) ||
              (c.access.visibility === "private" &&
                !c.members.has(h.view.id) &&
                !subscribed(c, h.view.id) &&
                !(post.threadRootId && follows.get(post.threadRootId)?.has(h.view.id)))
            : !explicitAnswer && !c.members.has(person.id))
        )
          throw new RelayError("forbidden", "Cannot post in this channel.");
        const actor = h?.view.id ?? person.id;
        const key = JSON.stringify([actor, post.key]);
        const previous = postKeys.get(key);
        if (previous) {
          const existing = messages.get(previous)!;
          if (existing.conversationId !== c.id)
            throw new RelayError("malformed", "Post key belongs to another channel.");
          return send("ChatMessage", redact(existing, person.id));
        }
        const root = post.threadRootId ? messages.get(post.threadRootId) : undefined;
        if (post.threadRootId && (!root || hidden(root, person.id)))
          throw new RelayError("not_found", "Unknown thread.");
        if (root && (root.threadRootId || root.conversationId !== c.id))
          throw new RelayError("malformed", "Choose a root in this channel.");
        if (post.lane !== undefined && !agentLaneEnabled)
          throw new RelayError("malformed", "This relay has no agent lane.");
        const rootLane = root ? (root.lane ?? "people") : undefined;
        if (post.lane && rootLane && post.lane !== rootLane)
          throw new RelayError("malformed", "A reply has its root's lane.");
        // An agent subscribed to the lane posts there unless it says `people`.
        const lane = post.lane ?? rootLane ?? (h && subscribed(c, h.view.id) ? "agents" : "people");
        if (lane === "agents" && !(h ? subscribed(c, h.view.id) : !outside(person.id)))
          throw new RelayError(
            "forbidden",
            "Only a subscribed agent or a person who sees the agent lane may post there.",
          );
        const mentions = messageMentions(post.text, post.card);
        if (
          mentions.some(
            (t) => t.kind === "agent" && handles.get(t.id)?.view.owner.id !== person.id,
          ) &&
          !has(person, "agents.mention")
        )
          deny("role_permission_missing", "Mentioning agents requires agents.mention.", c);
        if (
          (h && /@(channel|here)\b/.test(post.text)) ||
          (c.agents === "off" && mentions.some((t) => t.kind === "agent"))
        )
          throw new RelayError(
            "forbidden",
            "Agents cannot broadcast or post in a channel with agents off.",
          );
        const targets = mentions.filter((t) => t.kind === "agent");
        if (h && c.agents === "mentions_only" && !(root && follows.get(root.id)?.has(h.view.id)))
          throw new RelayError(
            "forbidden",
            "This channel is mentions-only for agents. Ask your owner to mention you.",
          );
        if (h && root && targets.length) {
          const hops = agentHops.get(root.id) ?? 0;
          if (hops >= (limits?.rate.hopCap ?? 4))
            throw new RelayError("rate_limited", "Ask a person to continue this thread.");
          const keys = targets.map((t) => JSON.stringify([root.id, ...[t.id, h.view.id].sort()]));
          const now = Date.now();
          for (const key of keys)
            if (
              (pairWrites.get(key) ?? []).filter((t) => now - t < 60000).length >=
              (limits?.rate.pairPerMinute ?? 20)
            )
              throw new RelayError("rate_limited", "Wait before mentioning this agent again.");
          takePost(person.id);
          for (const key of keys)
            pairWrites.set(key, [
              ...(pairWrites.get(key) ?? []).filter((t) => now - t < 60000),
              now,
            ]);
          agentHops.set(root.id, hops + 1);
        } else if (h) takePost(person.id);
        else if (root) agentHops.delete(root.id);
        const { key: _key, asHandle: _asHandle, lane: _lane, ...fields } = post;
        const m: ChatMessage = {
          ...fields,
          ...(lane === "agents" ? { lane: "agents" as const } : {}),
          id: "m_" + NodeCrypto.randomUUID(),
          seq: ++chatSeq,
          kind: "text",
          author: h
            ? {
                kind: "agent",
                id: actor,
                handle: label(h.view),
                ownerLogin: person.login,
                provider: h.view.provider,
              }
            : { kind: "person", id: person.id, login: person.login },
          mentions,
          replyCount: 0,
          reactions: [],
          createdAt: iso(Date.now()),
          deleted: false,
        };
        messages.set(m.id, m);
        if (personas && !c.dmKey && !h) {
          const mentions = new Set(
            post.text.match(/(?<![\w@])@persona\/[a-z][a-z0-9-]{0,39}(?![\w-])/g),
          );
          if (mentions.size) {
            const before = approvalViews();
            for (const mention of mentions)
              personas.mention(mention.slice("@persona/".length), personRef(person), post.text, {
                channelId: c.id,
                messageId: m.id,
              });
            notifyApprovalChanges(before);
            refreshAllHeads();
          }
        }
        const answered = new Set<string>();
        const edits: ChatMessage[] = [];
        if (!h && root) {
          for (const question of messages.values()) {
            if (
              (explicitAnswer && question.ask?.id !== id) ||
              question.deleted ||
              question.author.kind !== "agent" ||
              question.ask?.state !== "open" ||
              question.ask.to.kind !== "person" ||
              question.ask.to.person.id !== person.id ||
              (question.threadRootId ?? question.id) !== root.id ||
              hidden(question, person.id)
            )
              continue;
            const updated = {
              ...question,
              ask: {
                ...question.ask,
                state: "answered" as const,
                answerMessageId: m.id,
                closedAt: m.createdAt,
                decidedBy: personRef(person),
                answer: { text: m.text, by: personRef(person) },
              },
            };
            messages.set(question.id, updated);
            edits.push(updated);
            answered.add(question.author.id);
          }
        }
        const threadId = root?.id ?? m.id;
        const subscribers = follows.get(threadId) ?? new Map<string, boolean>();
        for (const [hid, target] of handles) {
          const laneHere = m.lane === "agents";
          if (
            hid === actor ||
            (c.agents === "off" && !(laneHere && subscribed(c, hid))) ||
            (!visible(c, target.view.owner.id) && !(c.dmKey && c.members.has(hid))) ||
            // Only a subscribed agent hears the agent lane.
            (laneHere && !subscribed(c, hid))
          )
            continue;
          const recipe = target.view.kind === "recipe";
          const found = answered.has(hid)
            ? "answer"
            : mentions.some((t) => t.id === hid)
              ? "mention"
              : !h && c.dmKey && c.members.has(hid)
                ? "dm"
                : !h && root && subscribers.has(hid)
                  ? "follow"
                  : undefined;
          // A recipe takes a mention in the agent lane, and asks, and nothing else.
          const reason = recipe && !(laneHere && found === "mention") ? undefined : found;
          if (!reason) continue;
          const sameOwner = target.view.owner.id === person.id;
          const canWake =
            !reviewPolicy ||
            ((reason !== "mention" || sameOwner) &&
              (reason !== "follow" || subscribers.get(hid) === true));
          const wakes =
            !held(target.view.owner.id) &&
            // The agent asked and waits for this, so its wake setting does not apply.
            (reason === "answer"
              ? mayWake(person.id, target.view.owner.id)
              : canWake &&
                (!h || sameOwner) &&
                target.view.wake !== "nobody" &&
                ((sameOwner && (!h || chatPolicyEnabled)) ||
                  (target.view.wake === "everyone" &&
                    (reviewPolicy || person.admission !== "outside") &&
                    has(person, "agents.wakeOthers"))));
          const row: ChatDelivery = {
            wakes,
            id: randomId("d"),
            handleId: hid,
            messageId: m.id,
            machineId: target.view.machine.id,
            reason,
            fromOwner: !h && target.view.owner.id === person.id,
            state: "pending",
            expiresAt: iso(Date.now() + (wakes ? deliveryLifetime : inboxLifetime)),
            ...(recipe ? {} : { threadRef: target.threadRef }),
            wake: target.view.wake,
            message: m,
          };
          deliveries.set(row.id, { row, claimedAt: 0 });
          if (!wakes && !laneHere)
            emit(
              "needs.changed",
              "NeedsChangedEvent",
              {
                at: row.message.createdAt,
                count: personalNeeds(people.get(target.view.owner.id)!).length,
              },
              target.view.owner.id,
            );
          for (const stream of streams)
            if (wakes && stream.machineId === row.machineId)
              stream.response.write(
                "event: chat.delivery\ndata: " +
                  JSON.stringify({ deliveryId: row.id, handleId: hid }) +
                  "\n\n",
              );
        }
        subscribers.set(actor, true);
        for (const { id } of mentions) {
          if (handles.get(id)?.view.owner.id === person.id) subscribers.set(id, true);
          else if (!subscribers.has(id)) subscribers.set(id, false);
        }
        follows.set(threadId, subscribers);
        postKeys.set(key, m.id);
        if (root)
          messages.set(root.id, {
            ...messages.get(root.id)!,
            replyCount: root.replyCount + 1,
            lastReplyAt: m.createdAt,
          });
        chatChange(c, { kind: "message.created", seq: m.seq, message: m });
        for (const updated of edits)
          chatChange(c, { kind: "message.edited", seq: ++chatSeq, message: updated });
        return explicitAnswer
          ? send("ChatAsk", askView(messages.get(question!.id)!.ask!, person.id))
          : send("ChatMessage", redact(m, person.id));
      }
      if (
        resource === "messages" &&
        id &&
        action === "deletion" &&
        method === "GET" &&
        reviewPolicy
      ) {
        const message = messageFor(id);
        const conversation = channelFor(message.conversationId);
        const entry = moderation.get(id);
        if (
          !entry ||
          reader ||
          (!rights(conversation, person).manage && !has(person, "relay.admin"))
        )
          throw new RelayError("not_found", "There are no deletion details.");
        return send("ChatDeletion", { messageId: id, ...entry });
      }
      if (resource === "messages" && id && !action && (method === "PATCH" || method === "DELETE")) {
        const m = messageFor(id);
        const conversation = channelFor(m.conversationId);
        if (
          (m.author.kind !== "person" || m.author.id !== person.id) &&
          !(method === "DELETE" && !conversation.dmKey && has(person, "chat.deleteOthers"))
        )
          throw new RelayError("forbidden", "Cannot change this message.");
        if (m.deleted) throw new RelayError("malformed", "This message has been deleted.");
        const input =
          method === "PATCH" ? (parseJson(body, "ChatEdit", true) as ChatEdit) : undefined;
        if (input?.asHandle) throw new RelayError("forbidden", "Unknown agent handle.");
        scanSecrets(input?.text, input?.card);
        const { card: _card, taskRef: _chip, detail: _detail, ...base } = m;
        const edited = input
          ? {
              ...m,
              ...input,
              mentions: messageMentions(input.text, input.card ?? m.card),
              editedAt: iso(Date.now()),
            }
          : { ...base, text: "", mentions: [], deleted: true };
        if (!input) {
          if (reviewPolicy && m.author.kind !== "system" && m.author.id !== person.id)
            moderation.set(id, { deletedBy: personRef(person), deletedAt: iso(Date.now()) });
          reactions.delete(id);
          if (m.threadRootId) {
            const root = messages.get(m.threadRootId)!;
            const { lastReplyAt: _last, ...parent } = root;
            const replies = [...messages.values()].filter(
              (reply) => reply.threadRootId === root.id && !reply.deleted && reply.id !== id,
            );
            const last = replies.at(-1);
            messages.set(root.id, {
              ...parent,
              replyCount: replies.length,
              ...(last && { lastReplyAt: last.createdAt }),
            });
          }
          if (m.taskRef && taskThreads.get(m.taskRef)?.root === id) taskThreads.delete(m.taskRef);
        }
        messages.set(id, edited);
        chatChange(conversation, {
          kind: input ? "message.edited" : "message.deleted",
          seq: ++chatSeq,
          message: edited,
        });
        return send("ChatMessage", messageView(edited, person.id));
      }
      if (
        resource === "threads" &&
        action === "follow" &&
        (method === "DELETE" || method === "PUT")
      ) {
        const root = messageFor(id);
        if (root.threadRootId) throw new RelayError("malformed", "Choose the thread root.");
        const ids = follows.get(id) ?? new Map<string, boolean>();
        if (method === "PUT") ids.set(person.id, true);
        else ids.delete(person.id);
        follows.set(id, ids);
        response.writeHead(204).end();
        return;
      }
      if (
        resource === "messages" &&
        action === "reactions" &&
        memberId &&
        (method === "PUT" || method === "DELETE")
      ) {
        const m = messages.get(id),
          c = m && channels.get(m.conversationId);
        if (
          !m ||
          !c ||
          hidden(m, person.id) ||
          !(canRead(c) || (reader && follows.get(m.threadRootId ?? m.id)?.has(reader.view.id))) ||
          !mayMessage(m, c)
        )
          throw new RelayError("not_found", "Unknown message.");
        const actor = reader?.view.id ?? person.id;
        if (
          m.deleted ||
          (!c.members.has(actor) &&
            !(
              reader &&
              (c.access.visibility === "public" || follows.get(m.threadRootId ?? m.id)?.has(actor))
            ))
        )
          throw new RelayError("forbidden", "Cannot react to this message.");
        const emoji = decodeURIComponent(memberId);
        const counts = reactions.get(id) ?? new Map<string, Set<string>>();
        const ids = counts.get(emoji) ?? new Set<string>();
        if (method === "PUT") ids.add(actor);
        else ids.delete(actor);
        if (ids.size) counts.set(emoji, ids);
        else counts.delete(emoji);
        reactions.set(id, counts);
        chatChange(c, { kind: "reaction", seq: ++chatSeq, refId: id, conversationId: c.id });
        return send("ChatMessage", messageView(m, person.id));
      }
      if (resource === "read" && !id && method === "POST") {
        const input = parseJson(body, "ChatRead") as ChatRead;
        const c = channelFor(input.conversationId);
        if (input.threadRootId) {
          const root = messageFor(input.threadRootId);
          if (root.conversationId !== c.id || root.threadRootId)
            throw new RelayError("malformed", "Unknown thread in this channel.");
        }
        if (input.seq > chatSeq)
          throw new RelayError("malformed", "Read position exceeds the current sequence.");
        const key = cursorKey(person.id, c.id, input.threadRootId);
        const previous = cursors.get(key) ?? 0;
        const read = { ...input, seq: Math.max(previous, input.seq) };
        if (read.seq > previous) {
          cursors.set(key, read.seq);
          chatChange(c, { seq: ++chatSeq, kind: "read.moved", read }, person.id);
        }
        return send("ChatRead", read);
      }
      throw new RelayError("not_found", "Unknown chat call.");
    }

    if (route.startsWith("/team/")) {
      requireFeatures("teamOffice");
      if (!has(caller.person, "hub.team")) throw new RelayError("not_found", "Team unavailable.");
      const roomPath = /^\/team\/rooms\/([^/]+)(\/sessions)?$/.exec(route);
      const board = roomPath?.[1];
      if (board && (!boardAllowed(caller.person, board) || !boards.some((b) => b.id === board)))
        throw new RelayError("not_found", "Unknown room.");
      const broadcast = (event: string, data: (viewer: Person) => unknown) => {
        for (const stream of streams) {
          const viewer = people.get(stream.personId);
          if (
            viewer &&
            !viewer.removed &&
            has(viewer, "hub.team") &&
            peopleAllowed(viewer, caller.person.id) &&
            (!board || boardAllowed(viewer, board))
          )
            stream.response.write(`event: ${event}\ndata: ${JSON.stringify(data(viewer))}\n\n`);
        }
      };
      if (method === "PUT" && route === "/team/me") {
        const id = caller.person.id;
        const edit = parseJson(body, "TeamEdit") as TeamPresenceEdit;
        const current = presence.get(id) ?? {};
        const needsClear =
          current.seatBoard &&
          edit.seatBoard === undefined &&
          !teamSessions(caller.person).some(
            (r) => r.session.personId === id && r.board === current.seatBoard,
          ) &&
          !boardTasks.some(
            (t) => t.board === current.seatBoard && leaseOf(t, Date.now())?.holder.id === id,
          );
        const next = editPresence(current, needsClear ? { ...edit, seatBoard: null } : edit);
        presence.set(id, next);
        broadcast("team.changed", (viewer) => ({ person: { id, ...scopedPresence(viewer, id) } }));
        return sendJson(response, 200, "TeamPresence", {
          id,
          ...scopedPresence(caller.person, id),
        });
      }
      if (method === "PUT" && (route === "/team/office" || (board && !roomPath?.[2]))) {
        if (!has(caller.person, "relay.admin"))
          throw new RelayError("forbidden", "Only a holder of relay.admin can set meeting links.");
        const { meetingUrl } = parseJson(body, "TeamMeeting") as { meetingUrl: string | null };
        if (meetingUrl === null) meetings.delete(board ?? "");
        else meetings.set(board ?? "", meetingUrl);
        broadcast("team.rooms_changed", () => ({}));
        response.writeHead(204);
        response.end();
        return;
      }
      const personPath = /^\/team\/people\/([^/]+)$/.exec(route);
      if (method === "GET" && personPath) {
        const wake = options.teamFeatures?.includes("wake") === true;
        const usage = options.teamFeatures?.includes("usage") === true;
        const target = people.get(personPath[1]!);
        if (
          (!wake && !usage) ||
          !target ||
          target.removed ||
          !peopleAllowed(caller.person, target.id)
        )
          throw new RelayError("not_found", "Unknown person.");
        const handleId = wake ? wakeableMain(caller.person, target.id) : undefined;
        const windows =
          usage && (target.id === caller.person.id || has(caller.person, "usage.seeShared"))
            ? personUsage(target.id)
            : [];
        return sendJson(response, 200, "TeamPersonAgents", {
          id: target.id,
          ...(handleId && { wake: { handleId } }),
          ...(windows.length && { usage: windows }),
        });
      }
      if (method === "GET" && route === "/team/heartbeats") {
        const ids = query.get("sessions")?.split(",") ?? [];
        if (!ids.length || ids.length > 50 || ids.some((id) => !ID_PATTERN.test(id)))
          throw new RelayError("malformed", "Choose 1 to 50 session ids.");
        const visible = new Map(teamSessions(caller.person).map((r) => [r.session.id, r.heardAt]));
        const sessions = [...new Set(ids)].flatMap((id) => {
          const heardAt = visible.get(id);
          return heardAt === undefined ? [] : [{ id, heardAt: iso(heardAt) }];
        });
        return sendJson(response, 200, "TeamHeartbeats", { asOf: iso(Date.now()), sessions });
      }
      if (method === "GET") {
        const { offset, limit } = pageParams(query);
        const count = query.has("limit") ? limit : 100;
        if (route === "/team/agents") {
          const summary = teamSummary(
            caller.person,
            teamPeople(caller.person),
            teamSessions(caller.person),
          );
          return sendJson(
            response,
            200,
            "TeamAgentsPage",
            teamPage("agents", summary.agents, offset, count, 65536),
          );
        }
        if (route === "/team/people") {
          const q = (query.get("q") ?? "").toLowerCase();
          const rows = teamPeople(caller.person).filter(
            (p) =>
              p.login.toLowerCase().startsWith(q) || p.displayName?.toLowerCase().startsWith(q),
          );
          return sendJson(
            response,
            200,
            "SnapshotTeamPeople",
            teamPage("people", rows, offset, count, 160 * 1024),
          );
        }
        if (route === "/team/hallway/sessions" || roomPath?.[2]) {
          const rows = teamSessions(caller.person)
            .filter((r) => r.board === board)
            .map((r) => r.session);
          return sendJson(
            response,
            200,
            "SnapshotTeamRoom",
            teamPage("sessions", rows, offset, count, 96 * 1024),
          );
        }
      }
      throw new RelayError("not_found", "Unknown Team call.");
    }

    const sourceTokenPath = /^\/sources\/([^/]+)\/token$/.exec(route);
    if (sourceTokenPath?.[1] && (method === "POST" || method === "DELETE")) {
      const sourceId = sourceTokenPath[1];
      if (method === "POST") parseJson(body, "SourceTokenRequest");
      if (caller.person.admission === "outside")
        throw new RelayError("forbidden", "Outside collaborators cannot use this company server.");
      if (method === "POST") requireFeatures("plugins", "providerIntegrations");
      if (!relayIssues(sourceId)) throw new RelayError("not_found", "No such relay-issued source.");
      const key = sourceTokenKey(sourceId, caller.machine.id);
      if (method === "DELETE") {
        sourceTokens.delete(key);
        response.writeHead(204).end();
        return;
      }
      const issued = {
        token: "rst_" + NodeCrypto.randomBytes(32).toString("base64url"),
        expiresAt: Date.now() + SOURCE_TOKEN_MS,
        machineId: caller.machine.id,
      };
      sourceTokens.set(key, issued);
      sendJson(
        response,
        200,
        "SourceToken",
        { token: issued.token, expiresAt: iso(issued.expiresAt) },
        { "cache-control": "no-store" },
      );
      return;
    }

    if (method === "GET" && route === "/machines") {
      const { offset, limit } = pageParams(query);
      const all = visibleMachines(caller.person).map((machine) =>
        machineView(machine, caller.person),
      );
      sendJson(response, 200, "MachinesPage", page(all, offset, limit));
      return;
    }

    const machinePath = /^\/machines\/([^/]+)$/.exec(route);
    if (method === "DELETE" && machinePath?.[1]) {
      const target = ID_PATTERN.test(machinePath[1]) ? machines.get(machinePath[1]) : undefined;
      const canRevoke = target?.personId === caller.person.id || has(caller.person, "relay.admin");
      if (
        !target ||
        (!canRevoke && (!has(caller.person, "hub.machinesAll") || !visibleToColleagues(target)))
      ) {
        throw new RelayError("not_found", "No such machine.");
      }
      if (!canRevoke) {
        throw new RelayError(
          "forbidden",
          "Only the machine's owner or a holder of relay.admin may revoke it.",
        );
      }
      if (target.revokedAt === null) revokeMachine(target);
      response.writeHead(204);
      response.end();
      return;
    }

    if (method === "POST" && route === "/facts") {
      const facts = parseJson(body, "FactsRequest") as {
        machine: MachineFacts;
        activity: ReadonlyArray<ActivityFact>;
        usage?: ReadonlyArray<UsageFact>;
      };
      if (facts.machine.environmentId !== caller.machine.facts.environmentId) {
        throw new RelayError(
          "forbidden",
          "machine.environmentId is not this machine's environment.",
          {
            field: "machine.environmentId",
          },
        );
      }
      caller.machine.facts = facts.machine;
      const reported = new Set(facts.activity.map((f) => f.sessionId));
      const retained = caller.machine.sessions.filter(
        (f) =>
          f.state === "stopped" &&
          !reported.has(f.sessionId) &&
          Date.now() - (caller.machine.teamStates.get(f.sessionId)?.since ?? 0) < 3600000,
      );
      caller.machine.sessions = [...facts.activity, ...retained];
      caller.machine.teamStates = nextTeamStates(
        caller.machine.teamStates,
        caller.machine.sessions,
      );
      caller.machine.usage = facts.usage ?? [];
      caller.machine.lastHeardAt = Date.now();
      // An activity fact is a lease heartbeat only when the sending machine's owner holds the lease and the
      // session is running. Match by taskId, otherwise by branch (and projectKey, when the task has one).
      for (const fact of facts.activity) {
        if (fact.state === "stopped" && fact.processRunning !== true) continue;
        for (const task of boardTasks) {
          if (leaseOf(task, Date.now())?.holder.id !== caller.person.id) continue;
          const byTask = fact.taskId !== undefined && fact.taskId === task.id;
          const byBranch =
            fact.taskId === undefined &&
            fact.branch !== undefined &&
            task.branch === fact.branch &&
            (task.projectKey === null || task.projectKey === fact.projectKey);
          if (byTask || byBranch) task.lastSignalAt = Date.now();
        }
      }
      refreshAllHeads();
      const head = snapshotHeads.get(caller.person.id)?.at(-1);
      sendJson(response, 200, "FactsResponse", {
        acceptedAt: iso(caller.machine.lastHeardAt),
        heartbeatSeconds: Math.max(5, takeoverPolicy?.agent?.heartbeatSeconds ?? HEARTBEAT_SECONDS),
        capabilitiesVersion: capabilitiesVersion(),
        ...(head === undefined ? {} : { snapshotEtag: head.etag }),
      });
      return;
    }

    if (method === "GET" && route === "/today") {
      requireFeatures("today");
      const since = query.get("since");
      if (
        [...query.keys()].some((key) => key !== "since") ||
        query.getAll("since").length > 1 ||
        (since !== null && spec.check("Timestamp", since) !== null)
      ) {
        throw new RelayError("malformed", "Expected one optional UTC since timestamp.");
      }
      sendJson(response, 200, "Today", today(caller, since === null ? null : Date.parse(since)));
      return;
    }

    if (method === "GET" && route === "/needs") {
      requireFeatures("needsYou");
      sweepWork();
      const { offset, limit } = pageParams(query);
      const ordered = personalNeeds(caller.person);
      sendJson(response, 200, "NeedsPage", page(ordered, offset, limit));
      return;
    }

    if (method === "GET" && route === "/repositories") {
      const { offset, limit } = pageParams(query);
      sendJson(response, 200, "RepositoriesPage", page(reposFor(caller.person), offset, limit));
      return;
    }

    if (method === "GET" && (route === "/feed" || route === "/graveyard")) {
      requireFeatures("feed");
      const { offset, limit } = pageParams(query);
      const records = (route === "/feed" ? feedRecords : graveyardRecords).filter((r) =>
        historyAllowed(caller.person, r.scope),
      );
      const slice = records.slice(offset, offset + limit);
      const next = offset + limit < records.length ? encodeCursor(offset + limit) : null;
      if (route === "/feed") {
        sendJson(response, 200, "FeedPage", {
          entries: (slice as FeedRecord[]).map(feedEntryView),
          nextCursor: next,
        });
      } else {
        sendJson(response, 200, "GraveyardPage", {
          entries: (slice as GraveyardRecord[]).map(graveyardEntryView),
          nextCursor: next,
        });
      }
      return;
    }

    const taskPath = /^\/tasks\/([^/]+)$/.exec(route);
    if (method === "GET" && taskPath?.[1]) {
      const taskId = taskPath[1];
      const index = ID_PATTERN.test(taskId)
        ? boardTasks.findIndex((candidate) => candidate.id === taskId)
        : -1;
      const found = index < 0 ? undefined : boardTasks[index];
      if (found === undefined || !taskAllowed(caller.person, found))
        throw new RelayError("not_found", "No such task.");
      sendJson(response, 200, "TaskRead", taskView(found, index, caller.person));
      return;
    }

    if (method === "GET" && route === "/events") {
      openStream(request, response, caller);
      return;
    }

    if (method === "GET" && route === "/snapshot/head") {
      const head = refreshHead(caller.person);
      const headers = { etag: `"${head.etag}"`, "cache-control": "private, no-cache" };
      if (matchesEtag(headerValue(request, "If-None-Match"), headers.etag)) {
        response.writeHead(304, headers);
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json", ...headers });
      response.end(head.body);
      return;
    }

    const snapshotFile = /^\/snapshot\/files\/([^/]*)$/.exec(route);
    if (method === "GET" && snapshotFile) {
      const hex = snapshotFile[1] ?? "";
      // Malformed, unknown, expired and someone else's hash all answer the same 404, never 400.
      const bytes = SNAPSHOT_HASH_PATTERN.test(hex)
        ? readableSnapshotFile(caller.person, hex)
        : undefined;
      if (bytes === undefined) throw new RelayError("not_found", "No such snapshot file.");
      const gzip = (request.headers["accept-encoding"] ?? "").split(",").some((coding) => {
        const [name, weight] = coding
          .trim()
          .split(";")
          .map((token) => token.trim());
        return name === "gzip" && (!weight || Number(weight.replace(/^q=/, "")) > 0);
      });
      response.writeHead(200, {
        vary: "Accept-Encoding",
        ...(gzip && { "content-encoding": "gzip" }),
        "content-type": "application/json",
        etag: `"sha256:${hex}"`,
        "cache-control": "private, max-age=31536000, immutable",
      });
      response.end(gzip ? NodeZlib.gzipSync(bytes) : bytes);
      return;
    }

    throw new RelayError("not_found", `No ${method} ${route} in relay v1.`);
  };

  // README, Lease protocol: a seeded tracker issue. Comments get ids 1000, 1001, ... in seed order and the time of
  // the call unless the test names them.
  const seedNames = (value: unknown, name: string): Array<string> => {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
      throw new RelayError("malformed", `${name} must be a list of names.`);
    return value as Array<string>;
  };
  const seedComments = (value: unknown, now: number, offset: number): Array<LeaseComment> => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new RelayError("malformed", "comments must be a list.");
    return value.map((entry: Record<string, unknown>, index) => {
      if (typeof entry.body !== "string" || typeof entry.author !== "string")
        throw new RelayError("malformed", "A comment has an author login and a body.");
      const at = entry.createdAt === undefined ? now : Date.parse(String(entry.createdAt));
      if (!Number.isFinite(at)) throw new RelayError("malformed", "createdAt must be a timestamp.");
      const edited = entry.updatedAt === undefined ? at : Date.parse(String(entry.updatedAt));
      if (!Number.isFinite(edited))
        throw new RelayError("malformed", "updatedAt must be a timestamp.");
      const takeoverAttestation = readLeaseTakeoverAttestation(entry.takeoverAttestation);
      if (entry.takeoverAttestation !== undefined && !takeoverAttestation)
        throw new RelayError("malformed", "Invalid takeover attestation fixture.");
      return {
        id: entry.id === undefined ? String(1000 + offset + index) : String(entry.id),
        author: entry.author,
        createdAt: iso(at),
        updatedAt: iso(edited),
        body: entry.body,
        ...(takeoverAttestation && { takeoverAttestation }),
      };
    });
  };
  const advertiseSeededTakeoverHistory = (comments: ReadonlyArray<LeaseComment>) => {
    if (takeoverHistoryAvailable || !comments.some((comment) => comment.takeoverAttestation))
      return;
    takeoverHistoryAvailable = true;
    bumpCapabilities();
  };

  // `board/seed` may name the boards; without `boards` the fake keeps its two (Platform and Ops).
  const seedBoards = (value: unknown): ReadonlyArray<BoardConfig> => {
    if (value === undefined) return DEFAULT_BOARDS;
    if (!Array.isArray(value) || value.length < 1 || value.length > 50)
      throw new RelayError("malformed", "boards must be a list of 1 to 50 boards.");
    const seen = new Set<string>();
    return value.map((raw: Record<string, unknown>) => {
      const id = String(raw?.id ?? "");
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || seen.has(id))
        throw new RelayError("malformed", "A board id is an Id, unique among the boards.");
      seen.add(id);
      const title = String(raw.title ?? id).slice(0, 60);
      const mode = raw.mode ?? "dev";
      const project = raw.project as BanneretBoardProject | undefined;
      if (mode !== "dev" && (mode !== "status" || !project))
        throw new RelayError("malformed", "A status board needs a project source.");
      if (project) {
        const problem = spec.check("BoardProject", project);
        if (problem) throw new RelayError("malformed", problem);
        const ids = new Set(project.statusOptions.map((option) => option.id));
        if (
          ids.size !== project.statusOptions.length ||
          [project.takeStatus, project.releaseStatus].some(
            (id) =>
              id !== undefined &&
              (!project.statusFieldId ||
                !project.statusOptions.some((option) => option.id === id && option.optionId)),
          )
        )
          throw new RelayError(
            "malformed",
            "Choose distinct status options and map writes to tracker options.",
          );
        if (!Array.isArray(raw.viewers))
          throw new RelayError("malformed", "List who can view the project.");
      }
      return {
        id,
        title: title === "" ? id : title,
        mode,
        ...(project && { project, viewers: seedNames(raw.viewers, "viewers") }),
      };
    });
  };

  const seedTracker = (raw: Record<string, unknown>, now: number): TrackerIssue | null =>
    raw.comments === undefined && raw.assignees === undefined && raw.labels === undefined
      ? null
      : {
          comments: seedComments(raw.comments, now, 0),
          assignees: raw.assignees === undefined ? [] : seedNames(raw.assignees, "assignees"),
          labels: raw.labels === undefined ? [] : seedNames(raw.labels, "labels"),
          writers:
            raw.trackerWriters === undefined ? [] : seedNames(raw.trackerWriters, "trackerWriters"),
          releasesFed: 0,
          takeoverEventsFed: new Set(),
        };
  // The company's list names the words for a reason, and they are shown exactly as the list gives them; a token it
  // does not name is shown as written.
  const REASON_WORDS: Readonly<Record<string, string>> = {
    ...Object.fromEntries(
      (workflow.release?.reasons ?? []).map((entry) => [entry.id, entry.label]),
    ),
    other: "other",
  };
  // Every counted release becomes one `released` feed entry, newest first; withdrawals make none.
  const feedReleases = (task: BoardTask, at = Date.now()) => {
    if (task.tracker === null) return false;
    const { releases, takeoverEvents } = foldTracker(task.tracker, at);
    const scope = historyScope(task);
    const taskView = taskRefView(task, boardTasks.indexOf(task));
    const fresh = releases.slice(task.tracker.releasesFed);
    task.tracker.releasesFed = releases.length;
    for (const release of fresh) {
      feedRecords.unshift({
        id: randomId("f"),
        type: "released",
        at: Date.parse(release.at),
        author: personRefFor(release.by),
        importance: "normal",
        summary:
          `${release.by} released ${task.title}: ${REASON_WORDS[release.reason] ?? release.reason}` +
          (release.freeToContinue ? ", free to continue." : "."),
        task: taskView,
        scope,
        status: task.status,
        release: {
          reason: release.reason,
          freeToContinue: release.freeToContinue,
          ...(release.reasonText === undefined ? {} : { reasonText: release.reasonText }),
          ...(release.note === undefined ? {} : { note: release.note }),
        },
      });
    }
    let changed = fresh.length > 0;
    for (const event of takeoverEvents ?? []) {
      const key = `${event.id}:${event.kind}`;
      if (task.tracker.takeoverEventsFed.has(key)) continue;
      task.tracker.takeoverEventsFed.add(key);
      changed = true;
      const action = {
        takeover_notice: "requested a takeover",
        takeover_objection: "ended the takeover request",
        takeover_completed: "took over the task",
      }[event.kind];
      const message = `${event.by} ${action}.`;
      const actor = personRefFor(event.by);
      feedRecords.unshift({
        id: randomId("f"),
        type: event.kind,
        at: Date.parse(event.at),
        author: actor,
        importance: "normal",
        summary: message,
        task: taskView,
        scope,
        status: task.status,
      });
      echoLease(task, { event: event.kind, text: message, detail: { actor } });
    }
    if (changed) feedRecords.sort((left, right) => right.at - left.at);
    return changed;
  };

  const handleControl = async (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    route: string,
  ) => {
    const body = await readBody(request);
    let input: Record<string, unknown> = {};
    if (body.length > 0) {
      try {
        input = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      } catch {
        throw new RelayError("malformed", "The control body is not JSON.");
      }
    }
    const reply = (value: Record<string, unknown>) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const pairingAction = /^\/pairings\/([^/]+)\/(confirm|approve|refuse|expire)$/.exec(route);
    if (request.method === "POST" && pairingAction?.[1] && pairingAction[2]) {
      const pairingId = pairingAction[1];
      const action = pairingAction[2];
      const state =
        action === "confirm"
          ? confirmPairing(pairingId, String(input.code ?? ""), input.person as PersonInput)
          : action === "approve"
            ? approvePairing(pairingId)
            : action === "refuse"
              ? refusePairing(
                  pairingId,
                  input.reason as Refusal,
                  typeof input.login === "string" ? input.login : undefined,
                )
              : expirePairing(pairingId);
      reply({ state });
      return;
    }
    if (request.method === "POST" && route === "/needs") {
      seedNeeds(
        String(input.machineId),
        Number(input.count ?? 1),
        (input.kind as string | undefined) ?? undefined,
      );
      reply({});
      return;
    }
    if (request.method === "POST" && route === "/repositories") {
      seedRepositories(Number(input.count ?? 1));
      reply({});
      return;
    }
    if (request.method === "POST" && route === "/capabilities/bump") {
      reply({ capabilitiesVersion: bumpCapabilities() });
      return;
    }
    if (request.method === "POST" && route === "/capabilities/feature-locks") {
      const locks = input.featureLocks;
      const tools = input.toolPolicy;
      const memory = input.memoryPolicy;
      validateLocks(locks, tools, memory);
      reply({
        capabilitiesVersion: setFeatureLocks(
          locks as BanneretFeatureLocks | undefined,
          tools as CompanyToolPolicy | undefined,
          memory as CompanyMemoryPolicy | undefined,
        ),
      });
      return;
    }
    if (request.method === "POST" && route === "/bundle") {
      publishBundle(String(input.bundleSha));
      reply({});
      return;
    }
    if (request.method === "POST" && route === "/usage") {
      const machine = machines.get(String(input.machineId));
      if (!machine) throw new RelayError("not_found", "No such machine.");
      reply({ usage: machine.usage });
      return;
    }
    if (request.method === "POST" && route === "/snapshot/age") {
      const person = peopleByLogin.get(String(input.login));
      const heads = person === undefined ? undefined : snapshotHeads.get(person.id);
      if (heads === undefined)
        throw new RelayError("not_found", "That person has no snapshot head.");
      const shift = Number(input.minutes) * 60_000;
      for (const head of heads) {
        if (head.replacedAt !== null) head.replacedAt -= shift;
      }
      reply({ heads: heads.length });
      return;
    }
    if (request.method === "POST" && route === "/snapshot/rebuild") {
      const person = peopleByLogin.get(String(input.login));
      if (person === undefined || person.removed)
        throw new RelayError("not_found", "No such person.");
      const before = snapshotHeads.get(person.id)?.at(-1);
      const head = refreshHead(person);
      reply({ changed: head !== before, etag: head.etag });
      return;
    }
    if (request.method === "POST" && route === "/board/seed") {
      const list = input.tasks;
      let nextPr = 100;
      const seedTime = (value: unknown, name: string) => {
        const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
        if (!Number.isFinite(at)) throw new RelayError("malformed", `${name} must be a timestamp.`);
        return at;
      };
      const seedPrs = (value: unknown, now: number): Array<LinkedPr> => {
        if (value === undefined) return [];
        if (!Array.isArray(value)) throw new RelayError("malformed", "prs must be a list.");
        return value.map((entry: Record<string, unknown>) => {
          const state = String(entry.state ?? "open");
          const number = entry.number === undefined ? nextPr++ : Number(entry.number);
          if (!Number.isInteger(number) || number < 1)
            throw new RelayError("malformed", "A pull request number is a whole number from 1.");
          const approvals = entry.approvals === undefined ? noApprovalRule : entry.approvals;
          if (approvals !== null && spec.check("PrApprovals", approvals))
            throw new RelayError("malformed", "Invalid PR approvals.");
          return {
            baseBranch: String(entry.baseBranch ?? "main"),
            approvals: approvals as PrApprovals | null,
            candidates: Array.isArray(entry.canApprove)
              ? [...new Set(entry.canApprove.map(String))]
              : [],
            author: String(entry.author ?? ""),
            ...(typeof entry.headSha === "string" && { headSha: entry.headSha }),
            approvalOnly: entry.approvalOnly === true,
            number,
            state,
            checks: entry.checks === undefined ? null : String(entry.checks),
            mergedAt:
              state !== "merged"
                ? null
                : entry.mergedAt === undefined
                  ? now
                  : seedTime(entry.mergedAt, "mergedAt"),
          };
        });
      };
      if (!Array.isArray(list)) throw new RelayError("malformed", "tasks must be a list.");
      const seededBoards = seedBoards(input.boards);
      const boardById = new Map(seededBoards.map((board) => [board.id, board]));
      const now = Date.now();
      const before = approvalViews();
      const trackerUrl = (value: unknown) => {
        if (typeof value !== "string" || value.length > 2000 || !URL.canParse(value))
          throw new RelayError("malformed", "Expected a valid tracker URL.");
        return value;
      };
      boardTasks = list.map((raw: Record<string, unknown>) => {
        const login = raw.holder === undefined ? null : String(raw.holder);
        const known = login === null ? undefined : peopleByLogin.get(login);
        const holderId =
          login === null
            ? null
            : (known?.id ??
              holderIds.get(login) ??
              (() => {
                const id = randomId("p");
                holderIds.set(login, id);
                return id;
              })());
        const forced = raw.leaseState === "paused" || raw.leaseState === "conflict";
        const tracker = seedTracker(raw, now);
        if (tracker !== null && (login !== null || forced))
          throw new RelayError(
            "malformed",
            "A task with comments, assignees or labels gets its lease from them; drop holder and leaseState.",
          );
        const board = raw.board === undefined ? seededBoards[0]!.id : String(raw.board);
        if (!boardById.has(board))
          throw new RelayError("malformed", `Task ${String(raw.id)} names an unknown board.`);
        const askerUrls = raw.askerUrls;
        if (
          askerUrls !== undefined &&
          (askerUrls === null || typeof askerUrls !== "object" || Array.isArray(askerUrls))
        )
          throw new RelayError("malformed", "Expected a map of tracker URLs by login.");
        const config = boardById.get(board)!;
        const projectItem = raw.projectItem as BanneretProjectItem | undefined;
        const repository = typeof raw.repository === "string" ? raw.repository : undefined;
        if (config.project || projectItem) {
          if (!config.project || !projectItem)
            throw new RelayError("malformed", "Project cards need project items.");
          const problem = spec.check("BoardProjectItem", projectItem);
          if (problem) throw new RelayError("malformed", problem);
          if (
            projectItem.draftId &&
            (raw.repository !== undefined ||
              raw.projectKey !== undefined ||
              raw.taskUrl !== undefined ||
              raw.askerUrls !== undefined)
          )
            throw new RelayError("malformed", "A project draft has only a project reference.");
          if (!projectItem.draftId && !repository)
            throw new RelayError("malformed", "A project issue needs a repository.");
          if (
            config.mode === "status" &&
            !config.project.statusOptions.some(
              (option) => option.id === (projectItem.status ?? "no_status"),
            )
          )
            throw new RelayError("malformed", "Choose a status on this project.");
        }
        const prs = seedPrs(raw.prs, now);
        if (projectItem?.draftId !== undefined && prs.length > 0)
          throw new RelayError("malformed", "A project draft cannot link pull requests.");
        return {
          id: String(raw.id),
          title: String(raw.title ?? raw.id),
          ...(raw.taskUrl !== undefined && { taskUrl: trackerUrl(raw.taskUrl) }),
          ...(askerUrls !== undefined && {
            askerUrls: new Map(
              Object.entries(askerUrls).map(([login, url]) => [login, trackerUrl(url)]),
            ),
          }),
          board,
          ...(projectItem && { projectItem }),
          ...(repository && { repository }),
          column: String(raw.column ?? "free"),
          status: String(raw.status ?? "planned"),
          holder: login === null || holderId === null ? null : { id: holderId, login },
          prs,
          openedAt: raw.openedAt === undefined ? now : seedTime(raw.openedAt, "openedAt"),
          closedAt:
            raw.closedAt === undefined || raw.closedAt === null
              ? null
              : seedTime(raw.closedAt, "closedAt"),
          preview:
            typeof raw.preview === "object" && raw.preview !== null
              ? (raw.preview as { state: string; url?: string })
              : null,
          checked: null,
          forcedLeaseState: forced ? (raw.leaseState as "paused" | "conflict") : null,
          leaseUnknown: raw.leaseUnknown === true,
          tracker,
          branch: raw.branch === undefined ? null : String(raw.branch),
          projectKey: repository
            ? repositoryKey(repository, config.project?.host)
            : raw.projectKey === undefined
              ? null
              : String(raw.projectKey),
          restsOn: Array.isArray(raw.restsOn) ? raw.restsOn.map(String) : [],
          since: now,
          // A tracker-backed lease is signalled by its holder's comments and heartbeats only.
          lastSignalAt: tracker === null ? now : 0,
        };
      });
      const hadProjects = boards.some((entry) => entry.project);
      boards = seededBoards;
      const hasProjects = boards.some((entry) => entry.project);
      if (hadProjects || hasProjects) snapshotHeads.clear();
      if (hadProjects !== hasProjects) bumpCapabilities();
      boardPartial = input.partial === true;
      for (const task of boardTasks) {
        if (task.tracker) advertiseSeededTakeoverHistory(task.tracker.comments);
        feedReleases(task);
      }
      boardSeeded = true;
      settleApprovals();
      refreshAllHeads();
      notifyApprovalChanges(before);
      reply({ tasks: boardTasks.length });
      return;
    }
    if (request.method === "POST" && route === "/board/tracker") {
      const task = boardTasks.find((candidate) => candidate.id === String(input.taskId));
      if (task === undefined) throw new RelayError("not_found", "No such task.");
      if (task.tracker === null)
        throw new RelayError(
          "malformed",
          "That task was seeded without comments, assignees or labels.",
        );
      const now = Date.now();
      const comments = seedComments(input.comments, now, task.tracker.comments.length);
      task.tracker.comments.push(...comments);
      advertiseSeededTakeoverHistory(comments);
      if (input.assignees !== undefined)
        task.tracker.assignees = seedNames(input.assignees, "assignees");
      if (input.labels !== undefined) task.tracker.labels = seedNames(input.labels, "labels");
      feedReleases(task);
      if (taskThreads.has(task.id) && comments.length) {
        const fresh = new Set(comments);
        foldTracker(task.tracker, now, (comment, holder, release) => {
          if (!fresh.has(comment)) return;
          if (release) {
            const reason = release.reasonText ?? REASON_WORDS[release.reason] ?? release.reason;
            echoLease(task, {
              event: release.reason === "handing_over" ? "lease_handed_over" : "lease_released",
              text: release.by + " released the task: " + reason + ".",
              // What the releaser typed says more than the code, so it wins, as in the text.
              detail: {
                actor: personRefFor(release.by),
                reason: release.reasonText ?? release.reason,
              },
            });
          } else
            echoLease(task, {
              event: "lease_taken",
              text: holder + " took the task.",
              detail: { actor: personRefFor(holder!) },
            });
        });
      }
      refreshAllHeads();
      reply({ comments: task.tracker.comments.length });
      return;
    }
    if (request.method === "POST" && route === "/map/seed") {
      const mode = () =>
        multiplePlans !== null ? "multi" : stagePlan !== null ? "single" : "none";
      const before = mode();
      const since = Date.now();
      const readPlan = (
        plan: unknown,
        statusInput: unknown,
        multiMap: boolean,
        partial = false,
      ): StagePlanSource => {
        const statuses = new Map<string, string>();
        if (
          typeof statusInput === "object" &&
          statusInput !== null &&
          !Array.isArray(statusInput)
        ) {
          for (const [id, status] of Object.entries(statusInput)) statuses.set(id, String(status));
        } else if (statusInput !== undefined) {
          throw new RelayError("malformed", "Statuses must map item ids to statuses.");
        }
        if (
          typeof plan === "object" &&
          plan !== null &&
          (plan as { unreadable?: unknown }).unreadable === true
        ) {
          return {
            kind: "broken",
            reason: "unreachable",
            detail: "The stage plan file could not be read.",
            since,
          };
        }
        const checked = checkStagePlan(plan, multiMap);
        return checked.ok
          ? { kind: "ok", plan: checked.plan, statuses, partial }
          : { kind: "broken", reason: "malformed", detail: checked.detail, since };
      };
      if ("maps" in input) {
        if (!Array.isArray(input.maps) || input.maps.length > 50)
          throw new RelayError("malformed", "Maps must be a list of up to 50 plans.");
        const entries: BanneretMapIndexEntry[] = input.maps.map((raw: BanneretMapIndexEntry) => ({
          id: raw?.id,
          title: raw?.title,
          location: raw?.location,
        }));
        const problem = spec.check("SnapshotMaps", { maps: entries });
        if (problem !== null || new Set(entries.map(({ id }) => id)).size !== entries.length)
          throw new RelayError("malformed", "Each map needs a unique id, title and location.");
        multiplePlans = entries.map((entry, index) => {
          const raw = (
            input.maps as ReadonlyArray<{
              plan?: unknown;
              statuses?: unknown;
              partial?: unknown;
            }>
          )[index]!;
          return { ...entry, source: readPlan(raw.plan, raw.statuses, true, raw.partial === true) };
        });
        stagePlan = null;
      } else {
        const wrapped = "plan" in input;
        const plan = wrapped ? input.plan : input;
        stagePlan =
          plan === null ? null : readPlan(plan, wrapped ? input.statuses : undefined, false);
        multiplePlans = null;
      }
      plansSince = since;
      refreshAllHeads();
      if (before !== mode()) bumpCapabilities();
      reply({
        state:
          multiplePlans !== null
            ? "multi_map"
            : stagePlan === null
              ? "none"
              : stagePlan.kind === "ok"
                ? "ok"
                : "not_measured",
      });
      return;
    }
    if (request.method === "POST" && route === "/feed/seed") {
      const count = input.count === undefined ? 3 : Number(input.count);
      if (!Number.isInteger(count) || count < 0 || count > 1000)
        throw new RelayError("malformed", "count must be a whole number from 0 to 1000.");
      const taskId = input.taskId === undefined ? null : String(input.taskId);
      const task = taskId === null ? undefined : boardTasks.find((c) => c.id === taskId);
      if (taskId !== null && task === undefined) throw new RelayError("not_found", "No such task.");
      const now = Date.now();
      const taskView = task ? taskRefView(task, boardTasks.indexOf(task)) : null;
      const scope = task ? historyScope(task) : null;
      feedRecords = Array.from({ length: count }, (_, index) => ({
        id: randomId("f"),
        type: String(input.type ?? "built"),
        // Newest first, one minute apart.
        at: now - index * 60_000,
        author: input.by === undefined ? null : personRefFor(String(input.by)),
        importance: String(input.importance ?? "normal"),
        summary: `Feed entry ${index + 1} of ${count}.`,
        task: taskView,
        scope,
        status: task?.status ?? null,
        ...(String(input.type ?? "built") === "released"
          ? { release: { reason: "done", freeToContinue: false } }
          : {}),
      }));
      refreshAllHeads();
      reply({ entries: feedRecords.length });
      return;
    }
    if (request.method === "POST" && route === "/graveyard/seed") {
      const cause = typeof input.cause === "string" ? input.cause : "";
      if (cause.length < 1 || cause.length > 500)
        throw new RelayError("malformed", "cause must be 1 to 500 characters.");
      const count = input.count === undefined ? 1 : Number(input.count);
      if (!Number.isInteger(count) || count < 0 || count > 1000)
        throw new RelayError("malformed", "count must be a whole number from 0 to 1000.");
      const taskId = input.taskId === undefined ? null : String(input.taskId);
      const task = taskId === null ? undefined : boardTasks.find((c) => c.id === taskId);
      if (taskId !== null && task === undefined) throw new RelayError("not_found", "No such task.");
      const now = Date.now();
      const taskView = task ? taskRefView(task, boardTasks.indexOf(task)) : null;
      const scope = task ? historyScope(task) : null;
      graveyardRecords = Array.from({ length: count }, (_, index) => {
        const ruledAt = now - index * 60_000;
        return {
          task:
            taskView ??
            taskRefView(
              {
                id: randomId("t"),
                title: `Ruled dead task ${index + 1}`,
                openedAt: ruledAt - 24 * 3_600_000,
                closedAt: ruledAt,
              },
              99,
            ),
          scope,
          cause,
          ruledAt,
          by: input.by === undefined ? null : personRefFor(String(input.by)),
        };
      });
      refreshAllHeads();
      reply({ entries: graveyardRecords.length });
      return;
    }
    if (request.method === "POST" && route === "/checked/seed") {
      const task = boardTasks.find((candidate) => candidate.id === String(input.taskId));
      if (task === undefined) throw new RelayError("not_found", "No such task.");
      if (task.projectItem?.draftId !== undefined)
        throw new RelayError("malformed", "A project draft cannot link pull requests.");
      const by = String(input.by ?? "");
      if (by === "") throw new RelayError("malformed", "by must be a person id.");
      const checker = people.get(by);
      if (checker === undefined) throw new RelayError("not_found", "No such person for by.");
      const ignoredReason = has(checker, "board.signOff")
        ? undefined
        : `${checker.login} does not hold the sign-off role.`;
      const valid = ignoredReason === undefined;
      const before = approvalViews();
      task.holder = null;
      task.prs = [
        {
          number: 100 + boardTasks.indexOf(task),
          baseBranch: "main",
          approvals: noApprovalRule,
          candidates: [],
          author: "",
          approvalOnly: false,
          state: "merged",
          checks: "passing",
          mergedAt: Date.now(),
        },
      ];
      task.closedAt ??= Date.now();
      task.status = valid ? "checked" : "built";
      task.column = valid ? "shipped" : "validating";
      task.checked = {
        by: { id: checker.id, login: checker.login },
        at: Date.now(),
        valid,
        ...(ignoredReason === undefined ? {} : { ignoredReason }),
      };
      settleApprovals();
      refreshAllHeads();
      notifyApprovalChanges(before);
      reply({ valid });
      return;
    }
    if (request.method === "POST" && route === "/pool/offer/expire") {
      pool.expireOffer(String(input.sandboxId));
      reply({});
      return;
    }
    if (request.method === "POST" && route === "/lease/age") {
      const task = boardTasks.find((candidate) => candidate.id === String(input.taskId));
      if (task === undefined || leaseOf(task, Date.now()) === undefined)
        throw new RelayError("not_found", "That task has no lease.");
      const shift = Number(input.hours) * 3_600_000;
      task.lastSignalAt -= shift;
      task.since -= shift;
      // A tracker-backed lease ages from its comments, so they move back too.
      if (task.tracker !== null) {
        task.tracker.comments = task.tracker.comments.map((comment) => ({
          ...comment,
          createdAt: iso(Date.parse(comment.createdAt) - shift),
          updatedAt: iso(Date.parse(comment.updatedAt) - shift),
        }));
      }
      refreshAllHeads();
      reply({});
      return;
    }
    if (request.method === "POST" && route === "/machines/age") {
      const machine = machines.get(String(input.machineId));
      if (machine === undefined || machine.lastHeardAt === null)
        throw new RelayError("not_found", "That machine has not been heard from.");
      const shift = Number(input.seconds) * 1000;
      machine.lastHeardAt -= shift;
      // The machine's whole clock moves: its sessions entered their states that much earlier too.
      machine.teamStates = new Map(
        [...machine.teamStates].map(([id, team]) => [id, { ...team, since: team.since - shift }]),
      );
      refreshAllHeads();
      reply({});
      return;
    }
    if (request.method === "POST" && route === "/outside/check") {
      const person = peopleByLogin.get(String(input.login));
      if (!person || person.admission !== "outside")
        throw new RelayError("not_found", "Unknown outside collaborator.");
      const reason = input.reason;
      if (reason === null) delete person.outsideReason;
      else if (
        [
          "outside_check_pending",
          "outside_grant_lost",
          "outside_entry_removed",
          "outside_2fa_off",
          "outside_identity_mismatch",
        ].includes(String(reason))
      ) {
        person.outsideReason = reason as OutsideReason;
        closeStreams((stream) => stream.personId === person.id);
        if (reason !== "outside_check_pending") removeStaff(person.login);
      } else throw new RelayError("malformed", "Unknown outside check result.");
      reply({});
      return;
    }
    if (request.method === "POST" && route === "/staff/admission") {
      const person = peopleByLogin.get(String(input.login));
      const admission = input.admission;
      if (!person || person.removed) throw new RelayError("not_found", "No such person.");
      if (admission !== "member" && admission !== "outside")
        throw new RelayError("malformed", "Unknown admission.");
      if (admission === "outside" && !roleOf(person).forOutside)
        throw new RelayError("role_not_for_outside", "Choose a role for outside collaborators.");
      person.admission = admission;
      capabilitiesRevision++;
      reply({});
      return;
    }
    if (request.method === "POST" && route === "/staff/remove") {
      removeStaff(String(input.login));
      reply({});
      return;
    }
    throw new RelayError("not_found", `No control call ${request.method} ${route}.`);
  };

  const server = NodeHttp.createServer((request, response) => {
    const target = request.url ?? "/";
    const queryAt = target.indexOf("?");
    const path = queryAt === -1 ? target : target.slice(0, queryAt);
    const query = new URLSearchParams(queryAt === -1 ? "" : target.slice(queryAt + 1));
    const handled = path.startsWith(`${PREFIX}/`)
      ? handleRelay(request, response, path.slice(PREFIX.length), query)
      : path.startsWith(`${CONTROL_PREFIX}/`)
        ? handleControl(request, response, path.slice(CONTROL_PREFIX.length))
        : Promise.reject(new RelayError("not_found", "Not a relay v1 path."));
    handled.catch((cause: unknown) => {
      const error =
        cause instanceof RelayError
          ? cause
          : new RelayError("internal", "The fake relay failed.", undefined);
      const template = path.startsWith(`${PREFIX}/`)
        ? PREFIX + (spec.routeTemplate(path.slice(PREFIX.length)) ?? "/{route}")
        : path.startsWith(`${CONTROL_PREFIX}/`)
          ? CONTROL_PREFIX + "/{route}"
          : "/{route}";
      log(`fake relay: ${request.method} ${template} -> ${error.code}`);
      if (response.headersSent) response.end();
      else sendError(response, error);
    });
  });

  if (options.officeFixture) {
    const company = options.officeFixture === "company";
    boards = Array.from({ length: 50 }, (_, i) => ({
      id: "board-" + String(i + 1).padStart(2, "0"),
      title: "Board " + (i + 1),
    }));
    for (let i = 0; i < (company ? 500 : 2000); i++) {
      const person = personFor(
        i === 0 ? defaultPerson : { login: "builder-" + String(i).padStart(4, "0") },
      );
      if (!company) continue;
      const board = boards[Math.floor(i / 10)]!.id;
      presence.set(person.id, { presence: "available", seatBoard: board });
      for (const provider of ["codex", "claude", "cursor"])
        fixtureSessions.push({
          board,
          heardAt: startedAt,
          session: {
            id: "s_" + i + "_" + provider,
            personId: person.id,
            provider,
            state: "working",
            since: iso(startedAt),
          },
        });
    }
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", () => resolve());
  });
  const sweeper = setInterval(sweepWork, 1000);
  sweeper.unref();
  const address = server.address() as NodeNet.AddressInfo;
  const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
  const url = `http://${host}:${address.port}`;

  return {
    url,
    baseUrl: `${url}${PREFIX}`,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(sweeper);
        closeStreams(() => true);
        server.close(() => {
          alarms?.close();
          resolve();
        });
        server.closeAllConnections();
      }),
    confirmPairing,
    approvePairing,
    refusePairing,
    expirePairing,
    approve: (code, person = defaultPerson) => {
      const pairing = pairingByCode(code);
      const state = confirmPairing(pairing.id, code, person);
      return state === "awaiting_approval" ? approvePairing(pairing.id) : state;
    },
    refuse: (code, reason) => refusePairing(pairingByCode(code).id, reason),
    seedNeeds,
    seedRepositories,
    bumpCapabilities,
    signCapabilities,
    rotateCapabilitiesKey: () => {
      previousCapabilitiesKey = capabilitiesKey;
      capabilitiesKey = generateMachineKey();
    },
    setOwnership,
    setFeatureLocks,
    publishBundle,
    setSkills,
    removeStaff,
    introspectSource,
  };
};
