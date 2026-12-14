import { filterVerifiedRelayNeeds } from "../NeedsWorkspace.ts";
import {
  APPROVAL_REQUESTS_FLAG,
  APPROVAL_REQUEST_NEEDS_KIND,
  APPROVAL_REQUEST_NEEDS_TITLE,
  ApprovalFingerprint,
  approvalRequestFeatures,
  type ApprovalRequestAction,
  type ApprovalRequestResult,
  type PersonaHubAction,
  type PersonaHubResult,
  type TeamPersonAction,
  type TeamPersonResult,
  banneretNeedSourceFeatures,
  banneretNeedVisible,
  type BanneretFeature,
} from "@t3tools/contracts";
import { approvalRequests } from "./ApprovalRequests.ts";
import { dutyLoopEnabled } from "../personas/dutyLoop.ts";
import { dutyUsage } from "../personas/dutyUsage.ts";
import { savedDutyReports } from "../personas/savedReports.ts";
import { savedToolCalls } from "../personas/savedToolCalls.ts";
import {
  makePersonaDesk,
  runPersonaHeartbeats,
  runPersonaToolCalls,
  type PersonaDesk,
} from "./Personas.ts";
import { runTeamPerson, teamPersonOffer } from "./TeamPerson.ts";
import { Features } from "../Features.ts";
// oxlint-disable effecttsgo/global-fetch-in-effect -- the relay's event stream is one long-lived fetch; redirects, connect and idle time are capped here.
// Banneret Hub: Today, Needs you, the board and the relay's event stream for an enrolled environment.
// One feed per relay this environment has an enrolment with, each with its own event stream and
// snapshot cache, open only while that relay's enrolment is `configured`; an environment that has
// not joined makes no relay call. Relay answers are reshaped field by field (relay strings
// stay plain data), and the last good answer is kept so a screen is never blank while the relay is
// away. The board, the map, the feed, the graveyard and the team come from the snapshot (Snapshot.ts), each read only
// when capabilities advertise the snapshot and its section; older feed and graveyard pages, and one
// task for the Task tab, are read on request.
import {
  CHAT_PAUSE_CHANGED_EVENT,
  BANNERET_RELAY_FEED_WS_METHODS,
  BANNERET_MULTI_MAP_FLAG,
  ChatNotice,
  ChatAsk,
  ChatRead,
  type ChannelAction,
  type ChannelResult,
  type CapabilitiesStamp,
  type BanneretEnrolmentView,
  type BanneretFeedBoardRead,
  type BanneretFeedDeepLink,
  type BanneretFeedEntriesRead,
  type BanneretFeedEntryPage,
  type BanneretFeedEntryPageRead,
  type BanneretFeedMapRead,
  type BanneretGraveyardPage,
  type BanneretGraveyardPageRead,
  type BanneretGraveyardRead,
  type BanneretFeedState,
  type BanneretFeedNeedsItem,
  type BanneretFeedNeedsPage,
  type BanneretFeedNeedsRead,
  type BanneretFeedNotMeasured,
  type BanneretFeedProblem,
  type BanneretSnapshotRetryResult,
  type BanneretFeedToday,
  type BanneretFeedTodayRead,
  type BanneretTaskRead,
  BanneretOfficeError,
  OfficeAgentPage,
  OfficeRoomPage,
  OfficeSummary,
  OfficeDirectory,
  type BanneretTeamRead,
  type ElsewhereOwners,
  type RelayCapability,
  isRelayCapability,
} from "@t3tools/contracts";
import { locatorForNeedsItem } from "../NeedsLocatorOf.ts";
import { AGENT_ASK_ROUTING_FLAG, BANNERET_STATUS_COLUMNS_FLAG } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { acceptNeedsOrchestrator, makeHandoffs } from "../chat/Handoffs.ts";
import { ServedSkills } from "../skills/ServedSkills.ts";
import {
  NO_WORKFLOW_DOCUMENTS,
  readWorkflow,
  WorkflowDocuments,
  type WorkflowDocument,
  type WorkflowDocumentsShape,
} from "./WorkflowDocument.ts";
import { makeDeliveries } from "../chat/Deliveries.ts";
import { postReview } from "../chat/PostReview.ts";
import { promote } from "../chat/Promote.ts";
import { type FindTracker, loadedDriverEntries, trackerDrivers } from "../trackers.ts";
import { catchUpChat, channelAction, chatUnavailable } from "./ChatSync.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./Enrolment.ts";
import {
  ownershipSnapshot,
  suspendWorkspacePlugins,
  readSavedOwnership,
  writeSavedOwnership,
  type SavedOwnership,
} from "../sources/ownership.ts";
import { retrySignOuts } from "../sources/tokens.ts";
import { RelayCallError, type RelayReply } from "./RelayClient.ts";
import {
  boardTaskIndex,
  boardTaskRef,
  liveTaskActivity,
  makeSnapshotReader,
  boardHeadKeys,
  reshapeBoards,
  reshapeMaps,
  mapPlanHeadKeys,
  reshapeMap,
  reshapeFeedPage,
  reshapeGraveyardPage,
  reshapeTask,
  machinesByOwner,
  unquoteEtag,
} from "./Snapshot.ts";

export interface RelayFeedOptions {
  /** First reconnect delay; it doubles up to `maxRetryMs`. */
  readonly retryMs: number;
  readonly maxRetryMs: number;
  /** The relay comments every 25 s; a stream silent for this long is reopened. */
  readonly idleMs: number;
  readonly connectMs: number;
  /** How often machine labels for deep links may be reread. */
  readonly machinesRefreshMs: number;
  /** How often the snapshot head is reread without a hint from the heartbeat. */
  readonly snapshotPollMs: number;
}

const decodeOfficeDirectory = Schema.decodeUnknownOption(OfficeDirectory);
const decodeOfficeSummary = Schema.decodeUnknownOption(OfficeSummary);
const decodeOfficeAgentPage = Schema.decodeUnknownOption(OfficeAgentPage);
const decodeOfficeRoomPage = Schema.decodeUnknownOption(OfficeRoomPage);
const encodeActivitySignature = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const DEFAULT_OPTIONS: RelayFeedOptions = {
  retryMs: 2000,
  maxRetryMs: 60_000,
  idleMs: 75_000,
  connectMs: 10_000,
  machinesRefreshMs: 60_000,
  snapshotPollMs: 60_000,
};

/** One relay's feed. */
interface RelayFeedInstance {
  readonly agents: (cursor: string) => Effect.Effect<OfficeAgentPage | null>;
  readonly room: (
    board: string | null,
    cursor?: string | undefined,
  ) => Effect.Effect<OfficeRoomPage | null>;
  readonly chat: (action: ChannelAction) => Effect.Effect<ChannelResult>;
  readonly today: (since?: string) => Effect.Effect<BanneretFeedTodayRead>;
  readonly needs: (cursor: string | undefined) => Effect.Effect<BanneretFeedNeedsRead>;
  readonly retrySnapshot: Effect.Effect<BanneretSnapshotRetryResult>;
  /** An older feed page, from a `nextCursor`. */
  readonly feedPage: (cursor: string) => Effect.Effect<BanneretFeedEntryPageRead>;
  /** An older graveyard page, from a `nextCursor`. */
  readonly graveyardPage: (cursor: string) => Effect.Effect<BanneretGraveyardPageRead>;
  /** One task with its preview and sign-off; `notFound` when the relay does not know it. */
  readonly task: (taskId: string) => Effect.Effect<BanneretTaskRead>;
  readonly approvalRequests: (
    action: ApprovalRequestAction,
  ) => Effect.Effect<ApprovalRequestResult>;
  readonly personas: (action: PersonaHubAction) => Effect.Effect<PersonaHubResult>;
  /** The Team person panel's controls: what one person offers this viewer, and the wake itself. */
  readonly teamPerson: (action: TeamPersonAction) => Effect.Effect<TeamPersonResult>;
  /** The persona desk, or null while this machine has not joined. */
  readonly personaDesk: Effect.Effect<PersonaDesk | null>;
  readonly events: Stream.Stream<BanneretFeedState>;
  /** The capabilities `mcpTools`, as last read; null until capabilities have been read. */
  readonly mcpTools: Effect.Effect<ReadonlyArray<RelayMcpTool> | null>;
  /** What Banneret does not own here; null without `owners`, or before capabilities are read. */
  readonly elsewhere: Effect.Effect<ElsewhereOwners | null>;
  /** Whether the relay's last capabilities carry the chat flag `agent_lane`. */
  readonly agentLane: Effect.Effect<boolean>;
  /** Whether they carry `recipes` as well (recipes need the lane). */
  readonly recipes: Effect.Effect<boolean>;
}

/** One capabilities `mcpTools` entry as the Hub keeps it. */
export interface RelayMcpTool {
  readonly name: string;
  readonly requires?: string;
  readonly capability?: RelayCapability;
}

/** Every call names its relay; a relay this environment has no enrolment with answers as not joined. */
interface FeedService {
  readonly agents: (
    origin: string,
    cursor: string,
  ) => Effect.Effect<OfficeAgentPage | null, BanneretOfficeError>;
  readonly room: (
    origin: string,
    board: string | null,
    cursor?: string | undefined,
  ) => Effect.Effect<OfficeRoomPage | null, BanneretOfficeError>;
  readonly chat: (origin: string, action: ChannelAction) => Effect.Effect<ChannelResult>;
  readonly teamPerson: (
    origin: string,
    action: TeamPersonAction,
  ) => Effect.Effect<TeamPersonResult>;
  readonly today: (relayOrigin: string, since?: string) => Effect.Effect<BanneretFeedTodayRead>;
  readonly needs: (
    relayOrigin: string,
    cursor: string | undefined,
  ) => Effect.Effect<BanneretFeedNeedsRead>;
  readonly retrySnapshot: (relayOrigin: string) => Effect.Effect<BanneretSnapshotRetryResult>;
  readonly feedPage: (
    relayOrigin: string,
    cursor: string,
  ) => Effect.Effect<BanneretFeedEntryPageRead>;
  readonly graveyardPage: (
    relayOrigin: string,
    cursor: string,
  ) => Effect.Effect<BanneretGraveyardPageRead>;
  readonly task: (relayOrigin: string, taskId: string) => Effect.Effect<BanneretTaskRead>;
  readonly approvalRequests: (
    relayOrigin: string,
    action: ApprovalRequestAction,
  ) => Effect.Effect<ApprovalRequestResult>;
  readonly personas: (
    relayOrigin: string,
    action: PersonaHubAction,
  ) => Effect.Effect<PersonaHubResult>;
  /** Server only, for personal persona chats; null for a relay not joined. */
  readonly personaDesk: (relayOrigin: string) => Effect.Effect<PersonaDesk | null>;
  readonly events: (relayOrigin: string) => Stream.Stream<BanneretFeedState>;
  /** Server only, for the agent toolkit; null for a relay not joined or whose capabilities are unread. */
  readonly mcpTools: (relayOrigin: string) => Effect.Effect<ReadonlyArray<RelayMcpTool> | null>;
  readonly elsewhere: (relayOrigin: string) => Effect.Effect<ElsewhereOwners | null>;
  /** Whether that relay offers the agent lane now; false when it is not joined. */
  readonly agentLane: (relayOrigin: string) => Effect.Effect<boolean>;
  /** Whether it offers recipes as well. */
  readonly recipes: (relayOrigin: string) => Effect.Effect<boolean>;
}

const NOT_JOINED = { joined: false, value: null, fetchedAt: null } as const;
const FEATURE_UNAVAILABLE = { ...NOT_JOINED, code: "feature_unavailable" } as const;
const CHAT_FEATURE_UNAVAILABLE = {
  ok: false,
  code: "feature_unavailable",
  message: "This feature is off in this workspace.",
} as const;

const chatFeatures: Partial<Record<ChannelAction["kind"], BanneretFeature>> = {
  handoffs: "handoffs",
  offerHandoff: "handoffs",
  acceptHandoff: "handoffs",
  advanceHandoff: "handoffs",
  withdrawHandoff: "handoffs",
  declineHandoff: "handoffs",
  ownerAsks: "asks",
  officeAsks: "asks",
  askDecision: "asks",
  askConfirm: "asks",
  askRoute: "asks",
  askChoose: "asks",
  askAddAgent: "asks",
  answer: "asks",
  discuss: "asks",
  reviewAsks: "reviewRequests",
  postReview: "reviewRequests",
  startReview: "reviewRequests",
  selfCheck: "reviewRequests",
  promote: "reviewRequests",
};

const NOT_JOINED_SNAPSHOT: BanneretFeedState = {
  joined: false,
  live: false,
  since: null,
  sectionsKnown: false,
  sections: [],
  needsCount: null,
  revision: 0,
  board: null,
  map: null,
  feed: null,
  graveyard: null,
  team: null,
};

/** A reference, so a server built without the feed layer answers as an environment that never joined. */
export class BanneretRelayFeed extends Context.Reference<FeedService>(
  "t3/banneret/relay/RelayFeed/BanneretRelayFeed",
  {
    defaultValue: () => ({
      room: () => Effect.succeed(null),
      agents: () => Effect.succeed(null),
      approvalRequests: () => Effect.succeed({ kind: "off" }),
      personas: () => Effect.succeed({ kind: "off" }),
      personaDesk: () => Effect.succeed(null),
      chat: () => Effect.succeed(chatUnavailable),
      teamPerson: () => Effect.succeed({ kind: "controls", canWake: false }),
      today: () => Effect.succeed(NOT_JOINED),
      needs: () => Effect.succeed(NOT_JOINED),
      retrySnapshot: () => Effect.succeed({ refreshed: false }),
      feedPage: () => Effect.succeed(NOT_JOINED),
      graveyardPage: () => Effect.succeed(NOT_JOINED),
      task: () => Effect.succeed(NOT_JOINED),
      events: () => Stream.concat(Stream.make(NOT_JOINED_SNAPSHOT), Stream.never),
      mcpTools: () => Effect.succeed(null),
      elsewhere: () => Effect.succeed(null),
      agentLane: () => Effect.succeed(false),
      recipes: () => Effect.succeed(false),
    }),
  },
) {}

type Fields = Readonly<Record<string, unknown>>;
type LabelFor = (environmentId: string) => string | undefined;

const fields = (value: unknown): Fields | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
const text = (value: unknown, max = 500): string | undefined =>
  typeof value === "string" ? value.slice(0, max) : undefined;
const list = (value: unknown, max = 100): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value.slice(0, max) : [];
const defined = <T>(items: ReadonlyArray<T | undefined>): Array<T> =>
  items.filter((item): item is T => item !== undefined);
const optional = <K extends string, V>(key: K, value: V | undefined) =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;

// Anything but an https address hides the button: the company chose not to use the default.
const httpsOrEmpty = (value: unknown) => {
  const url = text(value, 2048);
  return url && URL.canParse(url) && new URL(url).protocol === "https:" ? url : "";
};

const person = (value: unknown) => {
  const login = text(fields(value)?.login, 64);
  return login === undefined ? undefined : { login };
};

const task = (value: unknown) => {
  const source = fields(value);
  const title = text(source?.title, 300);
  if (title === undefined) return undefined;
  return {
    title,
    ...optional("id", text(source?.id, 64)),
    ...optional("url", text(source?.url, 2048)),
  };
};

/** The pull request behind a shipped item: `{number, url, repo}`, all required. */
const shippedPr = (value: unknown) => {
  const source = fields(value);
  const number = source?.number;
  const url = text(source?.url, 2048);
  const repo = text(source?.repo, 200);
  return typeof number === "number" &&
    Number.isInteger(number) &&
    url !== undefined &&
    repo !== undefined
    ? { number, url, repo }
    : undefined;
};

// A stuck item has a task or a subject, never both; the task wins if a relay sends both. A subject
// needs a repo or a job.
const stuckSubject = (value: unknown) => {
  const source = fields(value);
  const repo = text(source?.repo, 200);
  const job = fields(source?.job);
  const jobName = text(job?.name, 200);
  if (repo === undefined && jobName === undefined) return undefined;
  const run = fields(source?.run);
  const runName = text(run?.name, 200);
  const runUrl = text(run?.url, 2048);
  const jobUrl = text(job?.url, 2048);
  return {
    ...optional("repo", repo),
    ...(runName === undefined || runUrl === undefined
      ? {}
      : { run: { name: runName, url: runUrl } }),
    ...(jobName === undefined
      ? {}
      : { job: { name: jobName, ...(jobUrl === undefined ? {} : { url: jobUrl }) } }),
  };
};

const deepLink = (value: unknown, labelFor: LabelFor): BanneretFeedDeepLink | undefined => {
  const source = fields(value);
  const environmentId = text(source?.environmentId, 128);
  if (environmentId === undefined) return undefined;
  return {
    environmentId,
    ...optional("threadId", text(source?.threadId, 64)),
    ...optional("machineLabel", labelFor(environmentId)),
  };
};

const isApprovalFingerprint = Schema.is(ApprovalFingerprint);
const isChatAsk = Schema.is(ChatAsk);
const isChatRead = Schema.is(ChatRead);
const isChatNotice = Schema.is(ChatNotice);
const needsItem = (value: unknown, labelFor: LabelFor): BanneretFeedNeedsItem | undefined => {
  const source = fields(value);
  const id = text(source?.id, 64);
  const kind = text(source?.kind, 64);
  if (kind === APPROVAL_REQUEST_NEEDS_KIND) {
    const createdAt = text(source?.createdAt, 64);
    return id !== undefined && isApprovalFingerprint(id) && createdAt !== undefined
      ? {
          id,
          kind,
          createdAt,
          title: APPROVAL_REQUEST_NEEDS_TITLE,
          locator: { kind: "approvalRequest", fingerprint: id },
        }
      : undefined;
  }
  const title = text(source?.title, 300);
  const createdAt = text(source?.createdAt, 64);
  if (id === undefined || kind === undefined || title === undefined || createdAt === undefined) {
    return undefined;
  }
  const item = {
    id,
    kind,
    title,
    createdAt,
    ...(typeof source?.count === "number" &&
      Number.isInteger(source.count) &&
      source.count > 0 && { count: source.count }),
    ...optional("askId", text(source?.askId, 64)),
    ...optional("handoffId", text(source?.handoffId, 64)),
    ...optional("personaRequestId", text(source?.personaRequestId, 64)),
    ...(source?.step === "waiting_release" || source?.step === "waiting_take"
      ? { step: source.step }
      : {}),
    ...optional("goal", text(source?.goal, 300)),
    ...optional("conversationId", text(source?.conversationId, 64)),
    ...optional("handleId", text(source?.handleId, 64)),
    ...(isChatAsk(source?.ask) ? { ask: source.ask } : {}),
    ...(isChatRead(source?.chatRead) ? { chatRead: source.chatRead } : {}),
    ...optional("recommendation", text(source?.recommendation, 500)),
    ...optional("from", person(source?.from)),
    ...optional("url", text(source?.url, 2048)),
    ...optional("deepLink", deepLink(source?.deepLink, labelFor)),
  } satisfies Omit<BanneretFeedNeedsItem, "locator">;
  return { ...item, locator: locatorForNeedsItem(item) };
};

const notMeasured = (value: unknown): BanneretFeedNotMeasured | undefined => {
  const source = fields(value);
  const sourceName = text(source?.source, 64);
  const reason = text(source?.reason, 64);
  const since = text(source?.since, 64);
  return sourceName === undefined || reason === undefined || since === undefined
    ? undefined
    : {
        source: sourceName,
        reason,
        since,
        ...optional("kind", text(source?.kind, 32)),
        ...optional("detail", text(source?.detail, 240)),
        ...optional("label", text(source?.label, 80)),
      };
};

const MAX_FOLD_SECONDS = 31_536_000; // one year

const positiveInt = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_FOLD_SECONDS)
    : undefined;

const block = <T>(value: unknown, item: (value: unknown) => T | undefined) => {
  const source = fields(value);
  return {
    state: text(source?.state, 32) ?? "not_measured",
    items: defined(list(source?.items, 20).map(item)),
    notMeasured: defined(list(source?.notMeasured, 32).map(notMeasured)),
  };
};

export const reshapeToday = (body: unknown, labelFor: LabelFor): BanneretFeedToday | undefined => {
  const source = fields(body);
  const generatedAt = text(source?.generatedAt, 64);
  if (generatedAt === undefined) return undefined;
  const needsYou = fields(source?.needsYou);
  return {
    generatedAt,
    needsYou: {
      ...block(needsYou, (item) => needsItem(item, labelFor)),
      nextCursor: text(needsYou?.nextCursor, 1024) ?? null,
    },
    shipped: block(source?.shipped, (value) => {
      const item = fields(value);
      const shippedTask = task(item?.task);
      const pr = shippedPr(item?.pr);
      const summary = text(item?.summary, 300);
      const mergedAt = text(item?.mergedAt, 64);
      const live = text(item?.live, 32);
      return shippedTask === undefined ||
        pr === undefined ||
        summary === undefined ||
        mergedAt === undefined ||
        live === undefined
        ? undefined
        : {
            task: shippedTask,
            pr,
            ...optional("ref", boardTaskRef(item?.ref)),
            summary,
            mergedAt,
            live,
          };
    }),
    working: block(source?.working, (value) => {
      const item = fields(value);
      const who = person(item?.person);
      if (who === undefined) return undefined;
      return {
        person: who,
        ...optional("task", task(item?.task)),
        ...optional("branch", text(item?.branch, 200)),
        ...optional(
          "sessions",
          typeof item?.sessions === "number" && Number.isFinite(item.sessions)
            ? item.sessions
            : undefined,
        ),
        ...optional("state", text(item?.state, 32)),
        ...optional("since", text(item?.since, 64)),
        ...optional("deepLink", deepLink(item?.deepLink, labelFor)),
      };
    }),
    stuck: {
      ...block(source?.stuck, (value) => {
        const item = fields(value);
        const rules = [
          ...new Set(
            list(item?.rules, 16).flatMap((rule) => {
              const name = text(rule, 64);
              return name === undefined ? [] : [name];
            }),
          ),
        ];
        const since = text(item?.since, 64);
        if (rules.length === 0 || since === undefined) return undefined;
        const stuckTask = task(item?.task);
        return {
          rules,
          since,
          ...optional("task", stuckTask),
          ...optional("subject", stuckTask === undefined ? stuckSubject(item?.subject) : undefined),
          ...optional("owner", person(item?.owner)),
          ...optional("deepLink", deepLink(item?.deepLink, labelFor)),
        };
      }),
      ...optional("foldAfterSeconds", positiveInt(fields(source?.stuck)?.foldAfterSeconds)),
    },
    ...optional(
      "health",
      !fields(source?.health)
        ? undefined
        : {
            alarms: defined(
              list(fields(source?.health)?.alarms, 100).map((value) => {
                const a = fields(value);
                const id = text(a?.id, 64),
                  sourceId = text(a?.sourceId, 64),
                  title = text(a?.title, 300),
                  firedAt = text(a?.firedAt, 64);
                const severity = a?.severity;
                if (
                  !id ||
                  !sourceId ||
                  !title ||
                  !firedAt ||
                  a?.resolvedAt !== undefined ||
                  (severity !== "warning" && severity !== "critical" && severity !== "info")
                )
                  return undefined;
                return {
                  id,
                  sourceId,
                  title,
                  firedAt,
                  severity,
                  ...optional("detail", text(a?.detail, 500)),
                  ...optional("url", text(a?.url, 2048)),
                  ...optional("sourceLabel", text(a?.sourceLabel, 80)),
                } as const;
              }),
            ),
            ...block(source?.health, (value) => {
              const item = fields(value);
              const id = text(item?.id, 64);
              const label = text(item?.label, 120);
              const state = text(item?.state, 32);
              const sourceId = text(item?.source, 64),
                kind = text(item?.kind, 32);
              if (
                !sourceId ||
                !kind ||
                id === undefined ||
                label === undefined ||
                state === undefined
              )
                return undefined;
              return {
                id,
                label,
                state,
                source: sourceId,
                kind,
                observedAt: text(item?.observedAt, 64) ?? null,
                ...optional("summary", text(item?.summary, 300)),
              };
            }),
          },
    ),
  };
};

const reshapeNeeds = (body: unknown, labelFor: LabelFor): BanneretFeedNeedsPage | undefined => {
  const source = fields(body);
  if (!Array.isArray(source?.items)) return undefined;
  return {
    items: defined(list(source.items, 100).map((item) => needsItem(item, labelFor))),
    nextCursor: text(source.nextCursor, 1024) ?? null,
  };
};

/** Environment ids named by deep links in a Today or Needs answer. */
const linkedEnvironments = (body: unknown): Set<string> => {
  const found = new Set<string>();
  const source = fields(body);
  const blocks = [source, fields(source?.needsYou), fields(source?.working), fields(source?.stuck)];
  for (const container of blocks) {
    for (const item of list(container?.items, 100)) {
      const environmentId = text(fields(fields(item)?.deepLink)?.environmentId, 128);
      if (environmentId !== undefined) found.add(environmentId);
    }
  }
  return found;
};

const sectionKinds = (body: unknown): ReadonlyArray<string> =>
  defined(
    list(fields(body)?.sections, 64).map((section) => {
      const row = fields(section);
      return row?.kind === "team" && row.version !== 2 ? undefined : text(row?.kind, 32);
    }),
  );

const mcpToolsOf = (body: unknown): ReadonlyArray<RelayMcpTool> =>
  defined(
    list(fields(body)?.mcpTools, 256).map((entry) => {
      const name = text(fields(entry)?.name, 64);
      const required = fields(entry)?.requires;
      const permission = text(required, 64);
      const capability = fields(entry)?.capability;
      // A field the Hub cannot read hides the tool rather than leaving it ungated.
      if (capability !== undefined && !isRelayCapability(capability)) return undefined;
      return name === undefined || (required !== undefined && !permission)
        ? undefined
        : { name, ...(permission && { requires: permission }), ...(capability && { capability }) };
    }),
  );

/** The sections that go when Banneret does not own what they show. */
const hiddenSections = (elsewhere: ElsewhereOwners | null): ReadonlySet<string> =>
  new Set([
    ...(elsewhere?.chat ? ["chat"] : []),
    // An external tracker's board is still the relay's view of it. Off means no board at all.
    ...(elsewhere?.tasks?.owner === "off" ? ["board", "task"] : []),
    ...(elsewhere?.health?.owner === "off" ? ["health"] : []),
  ]);

/** The flags of the first section of `kind`, or null when the relay does not advertise one. */
export const sectionFlags = (body: unknown, kind: string): ReadonlyArray<string> | null => {
  const section = list(fields(body)?.sections, 64)
    .map(fields)
    .find((candidate) => candidate?.kind === kind && (kind !== "team" || candidate.version === 2));
  return section === undefined
    ? null
    : defined(list(section.flags, 32).map((flag) => text(flag, 64)));
};

const problemMessage = (error: RelayCallError, relay: string): string => {
  if (error.code === "network") return `Cannot reach ${relay}.`;
  if (error.code === "timeout") return `${relay} did not reply in time.`;
  if (error.code === "invalid_capabilities") return `Could not verify ${relay}'s settings.`;
  if (error.code === "bad_response") return `${relay}'s answer did not match relay v1.`;
  if (error.code === "too_large_response") return `${relay}'s answer was too large.`;
  if (error.status === 401) return `${relay} refused this machine.`;
  if (error.status === 403)
    return error.relayExplained ? error.message : `${relay} does not allow this.`;
  if (error.status === 429) return `${relay} is limiting requests. Try again shortly.`;
  if (error.status === 0) return `Cannot read from ${relay}.`;
  if (error.retryable) return `${relay} is unavailable.`;
  return `${relay} answered ${error.status}.`;
};

const rateLimitDeadline = (error: RelayCallError, at: string) =>
  error.status !== 429
    ? undefined
    : DateTime.toEpochMillis(DateTime.makeUnsafe(at)) +
      Math.min(Math.max(3000, error.retryAfterMs ?? 0), 2_147_483_647);

const badResponse = (status: number) =>
  new RelayCallError({
    status,
    code: "bad_response",
    message: "The relay's answer did not match relay v1.",
    retryable: true,
  });

interface SseMessage {
  readonly id: string | undefined;
  readonly event: string;
  readonly data: string;
}

/** Turns text chunks into messages. */
const sseParser = () => {
  let id: string | undefined;
  let event = "";
  let data: Array<string> = [];
  let buffer = "";
  const line = (line: string): SseMessage | undefined => {
    if (line === "") {
      const message =
        data.length === 0 ? undefined : { id, event: event || "message", data: data.join("\n") };
      event = "";
      data = [];
      return message;
    }
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const name = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (name === "id" && !value.includes("\0")) id = value.slice(0, 128);
    else if (name === "event") event = value.slice(0, 64);
    else if (name === "data" && data.length < 64) data.push(value.slice(0, 64 * 1024));
    return undefined;
  };
  return (chunk: string): ReadonlyArray<SseMessage> => {
    buffer += chunk;
    const lines = buffer.split(/\r\n|\r|\n/);
    buffer = (lines.pop() ?? "").slice(0, 1024 * 1024);
    return defined(lines.map(line));
  };
};

const parseData = (data: string): Fields | undefined => {
  try {
    return fields(JSON.parse(data));
  } catch {
    return undefined;
  }
};

export const reconcileHandoffsWhileEnabled = (
  enabled: Effect.Effect<boolean>,
  changes: Stream.Stream<void>,
  reconcile: Effect.Effect<void>,
  interval: "5 seconds" | "10 seconds" = "5 seconds",
) =>
  changes.pipe(
    Stream.mapEffect(() => enabled),
    Stream.changes,
    Stream.switchMap((on) =>
      on
        ? Stream.fromEffect(
            Effect.sleep(interval).pipe(
              Effect.andThen(
                // Let an admitted reconciliation finish its relay writes before switching workers.
                Effect.flatMap(enabled, (stillOn) =>
                  stillOn ? Effect.uninterruptible(reconcile) : Effect.void,
                ),
              ),
              Effect.forever,
            ),
          )
        : Stream.empty,
    ),
    Stream.runDrain,
  );

type FilterLocalNeeds = (
  workspaceId: string,
  environmentId: string,
  items: ReadonlyArray<BanneretFeedNeedsItem>,
) => Effect.Effect<ReadonlyArray<BanneretFeedNeedsItem>>;

const makeRelayFeed = Effect.fn("BanneretRelayFeed.makeRelayFeed")(function* (
  enrolment: RelayEnrolment,
  environmentId: string,
  options: RelayFeedOptions,
  /** The layer's scope: a feed added while a request runs must outlive that request. */
  layerScope: Scope.Scope,
  agents?: Effect.Success<typeof makeDeliveries>,
  trackers?: FindTracker,
  handoffs?: Effect.Success<typeof makeHandoffs>,
  workflowDocuments: WorkflowDocumentsShape = NO_WORKFLOW_DOCUMENTS,
  filterLocalNeeds?: FilterLocalNeeds,
) {
  const files =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof writeSavedOwnership | typeof readSavedOwnership>>
    >();
  const features = yield* Features;
  const servedSkills = yield* ServedSkills;
  if (enrolment.installFeatureChoices) yield* enrolment.installFeatureChoices(features.enabled);
  const enabled = (feature: BanneretFeature) => features.enabled(feature, enrolment.origin);
  const changes = yield* PubSub.unbounded<BanneretFeedState>();
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  interface Joined {
    readonly memberId: string | undefined;
    readonly key: string;
    readonly displayName: string;
    readonly label: string | undefined;
  }

  // Everything below belongs to one joined key (relay origin and machine id); a new key starts empty.
  let joined: Joined | null = null;
  let lastEventId: string | undefined;
  let live = false;
  let since: string | null = null;
  let sections: ReadonlyArray<string> = [];
  let sectionsKnown = false;
  let dashboardSettings: Pick<
    BanneretFeedState,
    "dashboards" | "leaseClocks" | "leaseTakeover" | "feedbackUrl"
  > = {};
  let mcpTools: ReadonlyArray<RelayMcpTool> = [];
  // Capability owners: null until read, and for a relay without `owners`. A failed reread keeps the last.
  // They are saved with their sources (sources/ownership.ts), so a restart with the relay down keeps them.
  let elsewhere: ElsewhereOwners | null = null;
  let ownership: SavedOwnership | null = null;
  let pluginsStale = true;
  const savedLock = yield* Semaphore.make(1);
  const suspendPlugins = Effect.gen(function* () {
    pluginsStale = true;
    if (ownership?.workspacePlugins)
      yield* suspendWorkspacePlugins(enrolment.origin).pipe(
        Effect.provideContext(files),
        savedLock.withPermits(1),
      );
  });
  // Read with the capabilities and shared with the lease code; never saved, so until capabilities are
  // read again the shipped reasons apply and a release adds no pause label. The pool rule alone is
  // saved with the enrolment and shown from `savedPool` until then.
  let workflow: WorkflowDocument | null = null;
  let savedPool: WorkflowDocument["pool"];
  const setWorkflow = (next: WorkflowDocument | null) => {
    workflow = next;
    workflowDocuments.set(enrolment.origin, next);
  };
  yield* Scope.addFinalizer(layerScope, suspendPlugins);
  // Writes whatever is current when its turn comes, so two reads finishing out of order cannot leave
  // the older one on disk.
  const saveOwnership = savedLock
    .withPermits(1)(Effect.suspend(() => writeSavedOwnership(enrolment.origin, ownership)))
    .pipe(Effect.provideContext(files));
  // The `ETag` of the capabilities last read: a heartbeat whose `capabilitiesVersion` differs means
  // the document changed, even when the stream missed `capabilities.changed` or the read failed.
  let sectionsStamp: CapabilitiesStamp | undefined;
  // Never reset, so a client can tell any two states apart.
  let approvalRequestsOffered = false;
  const personaDesk = makePersonaDesk({
    saved: yield* savedDutyReports(enrolment.origin),
    dutyLoop: yield* dutyLoopEnabled,
    toolCalls: yield* savedToolCalls(enrolment.origin),
    get: (path) => enrolment.signedGet(path),
    post: (personaId, command) => enrolment.signedPersona(personaId, command),
    // Whether the usage ran out is always reported; the percentage only where usage is shared.
    usage: (model) =>
      Effect.zipWith(
        dutyUsage(model),
        enrolment.sharesUsage ?? Effect.succeed(false),
        (usage, shared) => (shared ? usage : { exhausted: usage.exhausted }),
      ),
  });
  let chatFlags: ReadonlyArray<string> = [];
  let chatSeq = 0;
  let boardChannels: Record<string, string | null> = {};
  /** The channels the relay says to suggest pinning; undefined leaves the client's default. */
  let chatPinSuggestions: ReadonlyArray<string> | undefined;
  let chatRevision = 0;
  let revision = 0;
  let needsCount: number | null = null;
  let today: {
    readonly since: string | undefined;
    readonly value: BanneretFeedToday;
    readonly fetchedAt: string;
  } | null = null;
  let needsFirst: { readonly value: BanneretFeedNeedsPage; readonly fetchedAt: string } | null =
    null;
  let problem: BanneretFeedProblem | null = null;
  // The board: its section's flags (null when not advertised), whether capabilities carry the
  // snapshot, the last read and what it was built from, and the hint last seen in a heartbeat.
  let boardSectionFlags: ReadonlyArray<string> | null = null;
  let snapshotOffered = false;
  let board: BanneretFeedBoardRead | null = null;
  let boardSignature = "";
  // The map: its section's flags (null when not advertised), the last read and what it was built from.
  let mapSectionFlags: ReadonlyArray<string> | null = null;
  let mapRead: BanneretFeedMapRead | null = null;
  let mapSignature = "";
  let usingMultiMap = false;
  // The feed and graveyard: the feed section's flags (null when not advertised), each last read and
  // the file hash it was built from.
  let feedSectionFlags: ReadonlyArray<string> | null = null;
  let feedRead: BanneretFeedEntriesRead | null = null;
  let feedSignature = "";
  let graveyardRead: BanneretGraveyardRead | null = null;
  let graveyardSignature = "";
  // The team: its section's flags (null when not advertised), the last read and the view it was built
  // from. The machines file changes on every heartbeat, so the view itself is the signature.
  let teamPreset: "company" | "community" = "community";
  let teamFlags: ReadonlyArray<string> | null = null;
  let teamRead: BanneretTeamRead | null = null;
  let teamSignature = "";
  let lastHint: string | undefined;
  let snapshotWake: Queue.Queue<void> | undefined;
  let snapshotRetry: Deferred.Deferred<boolean> | undefined;
  let snapshotRetryAt: number | undefined;
  let snapshotReader: ReturnType<typeof makeSnapshotReader> | undefined;
  let labels = new Map<string, string>();
  let labelsReadAt = Number.NEGATIVE_INFINITY;

  const joinedOf = (view: BanneretEnrolmentView): Joined | null =>
    view.state === "configured" && view.relayOrigin !== undefined && view.machineId !== undefined
      ? {
          key: `${view.relayOrigin} ${view.machineId}`,
          memberId: view.me?.id,
          displayName: view.displayName ?? view.relayOrigin,
          label: view.label,
        }
      : null;

  const snapshot = (): BanneretFeedState => ({
    joined: joined !== null,
    live,
    since,
    ...dashboardSettings,
    sectionsKnown,
    sections,
    ...(elsewhere && { elsewhere }),
    ...(workflow?.releaseReasons && { releaseReasons: workflow.releaseReasons }),
    ...optional("pool", workflow === null ? savedPool : workflow.pool),
    ...optional("personas", personaDesk.feature() ?? undefined),
    needsCount,
    ...(sections.includes("chat")
      ? {
          chatRevision,
          chatFlags,
          boardChannels,
          ...optional("chatPinSuggestions", chatPinSuggestions),
        }
      : {}),
    revision,
    ...optional("snapshotRetryAt", snapshotRetryAt),
    board,
    map: mapRead,
    feed: feedRead,
    graveyard: graveyardRead,
    team: teamRead,
  });
  const needSources = Effect.forEach(banneretNeedSourceFeatures, (key) =>
    Effect.map(enabled(key), (on) => [key, on] as const),
  ).pipe(Effect.map((choices) => new Map<BanneretFeature, boolean>(choices)));
  const approvalRequestsEnabled = Effect.gen(function* () {
    return (
      joined !== null &&
      approvalRequestsOffered &&
      (yield* Effect.forEach(approvalRequestFeatures, enabled)).every(Boolean)
    );
  });
  const visibleNeeds = Effect.fn("BanneretRelayFeed.visibleNeeds")(function* (
    value: BanneretFeedNeedsPage,
    firstPage: boolean,
  ) {
    const sources = yield* needSources;
    const approvals = yield* approvalRequestsEnabled;
    // The Hub's own hand-off items pass the same switches as the relay's.
    const all =
      handoffs && (yield* enabled("orchestrators"))
        ? handoffs.explainNeeds(enrolment.origin, value.items, firstPage)
        : value.items;
    const items = all.filter((item) =>
      item.kind === APPROVAL_REQUEST_NEEDS_KIND
        ? approvals
        : banneretNeedVisible(item, (key) => sources.get(key) === true),
    );
    if (!filterLocalNeeds) return { ...value, items };
    const workspaceId = (yield* enrolment.status).workspaceId;
    return {
      ...value,
      items:
        workspaceId === undefined ? [] : yield* filterLocalNeeds(workspaceId, environmentId, items),
    };
  });
  const visibleSnapshot = Effect.gen(function* () {
    const current = snapshot();
    const plugins = ownership?.workspacePlugins;
    if (plugins && (yield* enabled("plugins"))) {
      const integrations = yield* enabled("providerIntegrations");
      const health = yield* enabled("health");
      const chat = yield* enabled("teamChat");
      const chatOwner = elsewhere?.chat;
      const workspacePlugins = plugins.flatMap(({ id, title, mcp, background, view }) => {
        if (!chat && mcp && chatOwner?.owner === "external" && chatOwner.source === mcp.sourceId)
          return [];
        const parts = {
          ...(integrations && mcp && { mcp }),
          ...(health && background && { background }),
          ...(view && { view }),
        };
        return Object.keys(parts).length ? [{ id, title, ...parts }] : [];
      });
      Object.assign(current, { workspacePlugins, pluginsStale });
    }
    const approvals = yield* approvalRequestsEnabled;
    const trackerActions =
      (yield* enabled("reviewRequests")) && (yield* enabled("providerIntegrations"));
    return {
      ...current,
      ...(approvals && { approvalRequests: true }),
      ...(current.chatFlags &&
        !trackerActions && {
          chatFlags: current.chatFlags.filter((flag) => flag !== "promote"),
        }),
      board: (yield* enabled("boards")) ? current.board : null,
      map: (yield* enabled("maps")) ? current.map : null,
      feed: (yield* enabled("feed")) ? current.feed : null,
      graveyard: (yield* enabled("feed")) ? current.graveyard : null,
      needsCount:
        !filterLocalNeeds &&
        (yield* enabled("needsYou")) &&
        (!approvalRequestsOffered || approvals) &&
        [...(yield* needSources).values()].every(Boolean)
          ? current.needsCount
          : null,
    };
  });
  const publishSnapshot = Effect.flatMap(visibleSnapshot, (state) =>
    PubSub.publish(changes, state),
  );
  /** Today or Needs you may have changed: clients refetch. */
  const bump = Effect.suspend(() => {
    revision += 1;
    return publishSnapshot;
  });

  const stillJoined = (key: string) => joined?.key === key;

  /** Rereads machine labels when a deep link names a machine this server has no label for. */
  const ensureLabels = Effect.fn("BanneretRelayFeed.ensureLabels")(function* (
    key: string,
    environmentIds: ReadonlySet<string>,
  ) {
    const missing = [...environmentIds].some((id) => !labels.has(id));
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (!missing || nowMs - labelsReadAt < options.machinesRefreshMs) return;
    labelsReadAt = nowMs;
    const next = new Map<string, string>();
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const query: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const outcome: Result.Result<RelayReply, RelayCallError> = yield* enrolment
        .signedGet(`/relay/v1/machines?limit=100${query}`)
        .pipe(Effect.result);
      if (Result.isFailure(outcome)) return;
      const body = fields(outcome.success.body);
      for (const machine of list(body?.items, 100)) {
        const source = fields(machine);
        const environmentId = text(source?.environmentId, 128);
        const label = text(source?.label, 64);
        if (environmentId !== undefined && label !== undefined && !next.has(environmentId)) {
          next.set(environmentId, label);
        }
      }
      cursor = text(body?.nextCursor, 1024) ?? null;
      if (cursor === null) break;
    }
    if (!stillJoined(key)) return;
    if (joined?.label !== undefined) next.set(environmentId, joined.label);
    labels = next;
  });

  const read = Effect.fn("BanneretRelayFeed.read")(function* <T>(
    target: string,
    reshape: (body: unknown, labelFor: LabelFor) => T | undefined,
  ) {
    // A read can come before the supervisor has seen the latest enrolment change.
    yield* adopt(joinedOf(yield* enrolment.status));
    const current = joined;
    if (current === null) return { ok: false as const, joined: false as const };
    const outcome = yield* enrolment.signedGet(target).pipe(
      Effect.flatMap((reply) =>
        Effect.gen(function* () {
          yield* ensureLabels(current.key, linkedEnvironments(reply.body));
          const labelFor: LabelFor = (environmentId) => labels.get(environmentId);
          const value = reshape(reply.body, labelFor);
          return value === undefined ? yield* badResponse(reply.status) : value;
        }),
      ),
      Effect.result,
    );
    if (Result.isFailure(outcome)) {
      const at = yield* nowIso;
      if (outcome.failure.code === "not_configured" || !stillJoined(current.key))
        return { ok: false as const, joined: false as const };
      problem = {
        message: problemMessage(outcome.failure, current.displayName),
        since: problem?.since ?? at,
        ...optional("retryAt", rateLimitDeadline(outcome.failure, at)),
      };
      return { ok: false as const, joined: true as const, problem };
    }
    if (stillJoined(current.key)) problem = null;
    return {
      ok: true as const,
      key: current.key,
      value: outcome.success,
      fetchedAt: yield* nowIso,
    };
  });

  const visibleToday = Effect.fn("BanneretRelayFeed.visibleToday")(function* (
    value: BanneretFeedToday,
  ) {
    const { health, ...summary } = value;
    const needsEnabled = yield* enabled("needsYou");
    const healthEnabled = yield* enabled("health");
    return {
      ...summary,
      needsYou: needsEnabled
        ? { ...value.needsYou, ...(yield* visibleNeeds(value.needsYou, true)) }
        : { state: "off", items: [], nextCursor: null, notMeasured: [] },
      ...(healthEnabled && health !== undefined && { health }),
    };
  });

  const readToday = Effect.fn("BanneretRelayFeed.today")(function* (since?: string) {
    if (!(yield* enabled("today")))
      return {
        ...NOT_JOINED,
        code: "feature_unavailable" as const,
      };
    yield* adopt(joinedOf(yield* enrolment.status));
    const outcome = yield* read(
      since === undefined
        ? "/relay/v1/today"
        : `/relay/v1/today?since=${encodeURIComponent(since)}`,
      reshapeToday,
    );
    if (outcome.ok) {
      if (stillJoined(outcome.key))
        today = { since, value: outcome.value, fetchedAt: outcome.fetchedAt };
      return {
        joined: true,
        value: yield* visibleToday(outcome.value),
        fetchedAt: outcome.fetchedAt,
      };
    }
    if (!outcome.joined) return NOT_JOINED;
    return {
      joined: true,
      value: today && today.since === since ? yield* visibleToday(today.value) : null,
      fetchedAt: today?.since === since ? (today?.fetchedAt ?? null) : null,
      problem: outcome.problem,
    };
  });

  const readNeeds = Effect.fn("BanneretRelayFeed.needs")(function* (cursor: string | undefined) {
    if (!(yield* enabled("needsYou"))) return FEATURE_UNAVAILABLE;
    const query = cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const outcome = yield* read(`/relay/v1/needs?limit=50${query}`, reshapeNeeds);
    if (!(yield* enabled("needsYou"))) return FEATURE_UNAVAILABLE;
    if (outcome.ok) {
      if (cursor === undefined && stillJoined(outcome.key)) {
        needsFirst = { value: outcome.value, fetchedAt: outcome.fetchedAt };
      }
      return {
        joined: true,
        value: yield* visibleNeeds(outcome.value, cursor === undefined),
        fetchedAt: outcome.fetchedAt,
      };
    }
    if (!outcome.joined) return NOT_JOINED;
    const cached = cursor === undefined ? needsFirst : null;
    return {
      joined: true,
      value: cached ? yield* visibleNeeds(cached.value, true) : null,
      fetchedAt: cached?.fetchedAt ?? null,
      problem: outcome.problem,
    };
  });

  let workflowRead = 0;
  const invalidateSandboxPolicy = () => {
    workflowRead++;
    // An empty ETag makes the next notice read again; the revision floor stays.
    if (sectionsStamp) sectionsStamp = { ...sectionsStamp, etag: "" };
    if (workflow?.pool) {
      const { pool: _pool, ...otherRules } = workflow;
      setWorkflow(otherRules);
    }
  };

  const refreshSections = Effect.fn("RelayFeed.refreshSections")(function* (key: string) {
    if (!stillJoined(key)) return;
    invalidateSandboxPolicy();
    const read = workflowRead;
    yield* publishSnapshot;
    yield* enrolment.signedGet("/relay/v1/capabilities").pipe(
      Effect.flatMap((reply) =>
        Effect.gen(function* () {
          const latest = yield* enrolment.capabilitiesVersion;
          // A reply without a stamp comes only from an unpinned enrolment (HTTPS alone).
          const stamp = reply.capabilitiesStamp;
          if (
            !stillJoined(key) ||
            read !== workflowRead ||
            (latest !== undefined && reply.etag !== `"${latest}"`) ||
            (stamp && stamp.revision < (sectionsStamp?.revision ?? 0))
          )
            return;
          const next = ownershipSnapshot(reply.body, key, ownership, joined?.memberId);
          if (next === undefined) {
            yield* suspendPlugins;
            yield* publishSnapshot;
            return;
          }
          ownership = next;
          pluginsStale = false;
          elsewhere = next?.owners ?? null;
          const workflow = readWorkflow(reply.body);
          setWorkflow(workflow);
          const hidden = hiddenSections(elsewhere);
          const body = fields(reply.body);
          const advertised = {
            ...body,
            sections: list(body?.sections, 64).filter(
              (section) => !hidden.has(String(fields(section)?.kind)),
            ),
          };
          sections = sectionKinds(advertised);
          const offersApprovals =
            sectionFlags(advertised, "needs")?.includes(APPROVAL_REQUESTS_FLAG) === true;
          if (approvalRequestsOffered !== offersApprovals) {
            needsCount = null;
            revision += 1;
          }
          approvalRequestsOffered = offersApprovals;
          personaDesk.capabilities(reply.body);
          // A hand-off moves a Banneret lease, so there is none when Banneret does not own tasks.
          chatFlags = (sectionFlags(advertised, "chat") ?? []).filter(
            (flag) => !(flag === "handoffs" && elsewhere?.tasks),
          );
          // The relay's inbox flag also advertises handles and queued deliveries.
          if (chatFlags.includes("agent_inbox") && !chatFlags.includes("agents"))
            chatFlags = [...chatFlags, "agents"];
          boardChannels = Object.fromEntries(
            list(hidden.has("chat") ? [] : fields(fields(reply.body)?.chat)?.boards, 50).flatMap(
              (entry): Array<[string, string | null]> => {
                const row = fields(entry);
                const board = text(row?.board, 128);
                if (!board) return [];
                // Null: the board posts to a channel this person cannot find.
                if (row?.private === true) return [[board, null]];
                const channel = text(row?.channel, 128);
                return channel ? [[board, channel]] : [];
              },
            ),
          );
          const suggestions = fields(body?.chat)?.pinSuggestions;
          chatPinSuggestions = Array.isArray(suggestions)
            ? list(suggestions, 20).flatMap((name) => text(name, 40) ?? [])
            : undefined;
          sectionsKnown = true;
          const dashboards = defined(
            list(fields(reply.body)?.dashboards, 32).map((value) => {
              const d = fields(value);
              const id = text(d?.id, 64),
                title = text(d?.title, 120),
                url = text(d?.url, 2048);
              if (!id || !title || !url || !URL.canParse(url) || new URL(url).protocol !== "https:")
                return undefined;
              return { id, title, url, ...optional("group", text(d?.group, 80)) };
            }),
          );
          const boardSection = list(fields(reply.body)?.sections, 64)
            .map(fields)
            .find((s) => s?.kind === "board");
          const params = fields(boardSection?.params);
          const staleSeconds = params?.staleSeconds,
            expirySeconds = params?.expirySeconds;
          const clocks =
            typeof staleSeconds === "number" &&
            Number.isSafeInteger(staleSeconds) &&
            staleSeconds > 0 &&
            typeof expirySeconds === "number" &&
            Number.isSafeInteger(expirySeconds) &&
            expirySeconds > staleSeconds
              ? { staleSeconds, expirySeconds }
              : undefined;
          const feedback = fields(body?.feedback);
          dashboardSettings = {
            dashboards,
            ...optional("feedbackUrl", feedback && httpsOrEmpty(feedback.url)),
            ...optional("leaseClocks", clocks),
            ...(workflow.leaseTakeover && { leaseTakeover: true }),
          };
          // Unpinned replies carry no revision; 0 never outranks a verified one.
          sectionsStamp =
            stamp ?? (reply.etag === undefined ? undefined : { revision: 0, etag: reply.etag });
          mcpTools = mcpToolsOf(reply.body);
          // A tracker Banneret does not own keeps its own claims, so Banneret's leases are off. With a
          // company source, Take and Release call its claim tools (sources/providerLeases.ts).
          boardSectionFlags =
            sectionFlags(advertised, "board")?.filter(
              (flag) => !(flag === "leases" && elsewhere?.tasks),
            ) ?? null;
          mapSectionFlags = sectionFlags(advertised, "map");
          feedSectionFlags = sectionFlags(advertised, "feed");
          teamFlags = sectionFlags(advertised, "team");
          teamPreset =
            fields(fields(reply.body)?.team)?.preset === "company" ? "company" : "community";
          snapshotOffered = fields(reply.body)?.snapshot !== undefined;
          wakeSnapshot();
          yield* saveOwnership.pipe(Effect.andThen(publishSnapshot));
        }),
      ),
      Effect.catch(() =>
        Effect.gen(function* () {
          if (stillJoined(key) && read === workflowRead) {
            yield* suspendPlugins;
            yield* publishSnapshot;
          }
        }),
      ),
    );
  });

  const setLive = Effect.fn("BanneretRelayFeed.setLive")(function* (key: string, next: boolean) {
    if (!stillJoined(key) || live === next) return;
    live = next;
    since = yield* nowIso;
    yield* publishSnapshot;
  });

  const syncChat = Effect.fn("RelayFeed.syncChat")(function* (key: string, inline?: number) {
    if (!sections.includes("chat") || !stillJoined(key) || !(yield* enabled("teamChat"))) return;
    const next = inline === chatSeq + 1 ? inline : yield* catchUpChat(enrolment, chatSeq);
    if (!stillJoined(key)) return;
    chatSeq = next;
    chatRevision++;
    yield* publishSnapshot;
  });

  /** The board lookup the owner's Hub routes asks with: only on a relay that takes asks to a person. */
  const taskKey = (taskId: string) =>
    Effect.map(readTask(taskId), (read) =>
      read.value?.task.ref
        ? {
            host: read.value.task.ref.host,
            scope: read.value.task.ref.scope,
            key: read.value.task.ref.key,
          }
        : undefined,
    );
  const routingKey = () => (chatFlags.includes(AGENT_ASK_ROUTING_FLAG) ? taskKey : undefined);
  const syncAgents = Effect.gen(function* () {
    if (!agents || !joined || !(yield* enabled("teamChat"))) return;
    yield* chatFlags.includes("agents")
      ? agents.reconcile(enrolment, routingKey())
      : agents.drainHeld;
  });
  const handleMessage = Effect.fn("BanneretRelayFeed.handleMessage")(function* (
    key: string,
    message: SseMessage,
  ) {
    if (!stillJoined(key)) return;
    if (message.id !== undefined && message.id !== "") lastEventId = message.id;
    const data = parseData(message.data);
    switch (message.event) {
      // Live eligible create -> one transient notice; subscribe, reconnect, restart -> snapshot without notices.
      case CHAT_PAUSE_CHANGED_EVENT:
        yield* syncAgents;
        chatRevision++;
        yield* publishSnapshot;
        return;
      case "chat.delivery":
        yield* syncAgents;
        return;
      case "chat.changed":
        if (!(yield* enabled("teamChat"))) return;
        if (agents && chatFlags.includes("agent_asks") && (yield* enabled("asks")))
          yield* agents.changed(enrolment, routingKey());
        if (
          sections.includes("chat") &&
          typeof data?.seq === "number" &&
          isChatNotice(data.notice)
        ) {
          const message = fields(fields(data.change)?.message);
          const ask = fields(message?.ask);
          const sources = yield* needSources;
          const allowed = banneretNeedVisible(
            {
              kind: message?.kind === "ask" ? "chat_ask" : "mention",
              handoffId: text(fields(message?.detail)?.handoffId, 128),
              ask: typeof ask?.kind === "string" ? { kind: ask.kind } : undefined,
            },
            (feature) => sources.get(feature) === true,
          );
          if (allowed)
            yield* PubSub.publish(changes, {
              ...(yield* visibleSnapshot),
              chatNotice: data.notice,
            });
        }
        yield* syncChat(key, typeof data?.seq === "number" && data.change ? data.seq : undefined);
        return;
      case "needs.changed": {
        if (!approvalRequestsOffered && !(yield* enabled("needsYou"))) return;
        const count = data?.count;
        if (typeof count === "number" && Number.isInteger(count) && count >= 0) needsCount = count;
        wakeSnapshot();
        yield* bump;
        return;
      }
      case "team.changed":
      case "team.rooms_changed":
        if (
          (yield* enabled("teamOffice")) ||
          (message.event === "team.changed" &&
            (sections.includes("chat") || sections.includes("roles")))
        )
          wakeSnapshot();
        return;
      case "mention":
        yield* bump;
        return;
      case "roles.changed":
      case "capabilities.changed":
      case "staff.removed":
        if (message.event === "roles.changed") chatRevision++;
        if (approvalRequestsOffered) yield* bump;
        if (message.event !== "staff.removed") yield* refreshSections(key);
        return;
      case "reset":
        // The relay cannot replay what this server missed: refetch everything.
        needsCount = null;
        yield* refreshSections(key);
        yield* syncAgents;
        yield* syncChat(key);
        yield* servedSkills.notice(enrolment.origin);
        wakeSnapshot();
        yield* bump;
        return;
      case "bundle.changed":
        yield* servedSkills.notice(enrolment.origin);
        return;
      default:
        // Unknown events are ignored.
        return;
    }
  });

  /** One connection: open, read until it ends or goes quiet. Fails with the reason it stopped. */
  const connectOnce = Effect.fn("BanneretRelayFeed.connectOnce")(function* (
    key: string,
    opened: Effect.Effect<void, RelayCallError>,
  ) {
    const target = "/relay/v1/events";
    const signed = yield* enrolment.signStream(target);
    const headers = { ...signed.headers };
    if (lastEventId !== undefined) headers["Last-Event-ID"] = lastEventId;
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(`${signed.origin}${target}`, { method: "GET", headers, redirect: "manual", signal }),
      catch: () =>
        new RelayCallError({
          status: 0,
          code: "network",
          message: "The relay could not be reached.",
          retryable: true,
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(options.connectMs),
        orElse: () =>
          Effect.fail(
            new RelayCallError({
              status: 0,
              code: "network",
              message: "The relay did not answer in time.",
              retryable: true,
            }),
          ),
      }),
    );
    const body = response.body;
    if (response.status !== 200 || body === null) {
      yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve()).pipe(Effect.ignore);
      const retryAfter = Number(response.headers.get("retry-after"));
      return yield* new RelayCallError({
        status: response.status,
        code:
          response.status >= 300 && response.status < 400 ? "redirect" : `http_${response.status}`,
        message: `The relay answered ${response.status}.`,
        retryable: response.status === 429 || response.status >= 500,
        ...(Number.isFinite(retryAfter) && retryAfter >= 0
          ? { retryAfterMs: retryAfter * 1000 }
          : {}),
      });
    }
    yield* opened;
    const parse = sseParser();
    yield* Stream.fromReadableStream({
      evaluate: () => body,
      onError: () =>
        new RelayCallError({
          status: 0,
          code: "network",
          message: "The relay's event stream broke.",
          retryable: true,
        }),
    }).pipe(
      Stream.decodeText(),
      // Comment lines (every 25 s) are chunks too, so a healthy stream never times out.
      Stream.timeoutOrElse({
        duration: Duration.millis(options.idleMs),
        orElse: () =>
          Stream.fail(
            new RelayCallError({
              status: 0,
              code: "network",
              message: "The relay's event stream went quiet.",
              retryable: true,
            }),
          ),
      }),
      Stream.runForEach((chunk) =>
        Effect.forEach(parse(chunk), (message) => handleMessage(key, message), {
          discard: true,
        }),
      ),
    );
  });

  const wakeSnapshot = () => {
    if (snapshotWake !== undefined) Queue.offerUnsafe(snapshotWake, undefined);
  };

  /**
   * Rereads the snapshot head (and any changed file) for each surface whose section the relay
   * advertises: the board and the map (each with the work file for the ring), the feed and the
   * graveyard. A surface
   * whose section went away is dropped. Publishes once, and only when a surface or a problem changed.
   */
  const refreshSnapshot = Effect.fn("BanneretRelayFeed.refreshSnapshot")(function* (
    key: string,
    reader: ReturnType<typeof makeSnapshotReader>,
    retry: boolean,
  ) {
    const current = joined;
    if (!stillJoined(key) || current === null || (!sectionsKnown && !retry)) return false;
    const officeFlags = (yield* enabled("teamOffice")) ? teamFlags : null;
    const tasksEnabled = yield* enabled("tasksAndLeases");
    const boardFlags = (yield* enabled("boards")) ? boardSectionFlags : null;
    const mapFlags = (yield* enabled("maps")) ? mapSectionFlags : null;
    const feedFlags = (yield* enabled("feed")) ? feedSectionFlags : null;
    const wantsDirectory =
      teamFlags !== null &&
      (officeFlags !== null ||
        sections.includes("roles") ||
        (sections.includes("chat") && (yield* enabled("teamChat"))));
    const graveyardOffered = feedFlags?.includes("graveyard") === true;
    const leases = tasksEnabled && boardFlags?.includes("leases") === true;
    const checked = boardFlags?.includes("checked") === true;
    const multiMap = mapFlags?.includes(BANNERET_MULTI_MAP_FLAG) === true;
    const restsOn = multiMap || mapFlags?.includes("rests_on") === true;
    // The sign-off rule is flagged on the board section; a relay may flag the map too.
    const mapChecked = checked || mapFlags?.includes("checked") === true;
    let changed = false;
    let boardChanged = false;
    let refreshed = false;
    if (boardFlags === null) {
      boardSignature = "";
      if (board !== null) {
        board = null;
        changed = boardChanged = true;
      }
    }
    if (mapFlags === null || usingMultiMap !== multiMap) {
      usingMultiMap = multiMap;
      mapSignature = "";
      if (mapRead !== null) {
        mapRead = null;
        changed = true;
      }
    }
    if (feedFlags === null) {
      feedSignature = "";
      if (feedRead !== null) {
        feedRead = null;
        changed = true;
      }
    }
    if (!graveyardOffered) {
      graveyardSignature = "";
      if (graveyardRead !== null) {
        graveyardRead = null;
        changed = true;
      }
    }
    if (!wantsDirectory) {
      teamSignature = "";
      if (teamRead !== null) {
        teamRead = null;
        changed = true;
      }
    }
    const fixed = [
      ...(mapFlags === null ? [] : [multiMap ? "maps" : "map"]),
      ...(!tasksEnabled || (boardFlags === null && mapFlags === null) ? [] : ["work"]),
      ...(feedFlags === null ? [] : ["feed"]),
      ...(graveyardOffered ? ["graveyard"] : []),
      ...(wantsDirectory ? ["team.people"] : []),
      ...(officeFlags === null ? [] : ["team", "machines"]),
    ];
    const wantsAny = boardFlags !== null || fixed.length > 0;
    // The boards index and every `board.<id>` the head names; chosen per head read.
    const wanted = (keys: ReadonlyArray<string>) => [
      ...(boardFlags === null ? [] : boardHeadKeys(keys)),
      ...(multiMap ? mapPlanHeadKeys(keys) : []),
      ...fixed,
    ];
    const at = yield* nowIso;
    const notPublished = (what: string) =>
      `${current.displayName} does not publish its ${what} yet.`;
    const unreadable = problemMessage(badResponse(200), current.displayName);
    const problemOn = <R extends { readonly problem?: BanneretFeedProblem | undefined }>(
      read: R,
      message: string,
    ): R => ({ ...read, problem: { message, since: read.problem?.since ?? at } });
    const boardProblem = (message: string) => {
      if (
        boardFlags === null ||
        (board?.problem?.message === message &&
          board.leases === leases &&
          board.checked === checked)
      ) {
        return;
      }
      const base: BanneretFeedBoardRead = {
        ...(board ?? { value: null, fetchedAt: null, atWork: [] }),
        leases,
        checked,
      };
      // Project access can change independently of repository and relay access.
      // Keep those titles and cards only while this machine can read its scoped head.
      board = problemOn(
        {
          ...base,
          value: base.value && {
            boards: base.value.boards.filter((entry) => entry.source.kind !== "project"),
          },
        },
        message,
      );
      boardChanged = true;
      changed = true;
    };
    const mapProblem = (message: string) => {
      if (
        mapFlags === null ||
        (mapRead?.problem?.message === message &&
          mapRead.restsOn === restsOn &&
          mapRead.checked === mapChecked)
      ) {
        return;
      }
      const base: BanneretFeedMapRead = {
        ...(mapRead ?? { value: null, fetchedAt: null, atWork: [] }),
        restsOn,
        checked: mapChecked,
      };
      mapRead = problemOn(base, message);
      changed = true;
    };
    const feedProblem = (message: string) => {
      if (feedFlags === null || feedRead?.problem?.message === message) return;
      feedRead = problemOn(feedRead ?? { value: null, fetchedAt: null }, message);
      changed = true;
    };
    const graveyardProblem = (message: string) => {
      if (!graveyardOffered || graveyardRead?.problem?.message === message) return;
      graveyardRead = problemOn(graveyardRead ?? { value: null, fetchedAt: null }, message);
      changed = true;
    };
    const teamProblem = (message: string) => {
      if (!wantsDirectory || teamRead?.problem?.message === message) return;
      teamRead = problemOn(teamRead ?? { value: null, fetchedAt: null }, message);
      changed = true;
    };

    if (wantsAny && !snapshotOffered && !retry) {
      boardProblem(notPublished("board"));
      mapProblem(notPublished("build map"));
      feedProblem(notPublished("feed"));
      graveyardProblem(notPublished("graveyard"));
      teamProblem(notPublished("team"));
    } else if (wantsAny || retry) {
      const outcome = yield* reader.read(wanted, true, retry).pipe(Effect.result);
      const answeredAt = yield* nowIso;
      if (!stillJoined(key)) return false;
      const failures = Result.isFailure(outcome)
        ? [outcome.failure]
        : outcome.success.errors.values();
      let retryAt: number | undefined;
      for (const error of failures) {
        const deadline = rateLimitDeadline(error, answeredAt);
        if (deadline !== undefined) retryAt = Math.max(retryAt ?? 0, deadline);
      }
      if (retryAt !== undefined && retryAt > (snapshotRetryAt ?? 0)) {
        snapshotRetryAt = retryAt;
        changed = true;
      }
      if (Result.isFailure(outcome)) {
        if (outcome.failure.code === "not_configured") return false;
        const message = problemMessage(outcome.failure, current.displayName);
        boardProblem(message);
        mapProblem(message);
        feedProblem(message);
        graveyardProblem(message);
        teamProblem(message);
      } else {
        refreshed = true;
        const { refs, files, errors } = outcome.success;
        const taskActivity = liveTaskActivity(files.work);
        const fileProblem = (...keys: ReadonlyArray<string>) => {
          for (const key of keys) {
            const error = errors.get(key);
            if (error) return problemMessage(error, current.displayName);
          }
          return undefined;
        };
        if (boardFlags !== null) {
          const statusColumns = boardFlags.includes(BANNERET_STATUS_COLUMNS_FLAG);
          const value =
            refs.boards === undefined
              ? undefined
              : reshapeBoards(files.boards, files, statusColumns);
          const failed = fileProblem(...boardHeadKeys(Object.keys(refs)));
          if (failed !== undefined) boardProblem(failed);
          else if (refs.boards === undefined) boardProblem(notPublished("boards"));
          else if (value === undefined) boardProblem(unreadable);
          else {
            const atWork = taskActivity;
            // Every board file's hash: a change on one board republishes, an unchanged read does not.
            const boardRefs = boardHeadKeys(Object.keys(refs))
              .map((key) => `${key}=${refs[key]}`)
              .toSorted()
              .join(",");
            // The work file changes on every heartbeat; only the ring it yields counts.
            const signature = `${boardRefs} ${encodeActivitySignature(atWork)} ${leases} ${checked} ${statusColumns}`;
            if (signature === boardSignature && board !== null && board.problem === undefined) {
              // Unchanged: keep the newer age for the next publish without sending it again.
              board = { ...board, fetchedAt: at };
            } else {
              boardSignature = signature;
              board = { value, fetchedAt: at, atWork, leases, checked };
              changed = boardChanged = true;
            }
          }
        }
        if (mapFlags !== null) {
          const indexKey = multiMap ? "maps" : "map";
          const maps = multiMap ? reshapeMaps(files.maps, files) : undefined;
          const value = multiMap ? null : (reshapeMap(files.map) ?? null);
          const failed = fileProblem(indexKey);
          if (failed !== undefined) mapProblem(failed);
          else if (refs[indexKey] === undefined) mapProblem(notPublished("build map"));
          else if (maps === undefined && value === null) mapProblem(unreadable);
          else {
            const items = maps?.flatMap((entry) => entry.map?.items ?? []) ?? value?.items ?? [];
            const tasks = new Set(defined(items.map((item) => item.task?.id)));
            const atWork = taskActivity.filter(({ taskId }) => tasks.has(taskId));
            const mapRefs = maps
              ?.map(({ id, map }) => `${id}=${refs[`map.${id}`] ?? ""}:${map !== null}`)
              .join(",");
            const signature = `${refs[indexKey]} ${mapRefs ?? ""} ${encodeActivitySignature(atWork)} ${restsOn} ${mapChecked}`;
            if (signature === mapSignature && mapRead !== null && mapRead.problem === undefined) {
              mapRead = { ...mapRead, fetchedAt: at };
            } else {
              mapSignature = signature;
              mapRead = {
                value,
                ...optional("maps", maps),
                fetchedAt: at,
                atWork,
                restsOn,
                checked: mapChecked,
              };
              changed = true;
            }
          }
        }
        if (feedFlags !== null) {
          const value = refs.feed === undefined ? undefined : reshapeFeedPage(files.feed);
          const failed = fileProblem("feed");
          if (failed !== undefined) feedProblem(failed);
          else if (refs.feed === undefined) feedProblem(notPublished("feed"));
          else if (value === undefined) feedProblem(unreadable);
          else if (refs.feed === feedSignature && feedRead?.problem === undefined && feedRead) {
            feedRead = { ...feedRead, fetchedAt: at };
          } else {
            feedSignature = refs.feed;
            feedRead = { value, fetchedAt: at };
            changed = true;
          }
        }
        if (graveyardOffered) {
          const value =
            refs.graveyard === undefined ? undefined : reshapeGraveyardPage(files.graveyard);
          const failed = fileProblem("graveyard");
          if (failed !== undefined) graveyardProblem(failed);
          else if (refs.graveyard === undefined) graveyardProblem(notPublished("graveyard"));
          else if (value === undefined) graveyardProblem(unreadable);
          else if (
            refs.graveyard === graveyardSignature &&
            graveyardRead?.problem === undefined &&
            graveyardRead
          ) {
            graveyardRead = { ...graveyardRead, fetchedAt: at };
          } else {
            graveyardSignature = refs.graveyard;
            graveyardRead = { value, fetchedAt: at };
            changed = true;
          }
        }
        if (wantsDirectory) {
          const office =
            officeFlags !== null && (yield* enabled("teamOffice")) ? officeFlags : null;
          const roomFiles = office ? reader.roomRefs() : {};
          const signature = [
            office ? refs.team : undefined,
            refs["team.people"],
            office ? refs.machines : undefined,
            ...Object.entries(roomFiles).flat(),
            teamPreset,
            ...(office ?? []),
          ].join(" ");
          const failed = office
            ? fileProblem("team.people", "team", "machines")
            : fileProblem("team.people");
          if (failed !== undefined) teamProblem(failed);
          else if (!refs["team.people"] || (office && !refs.team))
            teamProblem(notPublished("team"));
          else if (signature === teamSignature && teamRead && !teamRead.problem)
            teamRead = { ...teamRead, fetchedAt: at };
          else {
            const summary = office && Option.getOrUndefined(decodeOfficeSummary(files.team));
            let directory = Option.getOrUndefined(decodeOfficeDirectory(files["team.people"]));
            const people = [...(directory?.people ?? [])];
            const seen = new Set<string>();
            while (directory?.nextCursor) {
              const cursor = directory.nextCursor;
              if (seen.has(cursor)) {
                directory = undefined;
                break;
              }
              seen.add(cursor);
              const reply = yield* enrolment
                .signedGet("/relay/v1/team/people?cursor=" + encodeURIComponent(cursor))
                .pipe(Effect.option);
              directory = Option.getOrUndefined(
                Option.flatMap(reply, (r) => decodeOfficeDirectory(r.body)),
              );
              if (directory) people.push(...directory.people);
            }
            if (!stillJoined(key)) return false;
            if ((office && !summary) || !directory) teamProblem(unreadable);
            else {
              const machines = machinesByOwner(
                office?.includes("sharing") ? files.machines : undefined,
              );
              teamRead = {
                value: {
                  people: people.map((p) => ({
                    ...p,
                    machines: machines.get(p.id) ?? [],
                    sessions: [],
                  })),
                  ...(office &&
                    summary &&
                    refs.team && {
                      office: {
                        summary,
                        preset: teamPreset,
                        revision: refs.team,
                        files: roomFiles,
                        flags: office,
                      },
                    }),
                },
                fetchedAt: at,
              };
              teamSignature = signature;
              changed = true;
            }
          }
        }
      }
    }
    if (boardChanged || !tasksEnabled) {
      yield* enrolment.setBoardTasks(
        !tasksEnabled || board?.value == null ? [] : boardTaskIndex(board.value),
      );
    }
    if (changed) yield* publishSnapshot;
    return refreshed;
  });

  /**
   * An older feed or graveyard page, or one task. A failure says why without touching Today's
   * problem; with `notFound`, a 404 answers as the relay not knowing the thing asked for.
   */
  const readPage = Effect.fn("BanneretRelayFeed.page")(function* <T>(
    target: string,
    reshape: (body: unknown) => T | undefined,
    notFound = false,
  ) {
    yield* adopt(joinedOf(yield* enrolment.status));
    const current = joined;
    if (current === null) return NOT_JOINED;
    const outcome = yield* enrolment.signedGet(target).pipe(
      Effect.flatMap((reply) => {
        const value = reshape(reply.body);
        return value === undefined ? Effect.fail(badResponse(reply.status)) : Effect.succeed(value);
      }),
      Effect.result,
    );
    const at = yield* nowIso;
    if (Result.isFailure(outcome)) {
      if (outcome.failure.code === "not_configured" || !stillJoined(current.key)) return NOT_JOINED;
      if (notFound && outcome.failure.status === 404) {
        return { joined: true, value: null, fetchedAt: at, notFound: true };
      }
      return {
        joined: true,
        value: null,
        fetchedAt: null,
        problem: {
          message: problemMessage(outcome.failure, current.displayName),
          since: at,
          ...optional("retryAt", rateLimitDeadline(outcome.failure, at)),
        },
      };
    }
    return { joined: true, value: outcome.success, fetchedAt: at };
  });

  const pageQuery = (cursor: string) => `?limit=100&cursor=${encodeURIComponent(cursor)}`;
  const readFeedPage = (cursor: string): Effect.Effect<BanneretFeedEntryPageRead> =>
    Effect.flatMap(enabled("feed"), (on) =>
      on
        ? readPage<BanneretFeedEntryPage>(`/relay/v1/feed${pageQuery(cursor)}`, reshapeFeedPage)
        : Effect.succeed(FEATURE_UNAVAILABLE),
    );
  const readGraveyardPage = (cursor: string): Effect.Effect<BanneretGraveyardPageRead> =>
    Effect.flatMap(enabled("feed"), (on) =>
      on
        ? readPage<BanneretGraveyardPage>(
            `/relay/v1/graveyard${pageQuery(cursor)}`,
            reshapeGraveyardPage,
          )
        : Effect.succeed(FEATURE_UNAVAILABLE),
    );

  const readTask = (taskId: string): Effect.Effect<BanneretTaskRead> =>
    Effect.flatMap(enabled("tasksAndLeases"), (on) =>
      on
        ? readPage(`/relay/v1/tasks/${encodeURIComponent(taskId)}`, reshapeTask, true)
        : Effect.succeed(FEATURE_UNAVAILABLE),
    );

  /** One snapshot reader per joined key: reads on a wake (hint, event, capabilities) or a poll. */
  const watchSnapshot = Effect.fn("BanneretRelayFeed.watchSnapshot")(function* (
    key: string,
    wake: Queue.Queue<void>,
  ) {
    const reader = makeSnapshotReader((target, request) => enrolment.signedGet(target, request));
    snapshotReader = reader;
    for (;;) {
      const retry = snapshotRetry;
      snapshotRetry = undefined;
      const refresh = refreshSnapshot(key, reader, retry !== undefined);
      yield* retry === undefined
        ? refresh
        : refresh.pipe(
            Effect.onExit((exit) => Deferred.succeed(retry, Exit.isSuccess(exit) && exit.value)),
          );
      yield* Queue.take(wake).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(options.snapshotPollMs),
          orElse: () => Effect.void,
        }),
      );
    }
  });

  /** A new `snapshotEtag` in a heartbeat answer: reread the head unless it is already current. */
  const noticeHint = Effect.gen(function* () {
    const hint = unquoteEtag(yield* enrolment.snapshotEtag);
    if (hint === undefined || hint === lastHint) return;
    lastHint = hint;
    if (hint !== snapshotReader?.currentEtag()) wakeSnapshot();
  });

  /**
   * A heartbeat's `capabilitiesVersion` that is not the one read, or an answer that showed they are out
   * of date: reread capabilities, once at a time.
   */
  let sectionsReader: Fiber.Fiber<void> | undefined;
  let staleSeen = 0;
  const noticeCapabilities = Effect.gen(function* () {
    const version = yield* enrolment.capabilitiesVersion;
    const stale = yield* enrolment.staleCapabilities ?? Effect.succeed(0);
    const asked = stale !== staleSeen;
    staleSeen = stale;
    const key = joined?.key;
    const current = version === undefined || `"${version}"` === sectionsStamp?.etag;
    if (key === undefined || (current && !asked)) return;
    if (sectionsReader !== undefined) {
      if (workflow?.pool) {
        invalidateSandboxPolicy();
        yield* publishSnapshot;
      }
      return;
    }
    sectionsReader = yield* Effect.forkIn(
      refreshSections(key).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            sectionsReader = undefined;
          }),
        ),
      ),
      layerScope,
    );
  });

  /** A relay that answers gets the source sign-outs it has not confirmed, one round at a time. */
  let signingOut = false;
  const noticeSignOuts = Effect.gen(function* () {
    const view = yield* enrolment.status;
    if (signingOut || view.health !== "healthy") return;
    signingOut = true;
    yield* retrySignOuts(enrolment.origin, enrolment).pipe(
      Effect.provideContext(files),
      Effect.catch((error) => Effect.logWarning("Could not retry a company sign-out", error)),
      Effect.ensuring(
        Effect.sync(() => {
          signingOut = false;
        }),
      ),
      Effect.forkIn(layerScope),
    );
  });

  /** Keeps the stream open for one joined key until the key changes (this fiber is interrupted). */
  const follow = Effect.fn("BanneretRelayFeed.follow")(function* (key: string) {
    let delay = 0;
    let connections = 0;
    for (;;) {
      const outcome = yield* connectOnce(
        key,
        Effect.gen(function* () {
          yield* syncAgents;
          yield* syncChat(key);
          // At Hub start, and after a gap in which a change may have been missed.
          yield* servedSkills.notice(enrolment.origin);
          connections += 1;
          delay = 0;
          if (pluginsStale && ownership?.workspacePlugins) yield* refreshSections(key);
          yield* setLive(key, true);
          // Without a resume id the relay cannot replay what a reconnect missed.
          if (connections > 1) yield* bump;
        }),
      ).pipe(Effect.result);
      if (stillJoined(key) && ownership?.workspacePlugins) {
        invalidateSandboxPolicy();
        yield* suspendPlugins;
        yield* publishSnapshot;
      }
      yield* setLive(key, false);
      const error = Result.isFailure(outcome) ? outcome.failure : undefined;
      // A refusal (revoked, clock) is settled by the enrolment's own health check; wait long.
      const refused = error !== undefined && (error.status === 401 || error.status === 403);
      delay = refused
        ? options.maxRetryMs
        : Math.min(options.maxRetryMs, delay === 0 ? options.retryMs : delay * 2);
      const wait = Math.max(delay, Math.min(options.maxRetryMs, error?.retryAfterMs ?? 0));
      yield* Effect.sleep(Duration.millis(wait));
    }
  });

  // Adopting a joined key (or none) resets everything that belonged to the previous one.
  const adoptLock = yield* Semaphore.make(1);
  let follower: Fiber.Fiber<never, never> | undefined;
  let snapshotFiber: Fiber.Fiber<never, never> | undefined;
  const adopt = (next: Joined | null) =>
    adoptLock.withPermits(1)(
      Effect.gen(function* () {
        if (next?.key === joined?.key && next?.memberId === joined?.memberId) return;
        yield* suspendPlugins;
        snapshotWake = undefined;
        if (snapshotRetry !== undefined) Deferred.doneUnsafe(snapshotRetry, Effect.succeed(false));
        snapshotRetry = undefined;
        snapshotRetryAt = undefined;
        if (follower !== undefined) yield* Fiber.interrupt(follower);
        if (snapshotFiber !== undefined) yield* Fiber.interrupt(snapshotFiber);
        if (sectionsReader !== undefined) yield* Fiber.interrupt(sectionsReader);
        follower = undefined;
        snapshotFiber = undefined;
        snapshotReader = undefined;
        boardSectionFlags = null;
        snapshotOffered = false;
        board = null;
        boardSignature = "";
        mapSectionFlags = null;
        mapRead = null;
        mapSignature = "";
        usingMultiMap = false;
        feedSectionFlags = null;
        feedRead = null;
        feedSignature = "";
        graveyardRead = null;
        graveyardSignature = "";
        teamFlags = null;
        teamRead = null;
        teamSignature = "";
        lastHint = undefined;
        yield* enrolment.setBoardTasks([]);
        chatSeq = 0;
        chatFlags = [];
        approvalRequestsOffered = false;
        yield* personaDesk.reset;
        chatPinSuggestions = undefined;
        joined = next;
        pluginsStale = true;
        lastEventId = undefined;
        live = false;
        since = null;
        sections = [];
        sectionsKnown = false;
        dashboardSettings = {};
        sectionsStamp = undefined;
        mcpTools = [];
        elsewhere = null;
        ownership = null;
        setWorkflow(null);
        // The pool rule saved with the last accepted capabilities holds until they are read again.
        // Only this feed shows it: the shared document stays null ("not read"), which lease code holds on.
        savedPool = (yield* enrolment.sandboxesRequired ?? Effect.succeed(false))
          ? { sandboxes: { required: "on" } }
          : undefined;
        needsCount = null;
        today = null;
        needsFirst = null;
        problem = null;
        labels = new Map();
        labelsReadAt = Number.NEGATIVE_INFINITY;
        // The owners saved for this same relay and machine apply until capabilities are read again.
        if (next !== null) {
          const saved = yield* readSavedOwnership(enrolment.origin).pipe(
            Effect.provideContext(files),
          );
          if (saved?.key === next.key && (!saved.memberId || saved.memberId === next.memberId)) {
            ownership = saved;
            elsewhere = saved.owners;
            yield* suspendPlugins;
          }
        }
        // Leaving, or another machine id, removes what was saved.
        if (ownership === null) yield* saveOwnership;
        if (next !== null) {
          if (next.label !== undefined) labels.set(environmentId, next.label);
          yield* refreshSections(next.key);
          yield* syncAgents;
          follower = yield* Effect.forkIn(follow(next.key) as Effect.Effect<never>, layerScope);
          const wake = yield* Queue.sliding<void>(1);
          snapshotWake = wake;
          snapshotFiber = yield* Effect.forkIn(
            watchSnapshot(next.key, wake) as Effect.Effect<never>,
            layerScope,
          );
        }
        yield* publishSnapshot;
      }),
    );

  yield* adopt(joinedOf(yield* enrolment.status));
  // A start that finds no enrolment drops owners left by one that ended just before a stop.
  if (joined === null) yield* saveOwnership;

  // One supervisor: follows the enrolment, so the stream runs only while configured.
  yield* Effect.forkIn(
    Effect.forever(
      Effect.gen(function* () {
        const changed = yield* enrolment.nextChange;
        yield* adopt(joinedOf(yield* enrolment.status));
        yield* noticeHint;
        yield* noticeCapabilities;
        yield* noticeSignOuts;
        yield* changed;
      }),
    ),
    layerScope,
  );
  // Persona duty heartbeats, on a timer only (Personas.ts).
  yield* Effect.forkIn(runPersonaHeartbeats(personaDesk), layerScope);
  yield* Effect.forkIn(runPersonaToolCalls(personaDesk), layerScope);

  const events = Stream.callback<BanneretFeedState>(
    (mailbox) =>
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        Queue.offerUnsafe(mailbox, yield* visibleSnapshot);
        yield* Stream.fromSubscription(subscription).pipe(
          Stream.runForEach((event) => Effect.sync(() => Queue.offerUnsafe(mailbox, event))),
          Effect.forkScoped,
        );
      }),
    { bufferSize: 64, strategy: "sliding" },
  );

  const reconciliationChanges = Stream.merge(
    features.changes,
    Stream.fromEffectRepeat(Effect.flatten(enrolment.nextChange)),
  );
  if (agents)
    yield* Effect.forkIn(
      reconcileHandoffsWhileEnabled(
        Effect.gen(function* () {
          return joinedOf(yield* enrolment.status) !== null && (yield* enabled("teamChat"));
        }),
        reconciliationChanges,
        syncAgents,
        "10 seconds",
      ),
      layerScope,
    );
  if (handoffs)
    yield* reconcileHandoffsWhileEnabled(
      Effect.gen(function* () {
        return (yield* enabled("handoffs")) && (yield* enabled("asks"));
      }),
      reconciliationChanges,
      Effect.suspend(() =>
        joined && chatFlags.includes("handoffs")
          ? handoffs.reconcile(enrolment, readTask, Effect.asVoid(bump))
          : Effect.void,
      ),
    ).pipe(Effect.forkIn(layerScope));
  yield* features.changes.pipe(
    Stream.runForEach(() =>
      Effect.gen(function* () {
        wakeSnapshot();
        if (!(yield* enabled("tasksAndLeases"))) yield* enrolment.setBoardTasks([]);
        yield* bump;
      }),
    ),
    Effect.forkIn(layerScope),
  );
  const service: RelayFeedInstance = {
    chat: Effect.fn("BanneretRelayFeed.chat")(function* (action: ChannelAction) {
      if (action.kind !== "roles" && !(yield* enabled("teamChat"))) return CHAT_FEATURE_UNAVAILABLE;
      const required = chatFeatures[action.kind];
      if (required && !(yield* enabled(required))) return CHAT_FEATURE_UNAVAILABLE;
      if (
        (action.kind === "postReview" || action.kind === "promote") &&
        !(yield* enabled("providerIntegrations"))
      )
        return CHAT_FEATURE_UNAVAILABLE;
      // Only Send to my orchestrator needs an orchestrator; the other choices work without one.
      if (
        acceptNeedsOrchestrator(action) &&
        !(yield* features.enabled("orchestrators", enrolment.origin))
      )
        return {
          ok: false as const,
          code: "feature_unavailable",
          message: "Orchestrators are off in this workspace.",
        };

      if ((action.kind === "pin" || action.kind === "unpin") && !(yield* enabled("pinnedChats")))
        return {
          ok: false as const,
          code: "feature_unavailable",
          message: "Pinned chats are off in this workspace.",
        };
      return yield* joined && sections.includes(action.kind === "roles" ? "roles" : "chat")
        ? action.kind === "offerHandoff" ||
          action.kind === "acceptHandoff" ||
          action.kind === "advanceHandoff" ||
          action.kind === "withdrawHandoff"
          ? handoffs && chatFlags.includes("handoffs")
            ? handoffs.act(enrolment, readTask, action, chatFlags.includes("task_links"))
            : Effect.succeed(chatUnavailable)
          : action.kind === "threadChat"
            ? agents && chatFlags.includes("agents")
              ? agents.settings(enrolment, action)
              : Effect.succeed(chatUnavailable)
            : action.kind === "askRoute" ||
                action.kind === "askChoose" ||
                action.kind === "askAddAgent"
              ? agents && chatFlags.includes(AGENT_ASK_ROUTING_FLAG)
                ? action.kind === "askRoute"
                  ? agents.askRoute(enrolment, action, taskKey)
                  : action.kind === "askChoose"
                    ? agents.askChoose(enrolment, action)
                    : agents.askAddAgent(enrolment, action)
                : Effect.succeed(chatUnavailable)
              : action.kind === "startReview"
                ? agents && chatFlags.includes("reviews")
                  ? agents.startReview(enrolment, action.id)
                  : Effect.succeed(chatUnavailable)
                : action.kind === "selfCheck"
                  ? agents && chatFlags.includes("reviews")
                    ? agents.selfCheck(enrolment, action)
                    : Effect.succeed(chatUnavailable)
                  : action.kind === "postReview"
                    ? chatFlags.includes("promote")
                      ? postReview(enrolment, trackers, action.id)
                      : Effect.succeed(chatUnavailable)
                    : action.kind === "promote"
                      ? chatFlags.includes("promote")
                        ? promote(enrolment, trackers, action)
                        : Effect.succeed(chatUnavailable)
                      : action.kind === "search" && !chatFlags.includes("search")
                        ? Effect.succeed(chatUnavailable)
                        : channelAction(enrolment.signedChat, action, {
                            chatFlags,
                            pauseSupport: enrolment.pauseSupport,
                          }).pipe(
                            Effect.map((result) =>
                              action.kind === "handoffs" && handoffs
                                ? handoffs.explainList(enrolment.origin, result)
                                : result,
                            ),
                          )
        : Effect.succeed(chatUnavailable);
    }),
    approvalRequests: (action) =>
      Effect.suspend(() => {
        const current = joined;
        return approvalRequests(
          enrolment,
          approvalRequestsEnabled.pipe(Effect.map((on) => on && current === joined)),
          action,
        );
      }),
    personas: (action) =>
      Effect.suspend(() =>
        joined === null ? Effect.succeed({ kind: "off" } as const) : personaDesk.run(action),
      ),
    teamPerson: Effect.fn("BanneretRelayFeed.teamPerson")(function* (action: TeamPersonAction) {
      const offer = teamPersonOffer({
        teamFlags: joined ? teamFlags : null,
        teamOffice: yield* enabled("teamOffice"),
        // The relay advertises agents and direct messages but no agent_dms flag; it checks each wake itself.
        agentMessages:
          sections.includes("chat") &&
          chatFlags.includes("agents") &&
          chatFlags.includes("dms") &&
          (yield* enabled("teamChat")),
        usageDisplay: yield* enabled("usageDisplay"),
      });
      return yield* runTeamPerson({
        action,
        offer,
        me: (yield* enrolment.status).me,
        get: (path) => enrolment.signedGet(path),
        chat: service.chat,
      });
    }),
    personaDesk: Effect.sync(() => (joined === null ? null : personaDesk)),
    today: readToday,
    needs: readNeeds,
    retrySnapshot: Effect.gen(function* () {
      if (snapshotWake === undefined) return { refreshed: false };
      if (snapshotRetry === undefined) {
        snapshotRetry = Deferred.makeUnsafe<boolean>();
        wakeSnapshot();
      }
      const refreshed = yield* Deferred.await(snapshotRetry);
      return { refreshed, ...optional("retryAt", snapshotRetryAt) };
    }),
    agents: (cursor) =>
      Effect.suspend(() =>
        !teamFlags
          ? Effect.succeed(null)
          : Effect.map(
              readPage("/relay/v1/team/agents" + pageQuery(cursor), (body) =>
                Option.getOrUndefined(decodeOfficeAgentPage(body)),
              ),
              (r) => r.value,
            ),
      ),
    room: Effect.fn("BanneretRelayFeed.room")(function* (board: string | null, cursor?: string) {
      const key = board === null ? "team.hallway" : "team.room." + board;
      if (!joined || !teamFlags || !snapshotReader?.roomRefs()[key]) return null;
      const decode = (body: unknown) => Option.getOrUndefined(decodeOfficeRoomPage(body));
      if (cursor === undefined)
        return yield* snapshotReader.roomFile(key).pipe(
          Effect.map((body) => decode(body) ?? null),
          Effect.orElseSucceed(() => null),
        );
      const path = board === null ? "hallway" : "rooms/" + encodeURIComponent(board);
      return (yield* readPage("/relay/v1/team/" + path + "/sessions" + pageQuery(cursor), decode))
        .value;
    }),
    feedPage: readFeedPage,
    graveyardPage: readGraveyardPage,
    task: readTask,
    events,
    mcpTools: Effect.sync(() => (sectionsKnown ? mcpTools : null)),
    elsewhere: Effect.sync(() => elsewhere),
    agentLane: Effect.sync(() => sectionsKnown && chatFlags.includes("agent_lane")),
    recipes: Effect.sync(
      () => sectionsKnown && chatFlags.includes("agent_lane") && chatFlags.includes("recipes"),
    ),
  };
  return service;
});

const make = Effect.fn("BanneretRelayFeed.make")(function* (
  overrides: Partial<RelayFeedOptions> = {},
  agents?: Effect.Success<typeof makeDeliveries>,
  trackers?: FindTracker,
  handoffs?: Effect.Success<typeof makeHandoffs>,
  filterLocalNeeds?: FilterLocalNeeds,
) {
  const options = { ...DEFAULT_OPTIONS, ...overrides };
  const features = yield* Features;
  const servedSkills = yield* ServedSkills;
  const enrolment = yield* BanneretEnrolment;
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const layerScope = yield* Effect.scope;
  const workflowDocuments = yield* WorkflowDocuments;
  // A feed added by a request still saves its owners with the layer's own services.
  const files =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof writeSavedOwnership | typeof readSavedOwnership>>
    >();
  // One feed per relay instance of the enrolment, added when the enrolment adds the relay.
  const feeds = new Map<string, RelayFeedInstance>();
  const addLock = yield* Semaphore.make(1);

  const feedFor = (relayOrigin: string) =>
    addLock.withPermits(1)(
      Effect.gen(function* () {
        const relay = yield* enrolment.relay(relayOrigin);
        if (relay === undefined) return undefined;
        const existing = feeds.get(relay.origin);
        if (existing !== undefined) return existing;
        const added = yield* makeRelayFeed(
          relay,
          environmentId,
          options,
          layerScope,
          agents,
          trackers,
          handoffs,
          workflowDocuments,
          filterLocalNeeds,
        ).pipe(
          Effect.provideContext(files),
          Effect.provideService(Features, features),
          Effect.provideService(ServedSkills, servedSkills),
        );
        feeds.set(relay.origin, added);
        return added;
      }),
    );

  // Feeds for the relays found at start-up, so their streams open without waiting for a client.
  const addAll = Effect.gen(function* () {
    for (const view of yield* enrolment.list) yield* feedFor(view.relayOrigin);
  });
  yield* addAll;
  yield* Effect.forkIn(
    Effect.forever(
      Effect.gen(function* () {
        const changed = yield* enrolment.nextChange;
        yield* addAll;
        yield* changed;
      }),
    ),
    layerScope,
  );

  const notJoined = <A>(relayOrigin: string, run: (feed: RelayFeedInstance) => Effect.Effect<A>) =>
    Effect.flatMap(feedFor(relayOrigin), (feed): Effect.Effect<A | typeof NOT_JOINED> =>
      feed === undefined ? Effect.succeed(NOT_JOINED) : run(feed),
    );

  /** A relay not joined yet answers as not joined, then follows its feed once it is added. */
  const waitForFeed = Effect.fn("BanneretRelayFeed.waitForFeed")(function* (relayOrigin: string) {
    for (;;) {
      const changed = yield* enrolment.nextChange;
      const feed = yield* feedFor(relayOrigin);
      if (feed !== undefined) return feed;
      yield* changed;
    }
  });

  const officeRead = Effect.fn("BanneretRelayFeed.officeRead")(function* <A>(
    origin: string,
    run: (feed: RelayFeedInstance) => Effect.Effect<A>,
  ) {
    const allow = features.enabled("teamOffice", origin);
    const unavailable = new BanneretOfficeError({
      code: "feature_unavailable",
      message: "Team office is off in this workspace.",
    });
    if (!(yield* allow)) return yield* unavailable;
    const feed = yield* feedFor(origin);
    if (!feed) return null;
    if (!(yield* allow)) return yield* unavailable;
    return yield* run(feed);
  });

  const service: FeedService = {
    room: (origin, board, cursor) => officeRead(origin, (feed) => feed.room(board, cursor)),
    agents: (origin, cursor) => officeRead(origin, (feed) => feed.agents(cursor)),
    chat: (origin, action) =>
      Effect.flatMap(feedFor(origin), (feed) =>
        feed ? feed.chat(action) : Effect.succeed(chatUnavailable),
      ),
    teamPerson: (origin, action) =>
      Effect.flatMap(feedFor(origin), (feed) =>
        feed
          ? feed.teamPerson(action)
          : Effect.succeed<TeamPersonResult>({ kind: "controls", canWake: false }),
      ),
    approvalRequests: (origin, action) =>
      Effect.flatMap(feedFor(origin), (feed) =>
        feed ? feed.approvalRequests(action) : Effect.succeed({ kind: "off" } as const),
      ),
    personas: (origin, action) =>
      Effect.flatMap(feedFor(origin), (feed) =>
        feed ? feed.personas(action) : Effect.succeed({ kind: "off" } as const),
      ),
    personaDesk: (origin) =>
      Effect.flatMap(feedFor(origin), (feed) => (feed ? feed.personaDesk : Effect.succeed(null))),
    today: (relayOrigin, since) => notJoined(relayOrigin, (feed) => feed.today(since)),
    needs: (relayOrigin, cursor) => notJoined(relayOrigin, (feed) => feed.needs(cursor)),
    retrySnapshot: (relayOrigin) =>
      Effect.flatMap(
        feedFor(relayOrigin),
        (feed) => feed?.retrySnapshot ?? Effect.succeed({ refreshed: false }),
      ),
    feedPage: (relayOrigin, cursor) => notJoined(relayOrigin, (feed) => feed.feedPage(cursor)),
    graveyardPage: (relayOrigin, cursor) =>
      notJoined(relayOrigin, (feed) => feed.graveyardPage(cursor)),
    task: (relayOrigin, taskId) => notJoined(relayOrigin, (feed) => feed.task(taskId)),
    mcpTools: (relayOrigin) =>
      Effect.flatMap(feedFor(relayOrigin), (feed) =>
        feed === undefined ? Effect.succeed(null) : feed.mcpTools,
      ),
    elsewhere: (relayOrigin) =>
      Effect.flatMap(feedFor(relayOrigin), (feed) =>
        feed === undefined ? Effect.succeed(null) : feed.elsewhere,
      ),
    agentLane: (relayOrigin) =>
      Effect.flatMap(feedFor(relayOrigin), (feed) =>
        feed === undefined ? Effect.succeed(false) : feed.agentLane,
      ),
    recipes: (relayOrigin) =>
      Effect.flatMap(feedFor(relayOrigin), (feed) =>
        feed === undefined ? Effect.succeed(false) : feed.recipes,
      ),

    events: (relayOrigin) =>
      Stream.unwrap(
        Effect.map(feedFor(relayOrigin), (feed) =>
          feed !== undefined
            ? feed.events
            : Stream.concat(
                Stream.make(NOT_JOINED_SNAPSHOT),
                Stream.unwrap(Effect.map(waitForFeed(relayOrigin), (added) => added.events)),
              ),
        ),
      ),
  };
  // Deliveries are made before this service exists (they are a layer input), so they cannot read the
  // feed's flags themselves; the feed hands over the one question they need.
  if (agents) yield* agents.bindAgentLane(service.agentLane, service.recipes);
  return service;
});

export const layerWith = (options: Partial<RelayFeedOptions>) =>
  Layer.effect(BanneretRelayFeed, make(options));

export const layer = Layer.effect(
  BanneretRelayFeed,
  Effect.gen(function* () {
    const agents = yield* makeDeliveries;
    const drivers = yield* loadedDriverEntries;
    const services =
      yield* Effect.context<Effect.Services<ReturnType<typeof filterVerifiedRelayNeeds>>>();
    return yield* make(
      {},
      agents,
      trackerDrivers(drivers),
      yield* makeHandoffs,
      (workspaceId, environmentId, items) =>
        filterVerifiedRelayNeeds(workspaceId, environmentId, items).pipe(
          Effect.provideContext(services),
        ),
    );
  }),
);

/** Handlers for the feed RPCs, spread into the WebSocket handler group. */
export const rpcHandlers = {
  [BANNERET_RELAY_FEED_WS_METHODS.roles]: (input: {
    relayOrigin: string;
    action: Extract<ChannelAction, { kind: "roles" }>["action"];
  }) =>
    Effect.flatMap(BanneretRelayFeed, (feed) =>
      feed.chat(input.relayOrigin, { kind: "roles", action: input.action }),
    ),
  [BANNERET_RELAY_FEED_WS_METHODS.chat]: (input: { relayOrigin: string; action: ChannelAction }) =>
    Effect.flatMap(BanneretRelayFeed, (feed) => feed.chat(input.relayOrigin, input.action)),
  [BANNERET_RELAY_FEED_WS_METHODS.approvalRequests]: (input: {
    relayOrigin: string;
    action: ApprovalRequestAction;
  }) =>
    Effect.flatMap(BanneretRelayFeed, (feed) =>
      feed.approvalRequests(input.relayOrigin, input.action),
    ),
  [BANNERET_RELAY_FEED_WS_METHODS.personas]: (input: {
    relayOrigin: string;
    action: PersonaHubAction;
  }) => Effect.flatMap(BanneretRelayFeed, (feed) => feed.personas(input.relayOrigin, input.action)),
  [BANNERET_RELAY_FEED_WS_METHODS.teamPerson]: (input: {
    relayOrigin: string;
    action: TeamPersonAction;
  }) =>
    Effect.flatMap(BanneretRelayFeed, (feed) => feed.teamPerson(input.relayOrigin, input.action)),
  [BANNERET_RELAY_FEED_WS_METHODS.today]: (input: {
    readonly relayOrigin: string;
    readonly since?: string | undefined;
  }) => Effect.flatMap(BanneretRelayFeed, (feed) => feed.today(input.relayOrigin, input.since)),
  [BANNERET_RELAY_FEED_WS_METHODS.needs]: (input: {
    readonly relayOrigin: string;
    readonly cursor?: string | undefined;
  }) => Effect.flatMap(BanneretRelayFeed, (feed) => feed.needs(input.relayOrigin, input.cursor)),
  [BANNERET_RELAY_FEED_WS_METHODS.feed]: (input: { readonly relayOrigin: string }) =>
    Stream.unwrap(Effect.map(BanneretRelayFeed, (feed) => feed.events(input.relayOrigin))),
  [BANNERET_RELAY_FEED_WS_METHODS.retrySnapshot]: (input: { readonly relayOrigin: string }) =>
    Effect.flatMap(BanneretRelayFeed, (feed) => feed.retrySnapshot(input.relayOrigin)),
  [BANNERET_RELAY_FEED_WS_METHODS.room]: (input: {
    relayOrigin: string;
    board: string | null;
    cursor?: string | undefined;
  }) =>
    Effect.flatMap(BanneretRelayFeed, (feed) =>
      feed.room(input.relayOrigin, input.board, input.cursor),
    ),
  [BANNERET_RELAY_FEED_WS_METHODS.agents]: (input: { relayOrigin: string; cursor: string }) =>
    Effect.flatMap(BanneretRelayFeed, (feed) => feed.agents(input.relayOrigin, input.cursor)),
  [BANNERET_RELAY_FEED_WS_METHODS.feedPage]: (input: {
    readonly relayOrigin: string;
    readonly cursor: string;
  }) => Effect.flatMap(BanneretRelayFeed, (feed) => feed.feedPage(input.relayOrigin, input.cursor)),
  [BANNERET_RELAY_FEED_WS_METHODS.graveyardPage]: (input: {
    readonly relayOrigin: string;
    readonly cursor: string;
  }) =>
    Effect.flatMap(BanneretRelayFeed, (feed) =>
      feed.graveyardPage(input.relayOrigin, input.cursor),
    ),
  [BANNERET_RELAY_FEED_WS_METHODS.task]: (input: {
    readonly relayOrigin: string;
    readonly taskId: string;
  }) => Effect.flatMap(BanneretRelayFeed, (feed) => feed.task(input.relayOrigin, input.taskId)),
};

const personOnlyAction = (action: ChannelAction) =>
  (action.kind === "acceptHandoff" && action.choice !== undefined) ||
  (action.kind === "threadChat" && action.settings !== undefined) ||
  action.kind === "askDecision" ||
  action.kind === "askChoose" ||
  action.kind === "askAddAgent" ||
  action.kind === "answer" ||
  action.kind === "askConfirm" ||
  ((action.kind === "ownerAsks" || action.kind === "officeAsks") && action.state === "draft");

const PERSON_REQUIRED = {
  ok: false,
  code: "person_required",
  message: "Only the person at the app can do this.",
} as const;

const askPage = Schema.decodeUnknownOption(
  Schema.Struct({
    items: Schema.Array(Schema.Unknown),
    nextCursor: Schema.NullOr(Schema.String),
  }),
);
const publicAsk = Schema.is(
  Schema.Struct({
    state: Schema.Literals([
      "waiting_owner",
      "open",
      "answered",
      "declined",
      "unanswered",
      "cancelled",
      "expired",
      "orphaned",
    ]),
  }),
);

/** Keep draft reads, decisions and thread chat settings under the person's authority. */
export const sessionRpcHandlers = (isPerson: Effect.Effect<boolean>) => ({
  [BANNERET_RELAY_FEED_WS_METHODS.chat]: Effect.fnUntraced(function* (input: {
    relayOrigin: string;
    action: ChannelAction;
  }) {
    const { action } = input;
    if (personOnlyAction(action)) {
      if (!(yield* isPerson)) return PERSON_REQUIRED;
      // The generic action is a person's own reply. Handle-scoped answers go through the agent or recipe path.
      if (action.kind === "answer" && action.answer.asHandle !== undefined) {
        return {
          ok: false as const,
          code: "invalid",
          message: "Answer from the appropriate agent or recipe.",
        };
      }
    }
    const result = yield* rpcHandlers[BANNERET_RELAY_FEED_WS_METHODS.chat](input);
    // Mixed pages can include owner-only draft answer text, even when no local run exists.
    if (
      result.ok &&
      (action.kind === "reviewAsks" ||
        action.kind === "ownerAsks" ||
        action.kind === "officeAsks") &&
      !(yield* isPerson)
    ) {
      const page = askPage(result.value);
      if (Option.isNone(page)) return PERSON_REQUIRED;
      return {
        ok: true as const,
        value: { items: page.value.items.filter(publicAsk), nextCursor: page.value.nextCursor },
      };
    }
    return result;
  }),
});
